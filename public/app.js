import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';

const ASK = [
  'Give me a quick health check of the fab right now',
  'Where is the bottleneck? Show WIP by step',
  'Which lots are on hold, and why?',
  'Probe yield dipped last week. What caused it?',
];
const BUILD = [
  'Build a dashboard of equipment downtime for the last 7 days',
  'Create a deck for this morning\'s production meeting',
  'Export open holds and all WIP lots to Excel',
];
const KIND = {
  dashboard: { label: 'Dashboard', tag: 'HTML' },
  presentation: { label: 'Deck', tag: 'PPTX' },
  excel: { label: 'Spreadsheet', tag: 'XLSX' },
};
const STORE_KEY = 'fabinsight-poc.conversation';
const MODE_KEY = 'fabinsight-poc.mode';
const TIER_LEVEL = { lookup: 1, standard: 2, deep: 3, default: 3 };
/** "claude-sonnet-5-5" -> "Sonnet 5.5" */
const modelName = (id) => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
};
const FOLLOW_EVERY_MS = 2000;
const SVGNS = 'http://www.w3.org/2000/svg';

const $ = (sel) => document.querySelector(sel);
const scroller = $('#scroller');
const messages = $('#messages');
const input = $('#input');
const send = $('#send');
const modeSelect = $('#mode');
modeSelect.value = localStorage.getItem(MODE_KEY) || 'auto';
modeSelect.addEventListener('change', () => localStorage.setItem(MODE_KEY, modeSelect.value));

// The open conversation. Its id lives in the URL (?c=…) and in localStorage, and the
// chat itself is saved on the server, so a reload, a click away to a dashboard, or a
// server restart brings the same chat back.
let conversationId = null;
let busy = false;
let followTimer = null;

const md = (text) => DOMPurify.sanitize(marked.parse(text, { gfm: true }));
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const money = (n) => (n == null ? '?' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
/** Follows the newest content; a deliberate jump (sending a question) glides, streaming stays instant. */
const toBottom = (force, glide) => {
  if (!force && !nearBottom()) return;
  scroller.scrollTo({ top: scroller.scrollHeight, behavior: glide && !reducedMotion.matches ? 'smooth' : 'auto' });
};
const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const num = (n) => Number(n).toLocaleString('en-US');

// ── wafer map ──────────────────────────────────────────────────────────────
// A wafer with its notch, gridded into dies the way a prober sees it. Dies are
// numbered in the prober's serpentine stepping order (row by row, alternating
// direction), which drives both the welcome animation and the "working" avatar.

function seeded(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

function wafer({ cells, className, final }) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '-50 -50 100 100');
  svg.setAttribute('role', 'presentation');
  if (className) svg.setAttribute('class', className);
  const id = `notch-${Math.random().toString(36).slice(2, 8)}`;
  svg.innerHTML = `<defs><mask id="${id}"><circle r="49" fill="#fff"/><path d="M-3.2 49.5 L0 45 L3.2 49.5 Z" fill="#000"/></mask></defs>`;
  const g = document.createElementNS(SVGNS, 'g');
  g.setAttribute('mask', `url(#${id})`);
  const disc = document.createElementNS(SVGNS, 'circle');
  disc.setAttribute('r', '49');
  disc.setAttribute('class', 'wafer-disc');
  g.append(disc);

  const pitch = 92 / cells;
  const size = pitch * 0.84;
  const edge = 45.5; // usable radius (edge exclusion)
  const rand = seeded(cells * 7919);
  let order = 0;
  for (let row = 0; row < cells; row++) {
    const cols = [...Array(cells).keys()];
    if (row % 2) cols.reverse(); // serpentine
    for (const col of cols) {
      const x = -46 + col * pitch;
      const y = -46 + row * pitch;
      const corners = [[x, y], [x + pitch, y], [x, y + pitch], [x + pitch, y + pitch]];
      if (!corners.every(([cx, cy]) => Math.hypot(cx, cy) <= edge)) continue;
      const r = document.createElementNS(SVGNS, 'rect');
      r.setAttribute('x', (x + (pitch - size) / 2).toFixed(2));
      r.setAttribute('y', (y + (pitch - size) / 2).toFixed(2));
      r.setAttribute('width', size.toFixed(2));
      r.setAttribute('height', size.toFixed(2));
      r.setAttribute('rx', (size * 0.12).toFixed(2));
      r.setAttribute('class', 'die-cell');
      r.style.setProperty('--i', String(order));
      if (final) {
        const d = Math.hypot(x + pitch / 2, y + pitch / 2) / edge; // 0 centre … 1 edge
        r.style.setProperty('--d', `${order * 4}ms`);
        r.style.setProperty('--c', final(d, rand()));
      }
      g.append(r);
      order++;
    }
  }
  svg.append(g);
  return svg;
}

