'use strict';
// agentbridge dashboard. All dynamic text goes through textContent (never innerHTML), so prompts/outputs cannot inject markup.
const $ = (s, r = document) => r.querySelector(s);
const TOKEN = new URLSearchParams(location.search).get('token');
const api = (u, opts = {}) =>
  fetch(u, {
    cache: 'no-store',
    ...opts,
    headers: {
      ...(opts.headers || {}),
      ...(TOKEN ? { authorization: 'Bearer ' + TOKEN } : {}),
    },
  });
const SVG = 'http://www.w3.org/2000/svg';
const state = {
  since: 86400000,
  agent: '',
  status: '',
  search: '',
  metric: 'runs',
  paused: false,
  data: null,
  quota: null,
  quotaLoading: true,
  quotaError: null,
  quotaAt: 0,
  lastTickAt: 0,
  openRun: null,
  timer: null,
  fails: 0,
};
try {
  const s = JSON.parse(localStorage.getItem('ab-ui') || '{}');
  if (s.since) state.since = s.since;
  if (s.theme) document.documentElement.dataset.theme = s.theme;
} catch { /* storage may be unavailable */ }
const save = () => {
  try {
    localStorage.setItem('ab-ui', JSON.stringify({ since: state.since, theme: document.documentElement.dataset.theme || '' }));
  } catch { /* ignore */ }
};

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, val] of Object.entries(v)) {
        if (val != null) e.style.setProperty(p, String(val));
      }
    } else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
