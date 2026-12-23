// The admin page: the AI judge switch. Asks for the admin password first when the
// server has one (ADMIN_PASSWORD); the team sign-in has already happened by now.

import { wafer } from '/wafer.js';

const $ = (sel) => document.querySelector(sel);
$('#brand-mark').append(wafer({ cells: 7 }));

const sections = { loading: $('#admin-loading'), signin: $('#admin-signin'), locked: $('#admin-locked'), settings: $('#admin-settings') };
const show = (name) => { for (const [key, node] of Object.entries(sections)) node.hidden = key !== name; };

/** The team sign-in ended: go and sign in, then come back here. */
function checkSignedIn(res) {
  if (res.status === 401 && res.headers.get('x-fabinsight-login')) {
    location.assign(`/login?next=${encodeURIComponent('/admin')}`);
    return false;
  }
  return true;
}

const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function render(state) {
  $('#admin-signout').hidden = state.access !== 'signed-in';
  if (state.access === 'locked') return show('locked');
  if (state.access === 'needs-password') {
    show('signin');
    $('#admin-password').focus();
    return;
  }
  show('settings');
  const j = state.judge;
  const sw = $('#judge-switch');
  sw.setAttribute('aria-checked', String(j.on));
  sw.disabled = false;
  $('#judge-switch-label').textContent = j.on ? 'On' : 'Off';
  $('#judge-on-text').textContent = `An AI judge (${j.model}) reads the question and picks. It takes 1–2 seconds and costs about $0.00025 a question, with a second small call that turns away questions unrelated to the fab or to work. `
    + (j.selector === 'llm' ? 'With POC_SELECTOR=llm there is no backup: while the judge is down, the default model answers.'
      : 'The fine-tuned model scores every question too, and picks only while the judge is down or out of quota.');
  $('#judge-status').textContent = j.setBy === 'admin'
    ? `${j.on ? 'On' : 'Off'} since ${when(j.changedAt)}.`
    : `${j.on ? 'On' : 'Off'}: the server's default (POC_SELECTOR=${j.serverDefault}). Not changed here yet.`;
  const m = state.tunedModel;
  $('#model-status').textContent = !m ? '' : m.ready ? 'The fine-tuned model is loaded and working on this server.'
    : `The fine-tuned model can't run on this server (${m.error}). Until it can, the default model answers whenever the judge can't pick.`;
  $('#admin-storage').textContent = {
    files: 'Saved in data/settings.json on this computer. It applies from the next question, with no restart.',
    postgres: "Saved in the app's database. Every server picks it up within a few seconds, from the next question.",
    temporary: 'This deployment has no database, so the switch applies only to the server machine that saved it, and is lost when that machine stops. Connect Postgres to keep it.',
  }[j.storage] ?? '';
}

async function load() {
  try {
    const res = await fetch('/api/admin/settings');
    if (!checkSignedIn(res)) return;
    render(await res.json());
  } catch {
    sections.loading.textContent = 'The app server is not answering. Check it is running, then reload this page.';
    show('loading');
  }
}

// ── the switch ──────────────────────────────────────────────────────────────
$('#judge-switch').addEventListener('click', async () => {
  const sw = $('#judge-switch');
  const error = $('#judge-error');
  const turnOn = sw.getAttribute('aria-checked') !== 'true';
  sw.disabled = true;
  error.hidden = true;
  $('#judge-status').textContent = turnOn ? 'Turning the AI judge on…' : 'Turning the AI judge off…';
  try {
    const res = await fetch('/api/admin/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ judge: turnOn ? 'on' : 'off' }),
    });
    if (!checkSignedIn(res)) return;
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Saving failed (HTTP ${res.status}).`);
    render(body);
  } catch (err) {
    error.textContent = `${err.message || 'Saving failed.'} Nothing was changed.`;
    error.hidden = false;
    await load();
  }
});

// ── admin sign-in ───────────────────────────────────────────────────────────
const input = $('#admin-password');
const signinError = $('#admin-error');
const submit = $('#admin-submit');

$('#show-password').addEventListener('click', (e) => {
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  e.currentTarget.textContent = reveal ? 'Hide' : 'Show';
  e.currentTarget.setAttribute('aria-pressed', String(reveal));
  input.focus();
});

function fail(message) {
  signinError.textContent = message;
  signinError.hidden = false;
  input.setAttribute('aria-invalid', 'true');
  submit.disabled = false;
  submit.textContent = 'Open admin';
  input.select();
}

input.addEventListener('input', () => {
  if (!signinError.hidden) {
    signinError.hidden = true;
    input.removeAttribute('aria-invalid');
  }
});

$('#admin-signin').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (submit.disabled) return;
  if (!input.value) return fail('Enter the admin password.');
  submit.disabled = true;
  submit.textContent = 'Checking…';
  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: input.value }),
    });
    if (!checkSignedIn(res)) return;
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return fail(body.error || `Sign-in failed (HTTP ${res.status}). Try again.`);
    input.value = '';
    submit.disabled = false;
    submit.textContent = 'Open admin';
    await load();
  } catch {
    fail('The app is not answering. Check your connection, then try again.');
  }
});

$('#admin-signout').addEventListener('click', async () => {
  await fetch('/api/admin/logout', { method: 'POST' }).catch(() => undefined);
  await load();
});

load();