// Yield-map colouring for the welcome wafer: good die in two silicon tones,
// with failing die (amber) clustering toward the edge, as real bin maps do.
const yieldMap = (d, r) => {
  const failP = 0.025 + Math.max(0, d - 0.72) * 1.3;
  if (r < failP) return 'var(--amber)';
  return r < 0.5 + d * 0.3 ? 'var(--die-2)' : 'var(--die)';
};

// ── conversation identity ──────────────────────────────────────────────────
function rememberConversation(id) {
  conversationId = id;
  localStorage.setItem(STORE_KEY, id);
  const url = new URL(location.href);
  if (url.searchParams.get('c') !== id) {
    url.searchParams.set('c', id);
    history.replaceState(null, '', url);
  }
  markActiveChat();
}

function forgetConversation() {
  conversationId = null;
  localStorage.removeItem(STORE_KEY);
  history.replaceState(null, '', location.pathname);
  markActiveChat();
}

function setBusy(on) {
  busy = on;
  send.textContent = on ? 'Stop' : 'Send';
  send.classList.toggle('stop', on);
}

// ── sidebar ────────────────────────────────────────────────────────────────
async function loadStatus() {
  const box = $('#mcp-status');
  try {
    const s = await (await fetch('/api/status')).json();
    const ok = s.mcp.status === 'connected';
    box.className = `conn ${ok ? 'ok' : 'err'}`;
    box.innerHTML = '';
    const txt = el('span');
    txt.append(el('strong', '', ok ? s.mcp.serverName : 'MCP server unreachable'));
    txt.append(el('span', 'sub', ok ? `Read-only, ${s.mcp.tools.length} tools` : (s.mcp.error || s.mcp.url)));
    box.append(el('span', 'lamp'), txt);
    const ul = $('#tool-list ul');
    ul.innerHTML = '';
    for (const t of s.mcp.tools) {
      const li = el('li');
      li.title = t.description;
      li.append(el('code', '', t.name));
      ul.append(li);
    }
    const info = $('#model-info');
    info.innerHTML = '';
    const tiers = s.tiers ?? [];
    for (const t of tiers) {
      const opt = modeSelect.querySelector(`option[value="${t.tier}"]`);
      if (opt) opt.textContent = `${t.label} (${t.name})`;
    }
    info.append(
      el('span', '', s.autoSelect ? 'Chosen per question' : `${modelName(s.model)}, ${s.effort} effort`),
      el('span', 'sub', s.autoSelect ? tiers.map((t) => `${t.label}: ${t.name}`).join(', ') : ''),
      el('span', 'sub', s.via.replace('http://', '')),
    );
  } catch {
    box.className = 'conn err';
    box.innerHTML = '';
    box.append(el('span', 'lamp'), el('span', '', 'The app server is not answering'));
  }
}

async function loadChats() {
  const list = $('#chat-list');
  try {
    const items = await (await fetch('/api/conversations')).json();
    list.innerHTML = '';
    if (!items.length) list.append(el('li', 'empty', 'Your questions are saved here'));
    for (const c of items.slice(0, 8)) {
      const li = el('li');
      li.dataset.id = c.id;
      const link = el('a', '', c.title || 'Untitled chat');
      link.href = `/?c=${encodeURIComponent(c.id)}`;
      link.addEventListener('click', (e) => {
        e.preventDefault();
        if (!busy) openConversation(c.id);
      });
      li.append(link, el('div', 'meta', `${c.turns} question${c.turns === 1 ? '' : 's'}, ${when(c.updatedAt)}`));
      list.append(li);
    }
    markActiveChat();
  } catch { /* leave as is */ }
}

