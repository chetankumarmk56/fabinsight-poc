import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import { wafer, yieldMap } from '/wafer.js';

// When a sign-in ends, any request comes back 401 with this header: go to the
// sign-in page, which brings the person back here afterwards.
const nativeFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const res = await nativeFetch(...args);
  if (res.status === 401 && res.headers.get('x-fabinsight-login')) {
    location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  }
  return res;
};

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
const TIER_LEVEL = { lookup: 1, standard: 2, deep: 3, fable: 3, default: 3 };
/** "claude-sonnet-5-5" -> "Sonnet 5.5" */
const modelName = (id) => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : id;
};
/** What each tier is good for, in the "Which model?" card. */
const TIER_NOTE = { lookup: 'Quickest and cheapest', standard: 'For comparing and explaining', deep: 'For finding causes and hard problems' };
const FOLLOW_EVERY_MS = 2000;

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
    for (const b of document.querySelectorAll('.sign-out')) b.hidden = !s.auth; // sidebar and phone bar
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
      if (opt) Object.assign(opt.dataset, { full: t.tier === 'fable' ? t.name : `${t.label} (${t.name})`, short: t.label });
    }
    labelModes();
    info.append(
      el('span', '', s.autoSelect ? 'Chosen per question' : `${modelName(s.model)}, ${s.effort} effort`),
      el('span', 'sub', s.autoSelect ? tiers.filter((t) => t.tier !== 'fable').map((t) => `${t.label}: ${t.name}`).join(', ') : ''),
      el('span', 'sub', tiers.some((t) => t.tier === 'fable') ? `${tiers.find((t) => t.tier === 'fable').name} when you pick it` : ''),
      el('span', 'sub', s.via.replace('http://', '')),
    );
    // Who picks the model on Auto.
    if (s.autoSelect) {
      const by = { both: `the AI judge (${s.judge}) and the fine-tuned model together`, llm: `the AI judge (${s.judge})`, model: 'the fine-tuned model' }[s.selector];
      info.append(el('span', 'sub', `Picked by ${by}`));
    }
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
  let textEl = null;
  let raw = '';
  let pending = false;
  let openCard = null; // "Which model should answer this?" or an off-topic reply, until the answer starts

  const place = (node) => { body.insertBefore(node, status); };
  const flush = () => {
    pending = false;
    if (textEl) textEl.innerHTML = md(raw);
    toBottom();
  };

  return {
    row,
    /** The reply goes on in the same place, once the person has picked a model or said the question is work. */
    resume() {
      status.textContent = 'Reading the question…';
      body.append(status);
      avatar.classList.add('working');
    },
    model(ev) {
      openCard?.remove();
      openCard = null;
      const line = el('div', 'model-line');
      const meter = el('span', `tier-meter ${ev.tier}`);
      meter.setAttribute('aria-hidden', 'true');
      for (let i = 1; i <= 3; i++) meter.append(el('i', i <= (TIER_LEVEL[ev.tier] ?? 3) ? 'on' : ''));
      const text = el('span');
      text.append(el('strong', '', modelName(ev.model)), `, ${ev.effort} effort. Budget `, el('strong', '', money(ev.budget)));
      text.append(ev.budgetSet ? ', set by you. ' : ev.scenarioLabel ? ` for ${ev.scenarioLabel}. ` : '. ');
      // Which method scored the question: the AI judge (a Haiku call), the fine-tuned model, or both. Chats from before
      // 10 December 2026 may say the word rules (since retired), and older ones nothing.
      const by = ev.method === 'llm' && ev.modelPick?.agree ? ' (AI judge and fine-tuned model agree)'
        : { rules: ' (rules)', model: ' (fine-tuned model)', llm: ' (AI judge)' }[ev.method] ?? '';
      if (ev.tier === 'default') text.append(`Default model: ${ev.reason}.`);
      else if (ev.auto) text.append(`Auto picked ${ev.label}${by}: ${ev.reason}.`);
      else text.append(`${ev.label}, ${ev.reason}.`);
      line.append(meter, text);
      if (ev.dims) {
        const d = ev.dims;
        const backupName = { rules: 'word rules', model: 'the fine-tuned model, which runs inside the app' }[ev.method];
        const scoredBy = backupName
          ? (ev.fellBack ? `Scored by ${backupName}, with no model call, because ${ev.fellBack}. `
            : ev.judgeOff ? `Scored by ${backupName}, with no model call: the AI judge is switched off. ` : `Scored by ${backupName}, with no model call. `)
          : ev.method === 'llm' ? `Scored by the AI judge in ${(ev.ms / 1000).toFixed(1)} s. ` : '';
        // The fine-tuned model (or, in older chats, the word rules) scored it too: did it agree with the judge?
        const said = (name, agrees, p) => (!p ? '' : p.agree ? `${name} ${agrees}. ` : `${name} would have picked ${p.label} (complexity ${Number(p.score).toFixed(1)}). `);
        const othersSaid = said('The fine-tuned model', 'agrees', ev.modelPick) + said('The word rules', 'agree', ev.rulesPick);
        line.title = `${scoredBy}${othersSaid}Complexity ${ev.score} of 5 (reasoning ${d.reasoning}, subtasks ${d.subtasks}, output ${d.output}, context ${d.context}, input ${d.input}). `
          + `Chat size ${Number(ev.contextTokens).toLocaleString('en-US')} tokens. `
          + (ev.sizedFor ? `The budget is sized for ${ev.sizedFor.label} (${modelName(ev.sizedFor.model)}); on ${modelName(ev.model)} this answer should cost about ${money(ev.expected)}.` : '');
      }
      place(line);
    },
    modelChoice(ev, question) {
      const card = el('div', 'choice-card');
      const title = el('div', 'error-title', 'Which model should answer this?');
      title.id = `choice-${crypto.randomUUID()}`;
      card.setAttribute('role', 'group');
      card.setAttribute('aria-labelledby', title.id);
      const lean = ev.options.find((o) => o.suggested);
      // The judge and the fine-tuned model picked different ones; or (no `by`) the fine-tuned model wasn't sure, alone or with the judge agreeing.
      const [judged, tuned] = ['llm', 'model'].map((by) => ev.options.find((o) => o.by === by));
      card.append(title, el('p', '', `${judged ? `The AI judge picked ${judged.label}, but the fine-tuned model picked ${tuned.label}.`
        : `Auto can’t tell whether this needs ${ev.options.map((o) => o.label).join(' or ')}. It leans towards ${lean.label}.`} Pick one, or type its name, and the answer starts.`));
      const box = el('div', 'choice-options');
      for (const o of ev.options) {
        const b = el('button', o === lean ? 'suggested' : '');
        b.type = 'button';
        b.dataset.names = [o.label, modelName(o.model), modelName(o.model).split(' ')[0]].join('|').toLowerCase();
        b.append(el('strong', '', `${o.label} (${modelName(o.model)})`), el('span', '', TIER_NOTE[o.tier]), el('span', '', `About ${money(o.expected)}`));
        if (o.by) b.append(el('span', '', o.by === 'llm' ? 'The AI judge’s pick' : 'The fine-tuned model’s pick'));
        b.addEventListener('click', () => {
          // Still the last thing in the chat: the answer goes here. Otherwise the question is asked again below.
          ask(question, { mode: o.tier, picked: true, view: row === messages.lastElementChild ? this : undefined });
        });
        box.append(b);
      }
      card.append(box);
      openCard?.remove();
      openCard = card;
      place(card);
      toBottom(true); // all at once, and tall: without this its lower half can stay out of sight
    },
    /** Not about the fab or work, or only partly: the app's own reply, its score, and a way on unless that is final. */
    offTopic(ev, question) {
      const box = el('div', 'off-topic');
      box.append(el('p', '', ev.text));
      if (ev.score != null) { // not in older chats, nor when only a part of the message is unrelated
        const score = el('div', 'topic-score');
        const bar = el('span', 'topic-bar');
        bar.setAttribute('aria-hidden', 'true'); // the number beside it says the same; the mark is where a question is turned away
        bar.style.setProperty('--score', `${ev.score * 10}%`);
        bar.style.setProperty('--limit', `${ev.rejectFrom * 10}%`);
        score.append(el('span', '', 'Off-topic score'), bar, el('strong', '', `${ev.score.toFixed(1)}/10`));
        if (ev.by === 'llm' && ev.final && ev.score < ev.rejectFrom) score.append(el('span', '', 'Too close to call, so Haiku checked it too'));
        box.append(score);
      }
      if (!ev.final) {
        const actions = el('div', 'error-actions');
        const button = (label, names, onClick) => {
          const b = el('button', '', label);
          b.type = 'button';
          b.dataset.names = names;
          b.addEventListener('click', onClick);
          actions.append(b);
        };
        const sendOn = () => ask(question, { workRelated: true, view: row === messages.lastElementChild ? this : undefined });
        if (ev.mixed) {
          button('Yes', 'yes|yes please|yes, please|yeah|yep|sure|ok|okay|y', sendOn);
          button('No', 'no|no thanks|no, thanks|nope|n', () => {
            actions.replaceWith(el('p', '', 'Okay, I won’t answer it. Ask me something else whenever you like.'));
            input.focus();
          });
        } else button('This is work-related', 'this is work-related|this is work related|work-related|work related', sendOn);
        box.append(actions);
      }
      openCard = box;
      place(box);
      toBottom(true);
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
      }
      raw += delta;
      status.textContent = 'Writing the answer…';
      if (now) flush();
      else if (!pending) { pending = true; requestAnimationFrame(flush); }
    },
    // Tool calls are not drawn: the status line says in plain words what is
    // happening, and the calls stay recorded with the chat on the server.
    status(text) { status.textContent = /^Querying /.test(text) ? 'Looking up the fab data…' : text; },
    toolStart(ev) {
      if (textEl) flush();
      textEl = null; // text after the lookup starts a new paragraph
      status.textContent = ev.kind === 'artifact' ? 'Building the file…' : 'Looking up the fab data…';
    },
    toolEnd() {},
    artifact(a, replay) {
      textEl = null;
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
  else if (ev.type === 'model_choice') view.modelChoice(ev, question);
  else if (ev.type === 'off_topic') view.offTopic(ev, question);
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

/**
 * Sends a question. `opts` can fix the tier and the budget for this one answer (an over-budget card's Retry), or say
 * the tier was picked because Auto asked, that an off-topic question is work after all, and in which reply to carry on
 * (`picked`, `workRelated`, `view`).
 */
async function ask(text, opts = {}) {
  if (busy || !text.trim()) return;
  if (!conversationId) rememberConversation(crypto.randomUUID());
  const id = conversationId;
  setBusy(true);
  if (!opts.view) addUser(text, true);
  const view = opts.view ?? assistantView(true);
  if (opts.view) view.resume();
  toBottom(true, true);
  let finished = null;
  let streaming = false;
  try {
    const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: id, message: text, mode: opts.mode ?? modeSelect.value, budget: opts.budget, picked: opts.picked, workRelated: opts.workRelated }) });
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
  // "Balanced" or "Sonnet" typed under a "Which model?" card answers it, and so do "work-related", "yes" and "no" under
  // an off-topic reply.
  const name = text.trim().toLowerCase().replace(/[.!]$/, '');
  const pick = [...(messages.lastElementChild?.querySelectorAll('.choice-options button, .off-topic button') ?? [])].find((b) => b.dataset.names.split('|').includes(name));
  if (pick) pick.click();
  else ask(text);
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
// The model menu names the model on wide screens ("Balanced (Sonnet 5.5)"); on a
// phone only the tier, or the menu crowds out the message box.
const labelModes = () => {
  for (const o of modeSelect.options) o.textContent = (narrow.matches ? o.dataset.short : o.dataset.full) ?? o.textContent;
};
narrow.addEventListener('change', () => {
  setPlaceholder();
  labelModes();
});
setPlaceholder();
autosize();
$('#brand-mark').append(wafer({ cells: 7 }));
$('#brand-mark-mobile').append(wafer({ cells: 7 }));
for (const b of document.querySelectorAll('.sign-out')) {
  b.addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' }).catch(() => undefined);
    location.href = '/login';
  });
}
loadStatus();
loadArtifacts();
loadChats();
const startId = new URLSearchParams(location.search).get('c') || localStorage.getItem(STORE_KEY);
if (startId) openConversation(startId);
else showWelcome();
input.focus();