const sv = (tag, attrs, ...kids) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  for (const c of kids.flat()) if (c) e.append(c);
  return e;
};
const clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); return e; };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');
const fmtHm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const fmtClock = (t) => { const d = new Date(t); return `${fmtHm(d)}:${pad2(d.getSeconds())}`; };
const fmtN = (n) => (n == null ? '–' : n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(0) + 'K' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));
const fmtMs = (ms) => { if (ms == null) return '–'; if (ms < 1000) return Math.round(ms) + 'ms'; const s = ms / 1000; if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + 's'; const m = Math.floor(s / 60); if (m < 60) return m + 'm ' + pad2(Math.round(s % 60)) + 's'; return Math.floor(m / 60) + 'h ' + pad2(m % 60) + 'm'; };
const fmtPct = (x) => (x == null ? '–' : (x * 100).toFixed(x === 1 || x === 0 ? 0 : 1) + '%');
const fmtCost = (c) => (c == null ? '–' : '$' + (c < 1 ? c.toFixed(4) : c.toFixed(2)));
const fmtDateTime = (t) => {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtClock(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${fmtHm(d)}`;
};
const fmtChartAxis = (t, sinceMs) => {
  const d = new Date(t);
  if (sinceMs <= 86400000) return sinceMs <= 3600000 ? fmtHm(d) : `${pad2(d.getHours())}:00`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};
const ago = (ms) => (ms == null ? '–' : ms < 2000 ? 'just now' : fmtMs(ms) + ' ago');

const HARNESS_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'Antigravity',
  pi: 'Pi',
  ollama: 'Ollama',
  gemini: 'Gemini',
};
const labelOf = (a) => HARNESS_LABELS[a] || a;
const midEllipsis = (s, max = 12) => {
  const str = String(s || '');
  if (str.length <= max) return str;
  const keep = Math.floor((max - 1) / 2);
  return str.slice(0, keep) + '…' + str.slice(-(max - 1 - keep));
};

const AC = {
  claude: 'var(--c-claude)',
  codex: 'var(--c-codex)',
  opencode: 'var(--c-opencode)',
  agy: 'var(--c-agy)',
  pi: 'var(--c-pi)',
  ollama: 'var(--c-ollama)',
  gemini: 'var(--c-gemini)',
};
const hashColor = (n) => {
  let x = 0;
  for (const c of String(n)) x = (x * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${x} 20% 56%)`;
};
const color = (a) => AC[a] || hashColor(a);
const hDot = (a) => h('span', { class: 'h-dot', style: { '--hc': color(a) } });

const isFailed = (r) => r.status === 'error' || r.status === 'timeout' || r.status === 'lost';
const shortErr = (r) => {
  if (r.timedOut || r.status === 'timeout' || (r.elapsedMs >= 295000 && isFailed(r))) return `timeout (${fmtMs(r.elapsedMs)})`;
  if (r.status === 'lost') return 'process exited';
  if (!r.error) return '';
  const e = String(r.error);
  if (/model.{0,30}not found|unknown model|no such model/i.test(e)) return 'model not found';
  if (/rate[- ]limit|usage limit/i.test(e)) return 'rate limited';
  if (/not (logged|signed) in|unauthori/i.test(e)) return 'not logged in';
  if (/connection refused|cannot reach/i.test(e)) return 'cannot connect';
  const clean = e.replace(/^[A-Z_]+:\s*/, '').replace(/\s+/g, ' ').trim();
  return clean.length > 40 ? clean.slice(0, 38) + '…' : clean;
};

function statusChip(r) {
  if (r.fallback && r.status === 'finished') return h('span', { class: 'status-chip st-rescue', title: `Rescued by ${labelOf(r.fallback.used)}`, text: 'Rescued' });
  if (r.status === 'finished') return h('span', { class: 'status-chip st-ok', text: '✓ OK' });
  if (isFailed(r)) return h('span', { class: 'status-chip st-bad', title: r.error || shortErr(r), text: r.status === 'timeout' ? 'Timeout' : 'Failed' });
  if (r.status === 'active' || r.status === 'idle') return h('span', { class: 'status-chip st-run' }, h('span', { class: 'pulse-dot' }), 'Running');
  return h('span', { class: 'status-chip st-muted', text: r.status || '–' });
}

function sparkSvg(vals, strokeColor) {
  const W = 56, H = 20, P = 2;
  const svg = sv('svg', { class: 'kpi-spark', viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });
  const arr = (vals || []).filter((v) => v != null && Number.isFinite(v));
  if (arr.length < 2) {
    svg.append(sv('line', { x1: P, x2: W - P, y1: H - P - 2, y2: H - P - 2, stroke: strokeColor || 'var(--muted)', 'stroke-width': '1.2', 'stroke-opacity': '0.45' }));
    return svg;
  }
  const min = Math.min(...arr), max = Math.max(...arr);
  const span = max - min;
  const pts = arr.map((v, i) => [
    P + (i / (arr.length - 1)) * (W - P * 2),
    span === 0 ? H - P - 2 : H - P - ((v - min) / span) * (H - P * 2),
  ]);
  const lineD = pts.map(([x, y], i) => (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ');
  const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)} ${H - P} L${pts[0][0].toFixed(1)} ${H - P} Z`;
  svg.append(
    sv('path', { d: areaD, fill: strokeColor || 'var(--muted)', 'fill-opacity': '0.12' }),
    sv('path', { d: lineD, fill: 'none', stroke: strokeColor || 'var(--muted)', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
  );
  return svg;
}

function downsampleSum(arr, target = 12) {
  if (!arr.length) return [];
  const step = Math.max(1, Math.ceil(arr.length / target));
  const out = [];
  for (let i = 0; i < arr.length; i += step) {
    out.push(arr.slice(i, i + step).reduce((s, v) => s + (v || 0), 0));
  }
  return out;
}

function downsampleRate(okArr, failArr, target = 12) {
  if (!okArr.length) return [];
  const step = Math.max(1, Math.ceil(okArr.length / target));
  const out = [];
  for (let i = 0; i < okArr.length; i += step) {
    const ok = okArr.slice(i, i + step).reduce((s, v) => s + (v || 0), 0);
    const fl = failArr.slice(i, i + step).reduce((s, v) => s + (v || 0), 0);
    if (ok + fl > 0) out.push(ok / (ok + fl));
  }
  return out;
}

function bucketMedianDurations(runs, since, now, target = 12) {
  const span = Math.max(1, now - since), step = span / target;
  const buckets = Array.from({ length: target }, () => []);
  for (const r of runs) {
    if (r.elapsedMs == null || !r.endedAt || r.startedAt < since) continue;
    const idx = Math.min(target - 1, Math.max(0, Math.floor((r.startedAt - since) / step)));
    buckets[idx].push(r.elapsedMs);
  }
  return buckets.filter((b) => b.length > 0).map((b) => {
    b.sort((a, c) => a - c);
    return b[Math.floor(b.length / 2)];
  });
}

function kpi(label, value, sub, valCls, sparkVals, rightEl) {
  return h('div', { class: 'kpi' },
    h('div', { class: 'l', text: label }),
    h('div', { class: 'kpi-val-row' },
      h('div', { class: `v ${valCls || ''}`.trim(), text: value }),
      rightEl || sparkSvg(sparkVals, 'var(--muted)')),
    h('div', { class: 's' }, sub || '–'));
}

function updateLiveText() {
  const l = $('#live');
  if (!l || state.paused || !state.lastTickAt || !state.data) return;
  const sec = Math.max(0, Math.floor((Date.now() - state.lastTickAt) / 1000));
  const activeRuns = (state.data.runs || []).filter((x) => x.status === 'active' || x.status === 'idle').length;
  l.lastChild.textContent = `${activeRuns ? 'Live' : 'Idle'} · updated ${sec}s ago`;
}

function updateThemeLabel() {
  const r = document.documentElement;
  const cur = r.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const lbl = $('#theme-label');
  if (lbl) lbl.textContent = cur === 'dark' ? 'Dark' : 'Light';
}

function render() {
  const d = state.data; if (!d) return;
  const sum = d.summary, tot = sum.total;
  const agents = Object.keys(sum.byAgent).sort(), sel = $('#agent');
  if ([...sel.options].slice(1).map((o) => o.value).join() !== agents.join()) {
    const cur = state.agent;
    clear(sel).append(h('option', { value: '', text: `All agents (${agents.length})` }), ...agents.map((a) => h('option', { value: a, text: labelOf(a) })));
    sel.value = agents.includes(cur) ? cur : '';
    state.agent = sel.value;
  }
  const A = state.agent, T = A ? sum.byAgent[A] || null : tot;
  const runs = d.runs.filter((r) => (!A || r.agent === A) && r.startedAt >= sum.since);

  const live = runs.filter((r) => r.status === 'active' || r.status === 'idle');
  const liveAgents = [...new Set(live.map((r) => r.agent))];

  const b = $('#banner');
  if (d.global.advice?.length) { b.hidden = false; b.textContent = d.global.advice.join(' · '); } else b.hidden = true;

  const k = clear($('#kpis'));
  if (!T) {
    k.append(h('div', { class: 'kpi kpi-empty' }, h('div', { class: 'l', text: 'Runs' }), h('div', { class: 'v', text: '0' }), h('div', { class: 's', text: 'No runs in this window' })));
  } else {
    const tokens = T.tokensIn + T.tokensOut;
    const srCls = T.successRate == null ? '' : T.successRate >= 0.85 ? 'ok' : T.successRate < 0.6 ? 'bad' : '';
    const tl = sum.timeline || [];
    const okRaw = tl.map((x) => (A ? (x.byAgent?.[A]?.ok || 0) : x.ok));
    const failRaw = tl.map((x) => (A ? (x.byAgent?.[A]?.failed || 0) : x.failed));
    const runRaw = okRaw.map((v, i) => v + failRaw[i]);
    const tokRaw = tl.map((x) => (A ? (x.byAgent?.[A]?.tokens || 0) : x.tokens));

    const runSeries = downsampleSum(runRaw, 12);
    const srSeries = downsampleRate(okRaw, failRaw, 12);
    const tokSeries = downsampleSum(tokRaw, 12);
    const durSeries = bucketMedianDurations(runs, sum.since, sum.now, 12);
    const rescuedSeries = downsampleSum(tl.map((x, idx) => {
      const step = Math.max(1, (sum.now - sum.since) / Math.max(1, tl.length));
      const t0 = sum.since + idx * step, t1 = t0 + step;
      return runs.filter((r) => r.fallback && r.startedAt >= t0 && r.startedAt < t1).length;
    }), 12);
    const runningDots = h('div', { class: 'kpi-dots' }, ...(liveAgents.length ? liveAgents.map((ag) => hDot(ag)) : [h('span', { class: 'muted', text: '–' })]));

    k.append(
      kpi('Running', String(T.running), T.running ? `${liveAgents.length} active agent${liveAgents.length === 1 ? '' : 's'}` : 'Idle', '', null, runningDots),
      kpi('Runs', fmtN(T.runs), [`${T.finished} ok · `, h('span', { class: 's-bad', text: `${T.failed} failed` })], '', runSeries),
      kpi('Success', fmtPct(T.successRate), T.successRate == null ? 'No finished runs' : 'Of finished runs', srCls === 'bad' ? 'bad' : '', srSeries),
      kpi('Tokens', fmtN(tokens), `${fmtN(T.tokensIn)} in · ${fmtN(T.tokensOut)} out`, '', tokSeries),
      kpi('Median', fmtMs(T.medianMs), T.p95Ms != null ? `p95 ${fmtMs(T.p95Ms)}` : '–', '', durSeries),
      kpi('Cost', fmtCost(T.cost), T.cost == null ? 'Not reported' : 'Reported agents', '', tokSeries),
      kpi('Rescued', String(T.rescued), T.rateLimited ? `${T.rateLimited} rate-limited` : 'Saved by fallback', '', rescuedSeries),
      kpi('Tool calls', fmtN(T.toolCalls), T.runs ? `${(T.toolCalls / T.runs).toFixed(1)} / run` : '–', '', runSeries)
    );
  }

  const lr = clear($('#live-runs'));
  $('#live-count').textContent = live.length ? `${live.length} active` : 'Idle';
  if (!live.length) lr.append(h('div', { class: 'empty', text: 'Nothing running right now.' }));
  for (const r of live) {
    lr.append(h('button', { class: 'run-card', type: 'button', onclick: () => openRun(r.id) },
      hDot(r.agent),
      h('span', { class: 'rc-title', text: `${labelOf(r.agent)}${r.model ? ' · ' + r.model : ''}` }),
      h('span', { class: 'rc-t', 'data-start': r.startedAt, text: fmtMs(Date.now() - r.startedAt) }),
      h('span', { class: 'rc-sub', text: `last event ${ago(r.lastEventAgoMs)} · ${r.toolCalls} tool${r.toolCalls === 1 ? '' : 's'} · ${r.origin}` })));
  }

  renderTimeline(sum, A, d.runs || []);
  renderAgents(sum, A);
  renderContext(d, A);
  renderTools(sum);
  renderRuns(runs);
}

// --- Subscription Quota ---
const PROVIDER_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', gemini: 'Gemini' };

function fmtReset(resetAt) {
  if (resetAt == null) return '';
  const diff = resetAt - Date.now();
  if (diff <= 0) return 'resetting soon';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'resets <1m';
  if (mins < 60) return `resets ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `resets ${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `resets ${days}d ${hrs % 24}h`;
}

function renderQuotaMeter(agent, usedPct, resetAt, measured) {
  if (!measured || usedPct == null) {
    return h('div', { class: 'quota-meter' },
      h('span', { class: 'quota-unmeasured', text: 'Not measured' }));
  }
  const rem = Math.max(0, Math.min(100, Math.round(100 - usedPct)));
  const cls = rem < 10 ? 'crit' : rem < 30 ? 'warn' : '';
  const rs = fmtReset(resetAt);
  return h('div', { class: 'quota-meter' },
    h('div', { class: 'quota-top' },
      h('span', { class: `quota-pct ${cls}`.trim(), text: `${rem}%` }),
      rs ? h('span', { class: 'quota-reset', text: rs }) : null),
    h('div', { class: 'quota-track' },
      h('div', { class: `quota-fill ${cls}`.trim(), style: { '--hc': color(agent), width: `${rem}%` } })));
}

function renderQuota() {
  const el = clear($('#quota'));
  if (!el) return;
  if (state.quotaLoading) {
    for (let i = 0; i < 4; i++) el.append(h('div', { class: 'quota-skel', 'aria-hidden': 'true' }));
    return;
  }
  if (state.quotaError) {
    el.append(h('div', { class: 'empty', text: `Quota unavailable: ${state.quotaError}` }));
    return;
  }
  const providers = state.quota?.providers || [];
  if (!providers.length) {
    el.append(h('div', { class: 'empty', text: 'No providers reported.' }));
    return;
  }
  el.append(h('div', { class: 'quota-hdr' },
    h('span', { text: 'Provider' }),
    h('span', { text: '5h remaining' }),
    h('span', { text: 'Weekly' })));
  for (const p of providers) {
    const name = labelOf(p.agent);
    if (!p.measured || p.usedPercent == null) {
      el.append(h('div', { class: 'quota-row' },
        h('div', { class: 'quota-prov' }, hDot(p.agent), name),
        h('span', { class: 'quota-unmeasured-span', text: 'Not measured' })));
      continue;
    }
    el.append(h('div', { class: 'quota-row' },
      h('div', { class: 'quota-prov' }, hDot(p.agent), name),
      renderQuotaMeter(p.agent, p.usedPercent, p.resetAt, p.measured),
      renderQuotaMeter(p.agent, p.secondaryPercent, p.secondaryResetAt, p.measured && p.secondaryPercent != null)));
  }
}

async function loadQuota() {
  try {
    const r = await api('/api/quota');
    if (r.status === 401) throw new Error('unauthorized');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.quota = await r.json();
    state.quotaError = null;
    state.quotaAt = Date.now();
  } catch (e) {
    if (!state.quota) state.quotaError = e.message;
  } finally {
    state.quotaLoading = false;
    renderQuota();
  }
}

function renderAgents(sum, A) {
  const el = clear($('#agents')), rows = Object.entries(sum.byAgent).filter(([a]) => !A || a === A);
  const totalTk = rows.reduce((acc, [, v]) => acc + v.tokensIn + v.tokensOut, 0);
  $('#agents-total').textContent = totalTk ? `Total ${fmtN(totalTk)}` : '';
  if (!rows.length) return el.append(h('div', { class: 'empty' }, 'No runs yet. Try ', h('code', { text: 'ab ask claude "hello"' })));
  const maxTk = Math.max(1, ...rows.map(([, v]) => v.tokensIn + v.tokensOut));
  const list = h('div', { class: 'ag-list' });
  for (const [a, v] of rows.sort((x, y) => y[1].tokensIn + y[1].tokensOut - (x[1].tokensIn + x[1].tokensOut))) {
    const tk = v.tokensIn + v.tokensOut;
    const share = totalTk ? (tk / totalTk) * 100 : 0;
    const meta = `${v.runs} runs · success ${fmtPct(v.successRate)} · median ${fmtMs(v.medianMs)} · ${v.toolCalls} tools`;
    list.append(h('div', { class: 'ag-row', title: meta },
      h('span', { class: 'ag-name' }, hDot(a), labelOf(a)),
      h('span', { class: 'ag-tok', text: fmtN(tk) }),
      h('span', { class: 'ag-pct', text: `${share.toFixed(1)}%` }),
      h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: { '--hc': color(a), width: `${Math.max(2, (tk / maxTk) * 100)}%` } }))));
  }
  el.append(list);
}

function renderContext(d, A) {
  const el = clear($('#context'));
  const ss = d.sessions.filter((s) => s.pct != null && s.tokens > 0 && (!A || s.agent === A)).sort((a, b) => b.pct - a.pct).slice(0, 6);
  if (!ss.length) return el.append(h('div', { class: 'empty', text: 'No sessions with a known context size.' }));
  const box = h('div', { class: 'ctx-list' });
  for (const s of ss) {
    const crit = s.pct >= 0.9;
    const rawId = s.sessionId || s.agent;
    const sid = midEllipsis(rawId, 12);
    box.append(h('div', { class: 'ctx-row', title: `${labelOf(s.agent)}${s.model ? ' · ' + s.model : ''} · ${rawId}${s.exact ? '' : ' (est)'}` },
      h('span', { class: 'ctx-id' }, hDot(s.agent), sid),
      h('div', { class: 'ctx-mid' },
        h('div', { class: 'ctx-nums', text: `${fmtN(s.tokens)} / ${fmtN(s.window)}` }),
        h('div', { class: 'bar-track' }, h('div', { class: `bar-fill ${crit ? 'crit' : ''}`.trim(), style: { '--hc': color(s.agent), width: `${Math.max(2, Math.min(100, s.pct * 100))}%` } }))),
      h('span', { class: `ctx-pct ${crit ? 'crit' : ''}`.trim(), text: fmtPct(s.pct) })));
  }
  el.append(box);
}

function renderTools(sum) {
  const el = clear($('#tools'));
  const rows = sum.topTools || [];
  if (!rows.length) return el.append(h('div', { class: 'empty', text: 'No tool calls recorded.' }));
  const total = Math.max(1, rows.reduce((s, t) => s + t.count, 0));
  const max = Math.max(1, ...rows.map((t) => t.count));
  const box = h('div', { class: 'tool-list' });
  for (const t of rows.slice(0, 6)) {
    const share = (t.count / total) * 100;
    box.append(h('div', { class: 'tool-row' },
      h('span', { class: 'tool-name', title: t.name, text: t.name }),
      h('span', { class: 'tool-cnt', text: fmtN(t.count) }),
      h('span', { class: 'tool-pct', text: `${share.toFixed(1)}%` }),
      h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill tool-fill', style: { width: `${Math.max(2, (t.count / max) * 100)}%` } }))));
  }
  el.append(box);
}

function renderTimeline(sum, A, allRuns = []) {
  const el = clear($('#timeline')), rawTl = sum.timeline || [], W = 820, H = 210, P = { l: 38, r: 8, t: 12, b: 24 }, iw = W - P.l - P.r, ih = H - P.t - P.b;
  const tokens = state.metric === 'tokens';
  const allAgents = Object.keys(sum.byAgent || {}).sort();
  const visibleAgents = A ? [A] : allAgents;

  // Build per-bucket byAgent from API if present, otherwise bin from allRuns so stacked harness colors always work
  const hasApiByAgent = rawTl.some((b) => b.byAgent && Object.keys(b.byAgent).length > 0);
  const rawStep = Math.max(1, (sum.now - sum.since) / Math.max(1, rawTl.length));
  const fallbackSplit = hasApiByAgent ? null : rawTl.map(() => ({}));
  if (fallbackSplit && allRuns.length) {
    for (const r of allRuns) {
      if (r.startedAt < sum.since || r.startedAt > sum.now) continue;
      const idx = Math.min(rawTl.length - 1, Math.max(0, Math.floor((r.startedAt - sum.since) / rawStep)));
      const ba = (fallbackSplit[idx][r.agent] ||= { ok: 0, failed: 0, tokens: 0 });
      if (r.status === 'finished') ba.ok++;
      else if (isFailed(r)) ba.failed++;
      ba.tokens += (r.usage?.input || 0) + (r.usage?.output || 0);
    }
  }

  // Group into <=24 clean bars for readability
  const grp = rawTl.length > 24 ? Math.ceil(rawTl.length / 24) : 1;
  const tl = [];
  for (let i = 0; i < rawTl.length; i += grp) {
    const mergedByAgent = {};
    let okSum = 0, failSum = 0, tokSum = 0;
    for (let j = i; j < Math.min(rawTl.length, i + grp); j++) {
      const b = rawTl[j];
      okSum += b.ok || 0;
      failSum += b.failed || 0;
      tokSum += b.tokens || 0;
      const src = hasApiByAgent ? (b.byAgent || {}) : (fallbackSplit[j] || {});
      for (const [ag, v] of Object.entries(src)) {
        const m = (mergedByAgent[ag] ||= { ok: 0, failed: 0, tokens: 0 });
        m.ok += v.ok || 0;
        m.failed += v.failed || 0;
        m.tokens += v.tokens || 0;
      }
    }
    tl.push({ t: rawTl[i].t, ok: okSum, failed: failSum, tokens: tokSum, byAgent: mergedByAgent });
  }

  const bucketData = (b) => {
    const segs = [];
    let failed = 0;
    const map = b.byAgent || {};
    const order = A ? [A] : [...visibleAgents, ...Object.keys(map).filter((k) => !visibleAgents.includes(k))];
    for (const ag of order) {
      const ba = map[ag];
      if (!ba) continue;
      const v = tokens ? ba.tokens : (ba.ok + ba.failed);
      if (v > 0) segs.push({ agent: ag, val: v, ok: ba.ok, failed: ba.failed, tokens: ba.tokens });
      failed += ba.failed || 0;
    }
    const total = segs.reduce((s, x) => s + x.val, 0);
    return { segs, total, failed };
  };

  const parsed = tl.map(bucketData);
  const max0 = Math.max(1, ...parsed.map((p) => p.total));
  const max = tokens ? max0 : Math.ceil(max0 / 4) * 4;
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': tokens ? 'Tokens over time' : 'Runs over time' });
  const tip = h('div', { class: 'chart-tip', hidden: true });

  for (let i = 0; i <= 4; i++) {
    const y = P.t + ih - (ih * i) / 4;
    svg.append(sv('line', { class: 'grid', x1: P.l, x2: W - P.r, y1: y, y2: y }));
    const t = sv('text', { class: 'ax', x: P.l - 6, y: y + 4, 'text-anchor': 'end' });
    t.textContent = tokens ? fmtN((max * i) / 4) : String(Math.round((max * i) / 4));
    svg.append(t);
  }

  const bw = iw / Math.max(1, tl.length);
  tl.forEach((b, i) => {
    const { segs, total, failed } = parsed[i];
    const x = P.l + i * bw + 1.5, w = Math.max(2, bw - 3);
    const g = sv('g', { class: 'bar-hit' });
    g.append(sv('rect', { x, y: P.t, width: w, height: ih, fill: 'transparent' }));
    let curY = P.t + ih;
    for (const seg of segs) {
      const hSeg = (seg.val / max) * ih;
      curY -= hSeg;
      g.append(sv('rect', { x, y: curY, width: w, height: Math.max(1, hSeg), rx: 1, fill: color(seg.agent) }));
    }
    if (failed > 0 && total > 0) {
      const capH = 4;
      g.append(sv('rect', { x, y: Math.max(P.t, curY - capH), width: w, height: capH, rx: 1, fill: 'var(--bad)', 'fill-opacity': '0.35', stroke: 'var(--bad)', 'stroke-width': '1.4' }));
    }
    const detail = segs.map((s) => `${labelOf(s.agent)}: ${tokens ? fmtN(s.tokens) : s.val}`).join(' · ');
    const tipText = `${fmtDateTime(b.t)}${detail ? ' · ' + detail : ' · 0'}${failed ? ` (${failed} failed)` : ''}`;
    g.addEventListener('mouseenter', () => {
      const rect = el.getBoundingClientRect();
      const px = ((x + w / 2) / W) * rect.width;
      const py = (Math.max(P.t, curY) / H) * rect.height - 6;
      tip.textContent = tipText;
      tip.style.setProperty('left', `${Math.max(60, Math.min(rect.width - 60, px))}px`);
      tip.style.setProperty('top', `${Math.max(24, py)}px`);
      tip.hidden = false;
    });
    g.addEventListener('mouseleave', () => { tip.hidden = true; });
    svg.append(g);
  });

  const sinceMs = sum.now - sum.since;
  const nBars = Math.max(1, tl.length);
  [0, 0.25, 0.5, 0.75, 1].forEach((p, idx) => {
    const bi = Math.min(nBars - 1, Math.round(p * (nBars - 1)));
    const xPos = P.l + (bi + 0.5) * bw;
    const t = sv('text', { class: 'ax', x: xPos, y: H - 6, 'text-anchor': idx === 0 ? 'start' : idx === 4 ? 'end' : 'middle' });
    t.textContent = fmtChartAxis(tl[bi]?.t ?? (sum.since + p * sinceMs), sinceMs);
    svg.append(t);
  });
  el.append(svg, tip);

  const lg = clear($('#timeline-legend'));
  for (const ag of visibleAgents) {
    lg.append(h('span', { class: 'legend-item' }, h('i', { class: 'legend-sq', style: { '--hc': color(ag) } }), labelOf(ag)));
  }
  if (!tokens) lg.append(h('span', { class: 'legend-item' }, h('i', { class: 'legend-fail' }), 'Failure'));
}

function renderRuns(runs) {
  const f = state.status;
  const q = state.search.trim().toLowerCase();
  const filtered = runs.filter((r) => {
    const okStatus = (
      f === 'active' ? (r.status === 'active' || r.status === 'idle') :
      f === 'ok' ? r.status === 'finished' :
      f === 'failed' ? isFailed(r) :
      f === 'rescued' ? !!r.fallback : true
    );
    if (!okStatus) return false;
    if (!q) return true;
    return [r.agent, r.model, r.origin, r.status, r.error, r.fallback?.used].some((v) => v && String(v).toLowerCase().includes(q));
  });
  const rows = filtered.slice(0, 150);
  $('#runs-title').textContent = `Recent runs (${filtered.length})`;
  const foot = $('#runs-foot');
  foot.textContent = rows.length ? `Showing ${rows.length} of ${filtered.length}` : '';

  const tb = clear($('#runs tbody'));
  const empty = $('#empty'); empty.hidden = rows.length > 0;
  if (!rows.length) {
    clear(empty).append(runs.length ? 'No runs match this filter.' : h('div', null, 'No runs recorded in this window yet. ', h('code', { text: 'ab ask claude "hello"' })));
  }
  for (const r of rows) {
    const tokStr = r.usage ? `${fmtN(r.usage.input)} / ${fmtN(r.usage.output)}` : '–';
    const tr = h('tr', { tabindex: '0', onclick: () => openRun(r.id), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRun(r.id); } } },
      h('td', { class: 'muted', text: fmtDateTime(r.startedAt) }),
      h('td', null, h('span', { class: 'ag-cell' }, hDot(r.agent), labelOf(r.agent))),
      h('td', { class: 'muted', title: r.model || '', text: r.model || '–' }),
      h('td', { class: 'muted', text: r.origin }),
      h('td', null, statusChip(r)),
      h('td', { class: 'num', text: fmtMs(r.elapsedMs) }),
      h('td', { class: 'num', text: tokStr }),
      h('td', { class: 'num', text: String(r.toolCalls) + (r.toolCallsPartial ? '+' : '') }));
    tb.append(tr);
  }
}

async function openRun(id) {
  state.openRun = id; $('#drawer').hidden = false; $('#scrim').hidden = false;
  const body = clear($('#d-body')); body.append(h('div', { class: 'muted', text: 'Loading…' }));
  try {
    const r = await (await api('/api/run/' + encodeURIComponent(id))).json();
    if (r.error && !r.id) throw new Error(r.error);
    $('#d-title').textContent = `${labelOf(r.agent)}${r.model ? ' · ' + r.model : ''}`;
    clear(body);
    const dur = (r.endedAt || Date.now()) - r.startedAt;
    body.append(h('dl', { class: 'kv' },
      h('dt', { text: 'State' }), h('dd', null, statusChip({ status: r.state === 'done' ? 'finished' : r.state === 'running' ? 'active' : r.state, fallback: r.fallback, error: r.error })),
      h('dt', { text: 'Started' }), h('dd', { text: fmtDateTime(r.startedAt) }),
      h('dt', { text: 'Duration' }), h('dd', { text: fmtMs(dur) }),
      h('dt', { text: 'Source' }), h('dd', { text: r.origin || 'bridge' }),
      h('dt', { text: 'Directory' }), h('dd', { class: 'mono', text: r.cwd || '–' }),
      h('dt', { text: 'Session' }), h('dd', { class: 'mono', text: r.sessionId || '–' }),
      h('dt', { text: 'Tokens' }), h('dd', { text: r.usage ? `${fmtN(r.usage.input)} in · ${fmtN(r.usage.output)} out` : '–' }),
      h('dt', { text: 'Cost' }), h('dd', { text: fmtCost(r.cost) }),
      r.fallback ? [h('dt', { text: 'Fallback' }), h('dd', { text: `answered by ${r.fallback.used} after ${r.fallback.attempts.map((a) => `${a.agent} ${a.code}`).join(', ')}` })] : null));
    if (r.error) body.append(h('div', { class: 'sec-t', text: 'Error' }), h('pre', { class: 'blk', text: r.error }));
    if (r.promptHead) body.append(h('div', { class: 'sec-t', text: 'Prompt (first 400 chars)' }), h('pre', { class: 'blk', text: r.promptHead }));
    if (r.textTail) body.append(h('div', { class: 'sec-t', text: 'Output (last chars)' }), h('pre', { class: 'blk', text: r.textTail }));
    const tools = Object.entries(r.tools?.byName || {});
    if (tools.length) body.append(h('div', { class: 'sec-t', text: `Tool calls (${r.tools.total})` }), h('div', null, tools.map(([n, c]) => h('span', { class: 'chip-gap', text: `${n} × ${c}` }))));
    if (r.subagents?.length) {
      body.append(
        h('div', { class: 'sec-t', text: `Subagents (${r.subagents.length})` }),
        h('div', { class: 'ag-list' }, r.subagents.map((s) => h('div', { class: 'tool-row' },
          h('span', { class: 'tool-name', text: `${s.name} [${s.state}]` }),
          h('span', { class: 'muted', text: s.task ? (s.task.slice(0, 50) + (s.task.length > 50 ? '…' : '')) : s.id })))));
    }
    if (r.files?.length) body.append(h('div', { class: 'sec-t', text: 'Files touched' }), h('pre', { class: 'blk', text: r.files.join('\n') }));
  } catch (e) { clear(body).append(h('div', { class: 'empty', text: 'Could not load this run: ' + e.message })); }
}
function closeRun() { state.openRun = null; $('#drawer').hidden = true; $('#scrim').hidden = true; }

async function tick() {
  if (state.paused || document.hidden) return schedule();
  try {
    const r = await api('/api/stats?since=' + state.since);
    if (r.status === 401) throw new Error('unauthorized (open the URL with ?token=…)');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.data = await r.json(); state.fails = 0; state.lastTickAt = Date.now();
    const l = $('#live'); l.className = 'live on';
    render();
    updateLiveText();
  } catch (e) { state.fails++; const l = $('#live'); l.className = 'live err'; l.lastChild.textContent = state.fails > 1 ? 'Disconnected' : 'Retrying…'; }
  schedule();
}
function schedule() { clearTimeout(state.timer); state.timer = setTimeout(tick, state.data && state.data.global.activeRuns ? 1500 : 3000); }

updateThemeLabel();
$('#since').value = String(state.since); if ($('#since').value !== String(state.since)) $('#since').value = '86400000';
$('#since').addEventListener('change', (e) => { state.since = +e.target.value; save(); tick(); });
$('#agent').addEventListener('change', (e) => { state.agent = e.target.value; render(); });
$('#runs-search').addEventListener('input', (e) => { state.search = e.target.value; if (state.data) render(); });
$('#pause').addEventListener('click', (e) => {
  state.paused = !state.paused;
  const btn = e.currentTarget;
  btn.setAttribute('aria-pressed', String(state.paused));
  const sp = btn.querySelector('span');
  if (sp) sp.textContent = state.paused ? 'Resume' : 'Pause';
  const l = $('#live'); l.className = state.paused ? 'live' : 'live on';
  if (state.paused) l.lastChild.textContent = 'Paused'; else tick();
});
$('#theme').addEventListener('click', () => {
  const r = document.documentElement, cur = r.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  r.dataset.theme = cur === 'dark' ? 'light' : 'dark';
  updateThemeLabel();
  save();
});
document.querySelectorAll('[data-metric]').forEach((b) => b.addEventListener('click', () => { state.metric = b.dataset.metric; document.querySelectorAll('[data-metric]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); if (state.data) renderTimeline(state.data.summary, state.agent, state.data.runs || []); }));
document.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => { state.status = b.dataset.status; document.querySelectorAll('[data-status]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); render(); }));
$('#d-close').addEventListener('click', closeRun); $('#scrim').addEventListener('click', closeRun);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRun(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    tick();
    if (Date.now() - state.quotaAt >= 60000) loadQuota();
  }
});
setInterval(() => {
  document.querySelectorAll('.run-card .rc-t[data-start]').forEach((e) => { e.textContent = fmtMs(Date.now() - +e.dataset.start); });
  updateLiveText();
}, 1000);
setInterval(() => { if (!state.paused && !document.hidden) loadQuota(); }, 60000);

// --- Time Machine (Checkpoints) ---
let activeCheckpointId = null;

async function loadCheckpoints() {
  try {
    const res = await api('/api/checkpoints');
    if (!res.ok) return;
    const { checkpoints } = await res.json();
    const tbody = clear($('#checkpoints-body'));
    const emptyEl = $('#checkpoints-empty');
    const wrapEl = $('#checkpoints-wrap');
    const cardEl = $('#time-machine-card');
    if (!checkpoints || checkpoints.length === 0) {
      if (cardEl) cardEl.classList.add('is-empty');
      if (emptyEl) emptyEl.hidden = false;
      if (wrapEl) wrapEl.hidden = true;
      tbody.append(h('tr', null, h('td', { colspan: '5', class: 'muted table-empty', text: 'No checkpoints recorded yet.' })));
      return;
    }
    if (cardEl) cardEl.classList.remove('is-empty');
    if (emptyEl) emptyEl.hidden = true;
    if (wrapEl) wrapEl.hidden = false;
    for (const cp of checkpoints) {
      const btn = h('button', { class: 'btn btn-sm view-diff-btn', type: 'button', text: 'Diff' });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        viewDiff(cp.id);
      });
      tbody.append(h('tr', { 'data-cp-id': cp.id },
        h('td', { text: fmtDateTime(cp.createdAt) }),
        h('td', null, h('code', { text: cp.id })),
        h('td', { text: cp.sessionId || 'default' }),
        h('td', { text: cp.message || '–' }),
        h('td', { class: 'num' }, btn)
      ));
    }
  } catch (e) {
    console.error('Failed to load checkpoints', e);
  }
}

async function viewDiff(id) {
  activeCheckpointId = id;
  const panel = $('#diff-panel');
  const code = $('#diff-code');
  const title = $('#diff-title');
  title.textContent = `Diff with snapshot: ${id}`;
  code.textContent = 'Loading diff…';
  panel.hidden = false;
  try {
    const res = await api(`/api/checkpoints/${encodeURIComponent(id)}/diff`);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    code.textContent = data.diff || '(No changes between workspace and this checkpoint)';
  } catch (e) {
    code.textContent = `Error loading diff: ${e.message}`;
  }
}

$('#rollback-btn')?.addEventListener('click', async () => {
  if (!activeCheckpointId) return;
  if (!confirm(`Roll back working directory to snapshot ${activeCheckpointId}? Uncommitted changes will be replaced.`)) return;
  try {
    const res = await api(`/api/checkpoints/${encodeURIComponent(activeCheckpointId)}/rollback`, { method: 'POST' });
    if (!res.ok) throw new Error(await res.text());
    alert(`Rolled back to snapshot ${activeCheckpointId}`);
    $('#diff-panel').hidden = true;
    loadCheckpoints();
  } catch (e) {
    alert(`Rollback failed: ${e.message}`);
  }
});

$('#close-diff-btn')?.addEventListener('click', () => {
  const panel = $('#diff-panel');
  if (panel) panel.hidden = true;
  activeCheckpointId = null;
});

$('#refresh-checkpoints')?.addEventListener('click', loadCheckpoints);

renderQuota();
loadQuota();
loadCheckpoints();
tick();