function markActiveChat() {
  for (const li of document.querySelectorAll('#chat-list li')) li.classList.toggle('active', li.dataset.id === conversationId);
}

async function loadArtifacts() {
  const list = $('#artifact-list');
  try {
    const items = await (await fetch('/api/artifacts')).json();
    list.innerHTML = '';
    if (!items.length) list.append(el('li', 'empty', 'Dashboards, decks and exports you ask for appear here'));
    for (const a of items.slice(0, 10)) {
      const li = el('li');
      const link = el('a', '', a.title);
      link.href = a.url;
      link.target = '_blank';
      link.rel = 'noopener';
      li.append(link, el('div', 'meta', `${KIND[a.kind].label}, data as of ${a.asOf?.slice(5, 16) ?? '?'} UTC`));
      list.append(li);
    }
  } catch { /* leave as is */ }
}

// ── welcome ────────────────────────────────────────────────────────────────
function promptGroup(title, note, prompts, cls) {
  const g = el('div', 'prompt-group');
  const box = el('div', 'chips');
  for (const p of prompts) {
    const b = el('button', `chip ${cls}`, p);
    b.type = 'button';
    b.addEventListener('click', () => { input.value = p; autosize(); input.focus(); });
    box.append(b);
  }
  g.append(el('h2', '', title), el('p', '', note), box);
  return g;
}

function showWelcome() {
  messages.innerHTML = '';
  const w = el('section', 'welcome');
  w.id = 'welcome';
  const hero = el('div', 'hero');
  const copy = el('div', 'hero-copy');
  copy.append(
    el('h1', '', 'Ask the fab.'),
    el('p', 'lede', 'Plain questions about WIP, holds, tools, yield and defects, answered from FAB-7’s MES. Ask for a dashboard, a deck or an Excel export and it is built from the same live data.'),
  );
  const art = el('div', 'hero-wafer');
  art.append(wafer({ cells: 24, final: yieldMap }));
  hero.append(copy, art);
  const groups = el('div', 'prompt-groups');
  groups.append(
    promptGroup('Ask', 'Answers read straight from the MES.', ASK, 'ask'),
    promptGroup('Build', 'Files you can refresh, download and share.', BUILD, 'build'),
  );
  w.append(hero, groups);
  messages.append(w);
}

// ── messages ───────────────────────────────────────────────────────────────
function addUser(text, live) {
  $('#welcome')?.remove();
  const row = el('div', `msg user${live ? ' arrive' : ''}`);
  row.append(el('div', 'bubble', text));
  messages.append(row);
  return row;
}

