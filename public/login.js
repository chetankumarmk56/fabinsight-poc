// The sign-in page: checks the team password with the server, which sets the
// session cookie, then returns to the page the link pointed at (?next=).

import { wafer, yieldMap } from '/wafer.js';

const $ = (sel) => document.querySelector(sel);
const form = $('#signin-form');
const input = $('#password');
const error = $('#signin-error');
const submit = $('#signin-submit');
const show = $('#show-password');
const next = new URLSearchParams(location.search).get('next') || '/';

$('#brand-mark').append(wafer({ cells: 7 }));
$('#signin-wafer').append(wafer({ cells: 24, final: yieldMap }));

show.addEventListener('click', () => {
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  show.textContent = reveal ? 'Hide' : 'Show';
  show.setAttribute('aria-pressed', String(reveal));
  input.focus();
});

function fail(message) {
  error.textContent = message;
  error.hidden = false;
  input.setAttribute('aria-invalid', 'true');
  submit.disabled = false;
  submit.textContent = 'Sign in';
  input.select();
}

input.addEventListener('input', () => {
  if (!error.hidden) {
    error.hidden = true;
    input.removeAttribute('aria-invalid');
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (submit.disabled) return;
  if (!input.value) return fail('Enter the team password.');
  submit.disabled = true;
  submit.textContent = 'Signing in…';
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: input.value, next }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return location.replace(body.next || '/');
    fail(body.error || `Sign-in failed (HTTP ${res.status}). Try again.`);
  } catch {
    fail('The app is not answering. Check your connection, then try again.');
  }
});
