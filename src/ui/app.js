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
  metric: 'runs',
  paused: false,
  data: null,
  quota: null,
  quotaLoading: true,
  quotaError: null,
  quotaAt: 0,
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
const fmtClock = (d) => `${fmtHm(d)}:${pad2(d.getSeconds())}`;
const fmtN = (n) => (n == null ? '–' : n >= 1e9 ? (n / 1e9).toFixed(1) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(0) + 'K' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));
const fmtMs = (ms) => { if (ms == null) return '–'; if (ms < 1000) return Math.round(ms) + 'ms'; const s = ms / 1000; if (s < 60) return s.toFixed(s < 10 ? 1 : 0) + 's'; const m = Math.floor(s / 60); if (m < 60) return m + 'm ' + pad2(Math.round(s % 60)) + 's'; return Math.floor(m / 60) + 'h ' + pad2(m % 60) + 'm'; };
const fmtPct = (x) => (x == null ? '–' : (x * 100).toFixed(x === 1 || x === 0 ? 0 : 1) + '%');
const fmtCost = (c) => (c == null ? '–' : '$' + (c < 1 ? c.toFixed(4) : c.toFixed(2)));
const fmtDateTime = (t) => {
  const d = new Date(t), now = new Date();
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayStart(d) - dayStart(now)) / 86400000);
  const hm = fmtHm(d);
  if (diffDays === 0) return `Today ${hm}`;
  if (diffDays === -1) return `Yesterday ${hm}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
};
const fmtChartAxis = (t, sinceMs) => {
  const d = new Date(t);
  if (sinceMs <= 86400000) return sinceMs <= 3600000 ? fmtHm(d) : `${pad2(d.getHours())}:00`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};
const ago = (ms) => (ms == null ? '' : ms < 2000 ? 'just now' : fmtMs(ms) + ' ago');

const agentTag = (a, label) => h('span', { class: 'hl-name' }, h('span', { class: 'agent-dot' }), String(label || a));
const statusLabel = { finished: 'ok', error: 'failed', timeout: 'timed out', lost: 'lost', active: 'running', idle: 'running · quiet', cancelled: 'cancelled' };
const badge = (s) => h('span', { class: `badge s-${s}`, text: statusLabel[s] || s });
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
  return clean.length > 26 ? clean.slice(0, 24) + '…' : clean;
};
const runTokens = (r) => (r.usage ? (r.usage.input || 0) + (r.usage.output || 0) : null);

function kpi(label, value, sub, cls, valCls) {
  return h('div', { class: `kpi ${cls || ''}`.trim() },
    h('div', { class: 'l', text: label }),
    h('div', { class: `v ${valCls || ''}`.trim(), text: value }),
    sub ? h('div', { class: 's', text: sub }) : null);
}

function render() {
  const d = state.data; if (!d) return;
  const sum = d.summary, tot = sum.total;
  const agents = Object.keys(sum.byAgent).sort(), sel = $('#agent');
  if ([...sel.options].slice(1).map((o) => o.value).join() !== agents.join()) {
    const cur = state.agent;
    clear(sel).append(h('option', { value: '', text: 'All agents' }), ...agents.map((a) => h('option', { value: a, text: a })));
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
    k.append(kpi('Runs', '0', 'No runs in this window', 'kpi-empty'));
  } else {
    const tokens = T.tokensIn + T.tokensOut;
    const srCls = T.successRate == null ? '' : T.successRate < 0.6 ? 'bad' : '';
    k.append(
      kpi('Running now', String(T.running), T.running ? `${liveAgents.length} agent${liveAgents.length === 1 ? '' : 's'}` : 'Idle', '', T.running ? 'ok' : ''),
      kpi('Runs', fmtN(T.runs), `${T.finished} ok · ${T.failed} failed${T.cancelled ? ' · ' + T.cancelled + ' cancelled' : ''}`),
      kpi('Success rate', fmtPct(T.successRate), T.successRate == null ? 'No finished runs' : 'Of finished runs', '', srCls),
      kpi('Tokens', fmtN(tokens), `${fmtN(T.tokensIn)} in · ${fmtN(T.tokensOut)} out`),
      kpi('Median duration', fmtMs(T.medianMs), T.p95Ms != null ? `p95 ${fmtMs(T.p95Ms)}` : '–'),
      kpi('Reported cost', fmtCost(T.cost), T.cost == null ? 'Not reported' : 'Reporting agents'),
      kpi('Rescued', String(T.rescued), T.rateLimited ? `${T.rateLimited} rate-limited` : 'Saved by fallback'),
      kpi('Tool calls', fmtN(T.toolCalls), T.runs ? `${(T.toolCalls / T.runs).toFixed(1)} per run` : '–')
    );
  }

  const lr = clear($('#live-runs'));
  $('#live-count').textContent = live.length ? `${live.length} active` : '';
  if (!live.length) lr.append(h('div', { class: 'empty', text: 'Nothing running' }));
  for (const r of live) {
    const subCount = r.subagents?.length || 0;
    const tip = `${r.toolCalls} tool call${r.toolCalls === 1 ? '' : 's'} · last event ${ago(r.lastEventAgoMs)} · ${r.origin}${r.cwd ? ' · ' + r.cwd : ''}`;
    lr.append(h('button', { class: 'run-card', type: 'button', title: tip, onclick: () => openRun(r.id) },
      h('span', { class: `dot ${r.status}` }),
      h('span', { class: 'rc-agent', text: r.agent }),
      h('span', { class: 'rc-model', text: `${r.model || '–'}${subCount ? ` · ${subCount} subagent${subCount === 1 ? '' : 's'}` : ''}` }),
      h('span', { class: 't', 'data-start': r.startedAt, text: fmtMs(Date.now() - r.startedAt) })));
  }

  renderTimeline(sum);
  renderAgents(sum, A);
  renderContext(d, A);
  renderRuns(runs);
  renderList($('#tools'), sum.topTools.map((t) => [t.name, t.count]), 'No tool calls recorded');
  renderList($('#origins'), Object.entries(sum.byOrigin).sort((a, b) => b[1] - a[1]), 'No runs recorded', { cli: 'ab CLI', proxy: 'OpenAI/Anthropic proxy', 'bridge-sync': 'MCP bridge (ask)', bridge: 'MCP bridge (dispatch)', tracker: 'Library' });
}

// --- Subscription Quota ---
const PROVIDER_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', gemini: 'Gemini' };

function fmtWindow(mins) {
  if (!mins || mins <= 0) return 'Primary';
  if (mins >= 60) {
    const hrs = mins / 60;
    return Number.isInteger(hrs) ? `${hrs}h` : `${Math.round(hrs)}h`;
  }
  return `${mins}m`;
}

function fmtReset(resetAt) {
  if (resetAt == null) return '';
  const diff = resetAt - Date.now();
  if (diff <= 0) return 'resetting soon';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'resets < 1m';
  if (mins < 60) return `resets ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `resets ${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `resets ${days}d ${hrs % 24}h`;
}

function quotaCls(rem) {
  return rem < 10 ? 'crit' : rem < 30 ? 'warn' : '';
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
    el.append(h('div', { class: 'empty', text: 'No providers reported' }));
    return;
  }
  for (const p of providers) {
    const name = PROVIDER_NAMES[p.agent] || p.agent;
    const measured = p.measured && p.usedPercent != null;
    if (!measured) {
      el.append(h('div', { class: 'quota-row' },
        h('div', { class: 'quota-provider', text: name }),
        h('div', { class: 'quota-main' },
          h('span', { class: 'quota-unmeasured', text: 'Not measured' })),
        h('div', { class: 'quota-side' })));
      continue;
    }
    const rem = Math.max(0, Math.min(100, Math.round(100 - p.usedPercent)));
    const cls = quotaCls(rem);
    const rs = fmtReset(p.resetAt);
    const hasWeekly = p.secondaryPercent != null;
    const wRem = hasWeekly ? Math.max(0, Math.min(100, Math.round(100 - p.secondaryPercent))) : null;
    const wCls = wRem != null ? quotaCls(wRem) : '';
    el.append(h('div', { class: 'quota-row' },
      h('div', { class: 'quota-provider', text: name }),
      h('div', { class: 'quota-main' },
        h('div', { class: 'quota-top' },
          h('span', { class: 'quota-win', text: fmtWindow(p.windowMinutes) }),
          h('span', { class: `quota-pct ${cls}`.trim(), text: `${rem}%` })),
        h('div', { class: 'quota-track' },
          h('div', { class: `quota-fill ${cls}`.trim(), style: { width: `${rem}%` } }))),
      h('div', { class: 'quota-side' },
        rs ? h('div', { text: rs }) : null,
        hasWeekly ? h('div', null, 'weekly ', h('span', { class: `quota-side-pct ${wCls}`.trim(), text: `${wRem}%` })) : null)));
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

function renderList(el, rows, empty, names = {}) {
  clear(el); if (!rows.length) return el.append(h('div', { class: 'empty', text: empty }));
  const max = Math.max(1, ...rows.map((r) => r[1]));
  const box = h('div', { class: 'hairline-list' });
  for (const [n, c] of rows) {
    box.append(h('div', { class: 'bd-row' },
      h('span', { class: 'hl-name', title: n, text: names[n] || n }),
      h('div', { class: 'ag-track' }, h('div', { class: 'ag-fill', style: { width: `${(c / max) * 100}%` } })),
      h('span', { class: 'bd-val', text: fmtN(c) })));
  }
  el.append(box);
}

function renderAgents(sum, A) {
  const el = clear($('#agents')), rows = Object.entries(sum.byAgent).filter(([a]) => !A || a === A);
  if (!rows.length) return el.append(h('div', { class: 'empty' }, 'No runs yet. Try ', h('code', { text: 'ab ask claude "hello"' })));
  const totalTk = Math.max(1, rows.reduce((acc, [, v]) => acc + v.tokensIn + v.tokensOut, 0));
  const list = h('div', { class: 'hairline-list' });
  for (const [a, v] of rows.sort((x, y) => y[1].tokensIn + y[1].tokensOut - (x[1].tokensIn + x[1].tokensOut))) {
    const tk = v.tokensIn + v.tokensOut;
    const meta = [
      `${v.runs} run${v.runs === 1 ? '' : 's'}`,
      `success ${fmtPct(v.successRate)}`,
      `median ${fmtMs(v.medianMs)}`,
      `${v.toolCalls} tools`,
      v.cost != null ? `cost ${fmtCost(v.cost)}` : null,
      v.rescued ? `${v.rescued} rescued` : null,
      v.rateLimited ? `${v.rateLimited} rate-limited` : null,
    ].filter(Boolean).join(' · ');
    list.append(h('div', { class: 'ag-row', title: meta },
      agentTag(a),
      h('div', { class: 'ag-track' }, h('div', { class: 'ag-fill', style: { width: `${Math.max(2, (tk / totalTk) * 100)}%` } })),
      h('span', { class: 'ag-val', text: fmtN(tk) })));
  }
  el.append(list);
}

function renderContext(d, A) {
  const el = clear($('#context')), lg = clear($('#context-legend'));
  const ss = d.sessions.filter((s) => s.pct != null && s.tokens > 0 && (!A || s.agent === A)).sort((a, b) => b.pct - a.pct).slice(0, 6);
  if (!ss.length) return el.append(h('div', { class: 'empty', text: 'No sessions with a known context size' }));
  const box = h('div', { class: 'ctx-list' });
  for (const s of ss) {
    const cls = s.pct >= 0.7 ? 'warn' : '';
    const sid = s.sessionId ? s.sessionId.slice(0, 6) : '';
    box.append(h('div', { class: 'ctx-row', title: `${s.agent}${s.model ? ' · ' + s.model : ''}${sid ? ' · ' + sid : ''} (${fmtN(s.tokens)} / ${fmtN(s.window)}${s.exact ? '' : ' est'})` },
      h('div', { class: 'ctx-head' },
        h('span', { class: 'ctx-agent' },
          h('span', { class: 'agent-dot' }),
          s.agent,
          sid ? h('span', { class: 'ctx-sid', text: sid }) : null),
        h('div', { class: 'ctx-meta' },
          h('span', { class: 'ctx-sub' }, `${fmtN(s.tokens)}/${fmtN(s.window)}`, s.exact ? null : [' ', h('span', { class: 'est', text: 'est' })]),
          h('span', { class: `ctx-pct ${cls}`.trim(), text: fmtPct(s.pct) }))),
      h('div', { class: 'track' },
        h('div', { class: `fill ${cls}`.trim(), style: { width: `${Math.max(1, Math.min(100, s.pct * 100))}%` } }),
        h('i', { class: 'mark', style: { left: '70%' } }),
        h('i', { class: 'mark', style: { left: '90%' } }))));
  }
  el.append(box);
  lg.className = 'legend ctx-legend';
  lg.append(
    h('span', null, h('i', { class: 'legend-tick' }), '70% compact'),
    h('span', null, h('i', { class: 'legend-tick' }), '90% critical'));
}

function topBarPath(x, y, w, hVal, r) {
  const rad = Math.min(r, w / 2, hVal);
  return `M${x},${y + hVal} V${y + rad} Q${x},${y} ${x + rad},${y} H${x + w - rad} Q${x + w},${y} ${x + w},${y + rad} V${y + hVal} Z`;
}

function renderTimeline(sum) {
  const el = clear($('#timeline')), tl = sum.timeline, W = 900, H = 220, P = { l: 42, r: 8, t: 10, b: 26 }, iw = W - P.l - P.r, ih = H - P.t - P.b;
  const tokens = state.metric === 'tokens';
  const val = (b) => (tokens ? [b.tokens, 0] : [b.ok, b.failed]);
  const totals = tl.map((b) => val(b)[0] + val(b)[1]);
  const max0 = Math.max(1, ...totals);
  const max = tokens ? max0 : Math.ceil(max0);
  const peakIdx = totals.indexOf(Math.max(...totals));

  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': tokens ? 'Tokens over time' : 'Runs over time' });
  const defs = sv('defs');
  const pat = sv('pattern', { id: 'fail-hatch', width: '6', height: '6', patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
  pat.append(sv('rect', { width: '6', height: '6', fill: 'var(--bad)', 'fill-opacity': '0.18' }));
  pat.append(sv('line', { x1: '0', y1: '0', x2: '0', y2: '6', stroke: 'var(--bad)', 'stroke-width': '1.5' }));
  defs.append(pat);
  svg.append(defs);

  const tip = h('div', { class: 'chart-tip', hidden: true });
  [0, 1].forEach((i) => {
    const y = P.t + ih - ih * i;
    svg.append(sv('line', { class: 'grid', x1: P.l, x2: W - P.r, y1: y, y2: y }));
    const t = sv('text', { class: 'ax', x: P.l - 8, y: y + 4, 'text-anchor': 'end' });
    t.textContent = i === 0 ? '0' : (tokens ? fmtN(max) : String(max));
    svg.append(t);
  });

  const bw = iw / Math.max(1, tl.length);
  tl.forEach((b, i) => {
    const [a, f] = val(b), x = P.l + i * bw + 2, w = Math.max(2, bw - 4), ha = (a / max) * ih, hf = (f / max) * ih;
    const isPeak = i === peakIdx && (a + f) > 0;
    const tipText = `${fmtDateTime(b.t)} · ${tokens ? fmtN(b.tokens) + ' tokens' : `${b.ok} runs · ${b.failed} failed`}`;
    const g = sv('g', { class: 'bar-hit' });
    g.append(sv('rect', { x, y: P.t, width: w, height: ih, fill: 'transparent' }));
    if (a + f > 0) {
      const totalH = ha + hf;
      const topY = P.t + ih - totalH;
      g.append(sv('path', { d: topBarPath(x, topY, w, totalH, 2), fill: isPeak ? 'var(--accent)' : 'var(--ink-bar)' }));
    }
    if (f > 0) {
      const fy = P.t + ih - hf;
      g.append(sv('rect', { x, y: fy, width: w, height: hf, fill: 'url(#fail-hatch)', stroke: 'var(--bad)', 'stroke-width': '1' }));
    }
    const showTip = () => {
      const rect = el.getBoundingClientRect();
      const px = ((x + w / 2) / W) * rect.width;
      const py = (Math.max(P.t, P.t + ih - ha - hf) / H) * rect.height - 6;
      tip.textContent = tipText;
      tip.style.setProperty('left', `${Math.max(56, Math.min(rect.width - 56, px))}px`);
      tip.style.setProperty('top', `${Math.max(24, py)}px`);
      tip.hidden = false;
    };
    g.addEventListener('mouseenter', showTip);
    g.addEventListener('mouseleave', () => { tip.hidden = true; });
    svg.append(g);
  });

  const sinceMs = sum.now - sum.since;
  [0, 0.25, 0.5, 0.75, 1].forEach((p) => {
    const t = sv('text', { class: 'ax', x: P.l + p * (iw - 1), y: H - 6, 'text-anchor': p === 0 ? 'start' : p === 1 ? 'end' : 'middle' });
    t.textContent = fmtChartAxis(sum.since + p * sinceMs, sinceMs);
    svg.append(t);
  });
  el.append(svg, tip);
  const lg = clear($('#timeline-legend'));
  lg.append(...(tokens
    ? [h('span', null, h('i', { class: 'legend-ink' }), 'Tokens'), h('span', null, h('i', { class: 'legend-accent' }), 'Peak')]
    : [h('span', null, h('i', { class: 'legend-ink' }), 'Runs'), h('span', null, h('i', { class: 'legend-accent' }), 'Peak'), h('span', null, h('i', { class: 'legend-fail' }), 'Failures')]));
}

function renderRuns(runs) {
  const counts = {
    '': runs.length,
    active: runs.filter((r) => r.status === 'active' || r.status === 'idle').length,
    ok: runs.filter((r) => r.status === 'finished').length,
    failed: runs.filter((r) => isFailed(r)).length,
    rescued: runs.filter((r) => !!r.fallback).length,
  };
  const labels = { '': 'All', active: 'Active', ok: 'Ok', failed: 'Failed', rescued: 'Rescued' };
  document.querySelectorAll('#status-filter [data-status]').forEach((b) => {
    const k = b.dataset.status;
    b.textContent = `${labels[k]} ${counts[k]}`;
  });

  const f = state.status;
  const filtered = runs.filter((r) => (
    f === 'active' ? (r.status === 'active' || r.status === 'idle') :
    f === 'ok' ? r.status === 'finished' :
    f === 'failed' ? isFailed(r) :
    f === 'rescued' ? !!r.fallback : true
  ));
  const rows = filtered.slice(0, 150);
  const tb = clear($('#runs tbody'));
  const empty = $('#empty'); empty.hidden = rows.length > 0;
  const foot = $('#runs-foot');
  if (rows.length > 0) {
    foot.hidden = false;
    foot.textContent = `Showing ${rows.length} of ${filtered.length} run${filtered.length === 1 ? '' : 's'}`;
  } else {
    foot.hidden = true;
    clear(empty).append(runs.length ? 'No runs match this filter' : h('div', null, 'No runs recorded in this window yet. ', h('code', { text: 'ab ask claude "hello"' })));
  }
  for (const r of rows) {
    const tk = runTokens(r);
    const errText = isFailed(r) ? (r.error || shortErr(r)) : '';
    const statusCell = h('td', errText ? { title: errText } : null, badge(r.status));
    const tr = h('tr', { tabindex: '0', onclick: () => openRun(r.id), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRun(r.id); } } },
      h('td', { class: 'muted', text: fmtDateTime(r.startedAt) }),
      h('td', null, r.agent, r.fallback ? h('span', { class: 'chip rescue', title: `Routed: primary hit a limit or failed; answered by ${r.fallback.used}`, text: '→ ' + r.fallback.used }) : null),
      h('td', { class: 'muted', title: r.model || '', text: r.model || '–' }),
      h('td', { class: 'muted', text: r.origin }),
      statusCell,
      h('td', { class: 'num', text: fmtMs(r.elapsedMs) }),
      h('td', { class: 'num', text: tk == null ? '–' : fmtN(tk) }),
      h('td', { class: 'num', text: String(r.toolCalls) + (r.toolCallsPartial ? '+' : '') }));
    tb.append(tr);
  }
  if (rows.length > 0) {
    const wrap = $('.runs-scroll');
    const baseFoot = `Showing ${rows.length} of ${filtered.length} run${filtered.length === 1 ? '' : 's'}`;
    foot.textContent = wrap && wrap.scrollHeight > wrap.clientHeight ? `${baseFoot} · scroll for more` : baseFoot;
  }
}

async function openRun(id) {
  state.openRun = id; $('#drawer').hidden = false; $('#scrim').hidden = false;
  const body = clear($('#d-body')); body.append(h('div', { class: 'muted', text: 'Loading…' }));
  try {
    const r = await (await api('/api/run/' + encodeURIComponent(id))).json();
    if (r.error && !r.id) throw new Error(r.error);
    $('#d-title').textContent = `${r.agent}${r.model ? ' · ' + r.model : ''}`;
    clear(body);
    const dur = (r.endedAt || Date.now()) - r.startedAt;
    body.append(h('dl', { class: 'kv' },
      h('dt', { text: 'State' }), h('dd', null, badge(r.state === 'done' ? 'finished' : r.state === 'running' ? 'active' : r.state)),
      h('dt', { text: 'Started' }), h('dd', { text: fmtDateTime(r.startedAt) }), h('dt', { text: 'Duration' }), h('dd', { text: fmtMs(dur) }),
      h('dt', { text: 'Source' }), h('dd', { text: r.origin || 'bridge' }), h('dt', { text: 'Directory' }), h('dd', { class: 'mono', text: r.cwd || '–' }),
      h('dt', { text: 'Session' }), h('dd', { class: 'mono', text: r.sessionId || '–' }),
      h('dt', { text: 'Tokens' }), h('dd', { text: r.usage ? `${fmtN(r.usage.input)} in · ${fmtN(r.usage.output)} out` : '–' }),
      h('dt', { text: 'Cost' }), h('dd', { text: fmtCost(r.cost) }),
      r.fallback ? [h('dt', { text: 'Fallback' }), h('dd', { text: `answered by ${r.fallback.used} after ${r.fallback.attempts.map((a) => `${a.agent} ${a.code}`).join(', ')}` })] : null));
    if (r.error) body.append(h('div', { class: 'sec-t', text: 'Error' }), h('pre', { class: 'blk', text: r.error }));
    if (r.promptHead) body.append(h('div', { class: 'sec-t', text: 'Prompt (first 400 chars)' }), h('pre', { class: 'blk', text: r.promptHead }));
    if (r.textTail) body.append(h('div', { class: 'sec-t', text: 'Output (last chars)' }), h('pre', { class: 'blk', text: r.textTail }));
    const tools = Object.entries(r.tools?.byName || {});
    if (tools.length) body.append(h('div', { class: 'sec-t', text: `Tool calls (${r.tools.total})` }), h('div', null, tools.map(([n, c]) => h('span', { class: 'chip chip-gap', text: `${n} × ${c}` }))));
    if (r.subagents?.length) {
      body.append(
        h('div', { class: 'sec-t', text: `Subagents (${r.subagents.length})` }),
        h('div', { class: 'hairline-list' }, r.subagents.map((s) => h('div', { class: 'bd-row' },
          h('span', { class: 'hl-name', text: `${s.name} [${s.state}]` }),
          h('span', { class: 'bd-val muted', text: s.task ? (s.task.slice(0, 50) + (s.task.length > 50 ? '…' : '')) : s.id })))));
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
    state.data = await r.json(); state.fails = 0;
    const l = $('#live'); l.className = 'live on';
    l.lastChild.textContent = fmtClock(new Date());
    render();
  } catch (e) { state.fails++; const l = $('#live'); l.className = 'live err'; l.lastChild.textContent = state.fails > 1 ? 'Disconnected' : 'Retrying…'; }
  schedule();
}
function schedule() { clearTimeout(state.timer); state.timer = setTimeout(tick, state.data && state.data.global.activeRuns ? 1500 : 3000); }

$('#since').value = String(state.since); if ($('#since').value !== String(state.since)) $('#since').value = '86400000';
$('#since').addEventListener('change', (e) => { state.since = +e.target.value; save(); tick(); });
$('#agent').addEventListener('change', (e) => { state.agent = e.target.value; render(); });
$('#pause').addEventListener('click', (e) => {
  state.paused = !state.paused;
  const btn = e.currentTarget;
  btn.setAttribute('aria-pressed', String(state.paused));
  const label = state.paused ? 'Resume polling' : 'Pause polling';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
  const ico = btn.querySelector('svg');
  if (ico) {
    clear(ico);
    if (state.paused) ico.append(sv('path', { d: 'M5 3.5l7.5 4.5-7.5 4.5V3.5z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linejoin': 'round' }));
    else ico.append(sv('path', { d: 'M5.5 3.5v9M10.5 3.5v9', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' }));
  }
  const l = $('#live'); l.className = state.paused ? 'live' : 'live on';
  if (state.paused) l.lastChild.textContent = 'Paused'; else tick();
});
$('#theme').addEventListener('click', () => { const r = document.documentElement, cur = r.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); r.dataset.theme = cur === 'dark' ? 'light' : 'dark'; save(); });
document.querySelectorAll('[data-metric]').forEach((b) => b.addEventListener('click', () => { state.metric = b.dataset.metric; document.querySelectorAll('[data-metric]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); if (state.data) renderTimeline(state.data.summary); }));
document.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => { state.status = b.dataset.status; document.querySelectorAll('[data-status]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); render(); }));
$('#d-close').addEventListener('click', closeRun); $('#scrim').addEventListener('click', closeRun);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRun(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    tick();
    if (Date.now() - state.quotaAt >= 60000) loadQuota();
  }
});
setInterval(() => { document.querySelectorAll('.run-card .t[data-start]').forEach((e) => { e.textContent = fmtMs(Date.now() - +e.dataset.start); }); }, 1000);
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
    if (!checkpoints || checkpoints.length === 0) {
      if (emptyEl) emptyEl.hidden = false;
      if (wrapEl) wrapEl.hidden = true;
      tbody.append(h('tr', null, h('td', { colspan: '5', class: 'muted table-empty', text: 'No checkpoints recorded yet' })));
      return;
    }
    if (emptyEl) emptyEl.hidden = true;
    if (wrapEl) wrapEl.hidden = false;
    for (const cp of checkpoints) {
      const btn = h('button', { class: 'btn ghost view-diff-btn btn-compact', type: 'button', text: 'Diff' });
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
$('#refresh-checkpoints-inline')?.addEventListener('click', loadCheckpoints);

renderQuota();
loadQuota();
loadCheckpoints();
tick();