function assistantView(live) {
  const row = el('div', `msg assistant${live ? ' arrive' : ''}`);
  const body = el('div', 'body');
  const avatar = el('div', 'avatar working');
  avatar.append(wafer({ cells: 6 }));
  row.append(avatar, body);
  messages.append(row);
  const status = el('div', 'status-line', 'Reading the question…');
  body.append(status);
  const steps = new Map();
  let textEl = null;
  let raw = '';
  let pending = false;
  let stepsEl = null;

  const place = (node) => { body.insertBefore(node, status); };
  const flush = () => {
    pending = false;
    if (textEl) textEl.innerHTML = md(raw);
    toBottom();
  };

  return {
    row,
    model(ev) {
      const line = el('div', 'model-line');
      const meter = el('span', `tier-meter ${ev.tier}`);
      meter.setAttribute('aria-hidden', 'true');
      for (let i = 1; i <= 3; i++) meter.append(el('i', i <= (TIER_LEVEL[ev.tier] ?? 3) ? 'on' : ''));
      const text = el('span');
      text.append(el('strong', '', modelName(ev.model)), `, ${ev.effort} effort. Budget `, el('strong', '', money(ev.budget)));
      text.append(ev.budgetSet ? ', set by you. ' : ev.scenarioLabel ? ` for ${ev.scenarioLabel}. ` : '. ');
      if (ev.tier === 'default') text.append(`Default model: ${ev.reason}.`);
      else if (ev.auto) text.append(`Auto picked ${ev.label}: ${ev.reason}.`);
      else text.append(`${ev.label}, ${ev.reason}.`);
      line.append(meter, text);
      if (ev.dims) {
        const d = ev.dims;
        line.title = `Complexity ${ev.score} of 5 (reasoning ${d.reasoning}, subtasks ${d.subtasks}, output ${d.output}, context ${d.context}, input ${d.input}). `
          + `Chat size ${Number(ev.contextTokens).toLocaleString('en-US')} tokens. `
          + (ev.sizedFor ? `The budget is sized for ${ev.sizedFor.label} (${modelName(ev.sizedFor.model)}); on ${modelName(ev.model)} this answer should cost about ${money(ev.expected)}.` : '');
      }
      place(line);
    },
    modelOverBudget(ev, question) {
      const card = el('div', 'error-card budget');
      const chosen = `${ev.label} (${modelName(ev.model)})`;
      const fits = `${ev.suggest.label} (${modelName(ev.suggest.model)})`;
      card.append(el('div', 'error-title', `${chosen} costs more than this question needs`));
      card.append(el('p', '', `This question was sized as ${ev.scenarioLabel} (complexity ${Number(ev.score).toFixed(1)} of 5), so its budget is ${money(ev.budget)}. `
        + `On ${chosen} it would cost about ${money(ev.expected)}, more than that budget, so it was not sent. `
        + `${fits} answers it for about ${money(ev.suggest.expected)}. Choose a smaller model, or let Auto pick.`));
      if (question !== undefined) {
        const actions = el('div', 'error-actions');
        const fit = el('button', 'primary', `Ask with ${fits}`);
        fit.type = 'button';
        fit.addEventListener('click', () => ask(question, { mode: ev.suggest.tier }));
        const auto = el('button', '', 'Switch to Auto');
        auto.type = 'button';
        auto.addEventListener('click', () => {
          modeSelect.value = 'auto';
          localStorage.setItem(MODE_KEY, 'auto');
          ask(question, { mode: 'auto' });
        });
        actions.append(fit, auto);
        card.append(actions);
      }
      place(card);
      toBottom();
    },
    budgetExceeded(ev, question) {
      const card = el('div', 'error-card budget');
      card.append(el('div', 'error-title', 'This question needs more than its budget'));
      const steps = ev.steps === 0 ? 'before any model call' : `after ${ev.steps} step${ev.steps === 1 ? '' : 's'}`;
      card.append(el('p', '', `Its budget was ${money(ev.budget)} on ${modelName(ev.model)} (${ev.label}). It stopped ${steps}, having spent ${money(ev.spent)}, because the next step would cost about ${money(ev.next)}. No answer was produced, so nothing here is cut short.`));
      if (question !== undefined) {
        const actions = el('div', 'error-actions');
        const more = el('button', 'primary', `Retry with ${money(ev.retryBudget)}`);
        more.type = 'button';
        more.addEventListener('click', () => ask(question, { mode: ev.tier === 'default' ? 'auto' : ev.tier, budget: ev.retryBudget }));
        actions.append(more);
        if (ev.suggestDeep) {
          const deep = el('button', '', 'Retry on Deep');
          deep.type = 'button';
          deep.addEventListener('click', () => ask(question, { mode: 'deep' }));
          actions.append(deep);
        }
        card.append(actions);
      }
      place(card);
      toBottom();
    },
    text(delta, now) {
      if (!textEl) {
        textEl = el('div', 'md');
        raw = '';
        place(textEl);
        stepsEl = null;
      }
      raw += delta;
      status.textContent = 'Writing the answer…';
      if (now) flush();
      else if (!pending) { pending = true; requestAnimationFrame(flush); }
    },
    status(text) { status.textContent = text; },
    toolStart(ev, replay) {
      if (textEl) flush();
      textEl = null;
      if (!stepsEl) { stepsEl = el('div', 'steps'); place(stepsEl); }
      const d = el('details', `step running${replay ? '' : ' arrive'}`);
      const s = el('summary');
      const args = ev.kind === 'mcp' ? JSON.stringify(ev.input ?? {}) : 'building the file from bound MCP queries';
      s.append(el('span', 'step-die'), el('span', 'step-name', ev.name), el('span', 'step-args', args === '{}' ? '' : args), el('span', 'step-meta', 'running'));
      d.append(s, el('pre', '', JSON.stringify(ev.input ?? {}, null, 2)));
      stepsEl.append(d);
      steps.set(ev.id, d);
      toBottom();
    },
    toolEnd(ev) {
      const d = steps.get(ev.id);
      if (!d) return;
      d.className = `step ${ev.ok ? 'ok' : 'fail'}`;
      d.querySelector('.step-meta').textContent = `${ev.summary}, ${num(ev.ms)} ms`;
      if (!ev.ok) d.querySelector('pre').textContent += `\n\n${ev.summary}`;
    },
    artifact(a, replay) {
      textEl = null;
      stepsEl = null;
      const kind = KIND[a.kind];
      const card = el('div', 'artifact');
      const head = el('div', 'artifact-head');
      const info = el('div', 'artifact-info');
      info.append(
        el('div', 'artifact-title', a.title),
        el('div', 'artifact-meta', `${kind.label} built from ${a.calls.length} MCP quer${a.calls.length === 1 ? 'y' : 'ies'}, data as of ${a.asOf ?? '?'} UTC. Refresh it any time.`),
      );
      const actions = el('div', 'artifact-actions');
      const open = el('a', 'primary', a.kind === 'dashboard' ? 'Open in new tab' : 'Download');
      open.href = a.url;
      if (a.kind === 'dashboard') { open.target = '_blank'; open.rel = 'noopener'; }
      actions.append(open);
      if (a.kind === 'dashboard') {
        const dl = el('a', '', 'Download');
        dl.href = `${a.url}?download=1`;
        actions.append(dl);
      }
      head.append(el('div', `artifact-kind ${a.kind}`, kind.tag), info, actions);
      card.append(head);
      if (a.kind === 'dashboard') {
        const frame = el('iframe');
        frame.src = a.url;
        frame.title = a.title;
        frame.loading = 'lazy';
        card.append(frame);
      }
      place(card);
      if (!replay) loadArtifacts();
      toBottom();
    },
    error(message) { place(el('div', 'error-card', message)); toBottom(); },
    done(ev) {
      if (textEl) flush();
      status.remove();
      avatar.classList.remove('working');
      if (ev && ev.steps) {
        const u = ev.usage;
        const input = u.input + u.cacheRead + u.cacheWrite;
        let cost = '';
        if (ev.spent != null && ev.budget != null) {
          cost = `. Cost ${money(ev.spent)} of its ${money(ev.budget)} budget`;
          if (ev.spent > ev.budget) cost += ` (the final step went ${money(ev.spent - ev.budget)} over)`;
        }
        body.append(el('div', 'turn-meta', `${ev.steps} model call${ev.steps === 1 ? '' : 's'}, ${num(input)} input tokens (${num(u.cacheRead)} from cache), ${num(u.output)} output${cost}`));
      }
    },
  };
}

