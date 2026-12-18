// The admin page's API: the admin password, the AI judge switch, and where the
// switch is saved. Runs the real request handler on a spare local port, with its
// data in a temporary folder. Run: npm test

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { handleRequest } from '../src/agent/app.ts';
import { forgetCachedSettings, getSettings, selectorFor } from '../src/agent/settings.ts';

const ADMIN_TEST_PASSWORD = 'admin-test-only'; // a value for this test, used nowhere else
let server: Server;
let base = '';
let dataDir = '';

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'fabinsight-admin-test-'));
  process.env.DATA_DIR = dataDir;
  for (const name of ['APP_PASSWORD', 'ADMIN_PASSWORD', 'VERCEL', 'APP_DATABASE_URL', 'POC_SELECTOR']) delete process.env[name];
  server = createServer((req, res) => void handleRequest(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const getState = async (cookie = '') => {
  const res = await fetch(`${base}/api/admin/settings`, { headers: cookie ? { cookie } : {} });
  return { status: res.status, body: (await res.json()) as { access: string; judge?: { on: boolean; setBy: string; selector: string; storage: string } } };
};
const post = (body: object, cookie = '', type = 'application/json') =>
  fetch(`${base}/api/admin/settings`, { method: 'POST', headers: { 'content-type': type, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const setJudge = (judge: string, cookie = '', type = 'application/json') => post({ judge }, cookie, type);

test('selectorFor: the switch wins when set, otherwise POC_SELECTOR', () => {
  assert.equal(selectorFor({ judge: 'on' }, 'model'), 'llm-then-model');
  assert.equal(selectorFor({ judge: 'on' }, 'llm'), 'llm-then-model');
  assert.equal(selectorFor({ judge: 'off' }, 'llm-then-model'), 'model');
  assert.equal(selectorFor({}, 'llm'), 'llm');
  assert.equal(selectorFor({}, 'llm-then-model'), 'llm-then-model');
});

test('local run without ADMIN_PASSWORD: the page is open, and the switch saves to data/settings.json', async () => {
  const first = await getState();
  assert.equal(first.body.access, 'open');
  assert.deepEqual([first.body.judge?.on, first.body.judge?.setBy, first.body.judge?.storage], [true, 'server', 'files']);

  const off = await setJudge('off');
  assert.equal(off.status, 200);
  const saved = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8')) as { judge: string };
  assert.equal(saved.judge, 'off');
  // Auto reads it before the next question.
  forgetCachedSettings();
  assert.equal(selectorFor(await getSettings(), 'llm-then-model'), 'model');

  const on = await (await setJudge('on')).json() as { judge: { on: boolean; setBy: string; selector: string }; tunedModel: { ready: boolean } };
  assert.deepEqual([on.judge.on, on.judge.setBy, on.judge.selector], [true, 'admin', 'llm-then-model']);
  // The page also says whether the fine-tuned model works here (models/fine-tuned-bge-base, on this machine).
  assert.equal(on.tunedModel.ready, true);
});

test('a bad value, or a body that is not JSON, changes nothing', async () => {
  assert.equal((await setJudge('maybe')).status, 400);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ backup: 'rules' })).status, 400); // the Backup choice is gone with the word rules
  // A form on another website can only send text or form bodies: refused.
  assert.equal((await setJudge('off', '', 'text/plain')).status, 415);
  assert.equal((await setJudge('off', '', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await getState()).body.judge?.on, true);
});

test('with ADMIN_PASSWORD: the switch needs the admin password, then works for 12 hours', async () => {
  process.env.ADMIN_PASSWORD = ADMIN_TEST_PASSWORD;
  try {
    const locked = await getState();
    assert.deepEqual([locked.body.access, locked.body.judge], ['needs-password', undefined]);
    assert.equal((await setJudge('off')).status, 403);

    const wrong = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'not-it' }) });
    assert.equal(wrong.status, 401);

    const right = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: ADMIN_TEST_PASSWORD }) });
    assert.equal(right.status, 200);
    const setCookie = right.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /^fabinsight_admin=v1\./);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Max-Age=43200/);
    const cookie = setCookie.split(';')[0]!;

    assert.equal((await getState(cookie)).body.access, 'signed-in');
    assert.equal((await setJudge('off', cookie)).status, 200);
    assert.equal((await getState(cookie)).body.judge?.on, false);

    // The team cookie name with the admin value, or a changed password, isn't enough.
    assert.equal((await getState(cookie.replace('fabinsight_admin', 'fabinsight_session'))).body.access, 'needs-password');
    process.env.ADMIN_PASSWORD = 'a-different-test-value';
    assert.equal((await getState(cookie)).body.access, 'needs-password');
    process.env.ADMIN_PASSWORD = ADMIN_TEST_PASSWORD;

    // Sign out clears the cookie.
    const out = await fetch(`${base}/api/admin/logout`, { method: 'POST' });
    assert.match(out.headers.get('set-cookie') ?? '', /^fabinsight_admin=; .*Max-Age=0/);
  } finally {
    delete process.env.ADMIN_PASSWORD;
  }
});

test('a deployment without ADMIN_PASSWORD keeps the admin page locked', async () => {
  process.env.VERCEL = '1';
  process.env.APP_PUBLIC = '1'; // past the team sign-in, to reach the admin check
  try {
    assert.equal((await getState()).body.access, 'locked');
    assert.equal((await setJudge('on')).status, 403);
    const login = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(login.status, 403);
  } finally {
    delete process.env.VERCEL;
    delete process.env.APP_PUBLIC;
  }
});

test('the admin page itself is served', async () => {
  const res = await fetch(`${base}/admin`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /id="judge-switch"/);
  assert.ok(existsSync(join(dataDir, 'settings.json')));
});