/** Feeds one agent event to a reply view, live or when redrawing a saved chat. */
function dispatch(view, ev, replay, question) {
  if (ev.type === 'model') view.model(ev);
  else if (ev.type === 'budget_exceeded') view.budgetExceeded(ev, question);
  else if (ev.type === 'model_over_budget') view.modelOverBudget(ev, question);
  else if (ev.type === 'text') view.text(ev.delta, replay);
  else if (ev.type === 'status') view.status(ev.text);
  else if (ev.type === 'tool_start') view.toolStart(ev, replay);
  else if (ev.type === 'tool_end') view.toolEnd(ev);
  else if (ev.type === 'artifact') view.artifact(ev.artifact, replay);
  else if (ev.type === 'error') view.error(ev.message);
}

/** Draws one saved turn; an unfinished one keeps its status line. Returns its two rows. */
function renderTurn(turn, stillRunning) {
  const userRow = addUser(turn.user);
  const view = assistantView();
  for (const ev of turn.events) dispatch(view, ev, true, turn.user);
  const done = turn.events.find((e) => e.type === 'done');
  if (done || !stillRunning) view.done(done ?? null);
  else view.status('Still answering…');
  return [userRow, view.row];
}

async function fetchConversation(id) {
  const res = await fetch(`/api/conversations/${encodeURIComponent(id)}`);
  return res.ok ? res.json() : null;
}

/** Opens a saved conversation: redraws it, and follows it if an answer is still being written. */
async function openConversation(id) {
  stopFollowing();
  const conv = await fetchConversation(id).catch(() => null);
  if (!conv) {
    forgetConversation();
    showWelcome();
    return;
  }
  rememberConversation(conv.id);
  messages.innerHTML = '';
  if (!conv.turns.length) showWelcome();
  let lastRows = [];
  conv.turns.forEach((t, i) => { lastRows = renderTurn(t, conv.busy && i === conv.turns.length - 1); });
  toBottom(true);
  if (conv.busy) follow(conv.id, conv.turns.length, conv.turns.at(-1)?.events.length ?? 0, lastRows);
  else setBusy(false);
}

/** Polls a conversation whose answer is running elsewhere (a reload mid-answer) and redraws its last turn. */
function follow(id, turnCount, eventCount, lastRows) {
  setBusy(true);
  followTimer = setTimeout(async () => {
    const conv = await fetchConversation(id).catch(() => null);
    if (!conv || conv.id !== conversationId) return;
    const last = conv.turns.at(-1);
    if (conv.turns.length !== turnCount || (last?.events.length ?? 0) !== eventCount || !conv.busy) {
      for (const r of lastRows) r.remove();
      lastRows = last ? renderTurn(last, conv.busy) : [];
      toBottom();
    }
    if (conv.busy) follow(id, conv.turns.length, last?.events.length ?? 0, lastRows);
    else {
      setBusy(false);
      loadChats();
      loadArtifacts();
    }
  }, FOLLOW_EVERY_MS);
}

function stopFollowing() {
  clearTimeout(followTimer);
  followTimer = null;
}

/** Sends a question. `opts` (from an over-budget card's Retry) can fix the tier and the budget for this one answer. */
async function ask(text, opts = {}) {
  if (busy || !text.trim()) return;
  if (!conversationId) rememberConversation(crypto.randomUUID());
  const id = conversationId;
  setBusy(true);
  addUser(text, true);
  const view = assistantView(true);
  toBottom(true, true);
  let finished = null;
  let streaming = false;
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: id, message: text, mode: opts.mode ?? modeSelect.value, budget: opts.budget }) });
    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    streaming = true;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          const ev = JSON.parse(line.slice(6));
          if (ev.type === 'done') finished = ev;
          else dispatch(view, ev, false, text);
        }
      }
    }
  } catch (err) {
    if (streaming && id === conversationId) {
      // The connection dropped mid-answer; the server keeps going, so pick the chat up from it.
      setBusy(false);
      openConversation(id);
      return;
    }
    view.error(err.message);
  }
  view.done(finished);
  setBusy(false);
  loadChats();
  input.focus();
}

// ── composer ───────────────────────────────────────────────────────────────
function autosize() {
  input.style.height = 'auto';
  const full = input.scrollHeight + 2; // + borders, so one line never shows a scrollbar
  input.style.height = `${Math.min(200, full)}px`;
  input.style.overflowY = full > 200 ? 'auto' : 'hidden';
}
input.addEventListener('input', autosize);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#composer').requestSubmit();
  }
});
$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if (busy) {
    if (conversationId) fetch(`/api/chat/${conversationId}/stop`, { method: 'POST' });
    return;
  }
  const text = input.value;
  input.value = '';
  autosize();
  ask(text);
});
$('#new-chat').addEventListener('click', () => {
  if (busy && !followTimer) return;
  stopFollowing();
  setBusy(false);
  forgetConversation();
  showWelcome();
  input.focus();
});

// ── start ──────────────────────────────────────────────────────────────────
// The full placeholder wraps in a phone-width box; there it says less.
const narrow = window.matchMedia('(max-width: 860px)');
const setPlaceholder = () => {
  input.placeholder = narrow.matches ? 'Ask about the fab' : 'Ask about WIP, holds, tools or yield, or ask for a dashboard, deck or export';
};
narrow.addEventListener('change', setPlaceholder);
setPlaceholder();
autosize();
$('#brand-mark').append(wafer({ cells: 7 }));
loadStatus();
loadArtifacts();
loadChats();
const startId = new URLSearchParams(location.search).get('c') || localStorage.getItem(STORE_KEY);
if (startId) openConversation(startId);
else showWelcome();
input.focus();
