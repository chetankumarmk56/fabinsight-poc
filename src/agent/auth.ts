// Sign-in for a deployed app. With APP_PASSWORD set, every page and API needs a
// session: the sign-in page (/login) checks the team password and sets a cookie
// that lasts SESSION_DAYS. The cookie holds only an expiry and a signature keyed
// by the password (and SESSION_SECRET, when set), so nothing is stored server
// side and changing either signs everyone out.
//
// Without APP_PASSWORD nothing is asked locally, but a Vercel deployment stays
// locked, so a fresh deployment is never open to anyone with the link
// (APP_PUBLIC=1 opens it).

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_DAYS = 7;
const COOKIE = 'fabinsight_session';

/** Files anyone may load: the sign-in page needs them, and they hold no data. */
export const OPEN_FILES = new Set([
  '/styles.css', '/wafer.js', '/login.js', '/app.js', '/vendor/marked.js', '/vendor/purify.js', '/fonts/archivo.woff2', '/fonts/martian-mono.woff2',
]);

export const authEnabled = () => Boolean(process.env.APP_PASSWORD);

const sha256 = (s: string) => createHash('sha256').update(s).digest();
/** The signing key: one per kind of sign-in (the team's, the admin's) and password. */
const key = (kind: string, password: string) => sha256(`${kind}\0${process.env.SESSION_SECRET ?? ''}\0${password}`);
const sign = (kind: string, password: string, payload: string) => createHmac('sha256', key(kind, password)).update(payload).digest();

const TEAM = 'fabinsight-session';
const ADMIN = 'fabinsight-admin';

function newToken(password: string, seconds = SESSION_DAYS * 86_400, kind = TEAM): string {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return `v1.${exp}.${sign(kind, password, `v1.${exp}`).toString('base64url')}`;
}

function validToken(token: string | undefined, password: string, kind = TEAM): boolean {
  const m = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '');
  if (!m || Number(m[1]) * 1000 < Date.now()) return false;
  const want = sign(kind, password, `v1.${m[1]}`);
  const got = Buffer.from(m[2]!, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Compares hashes, so neither the time taken nor an early exit reveals the password's length. */
const samePassword = (given: string, password: string) => timingSafeEqual(sha256(given), sha256(password));

function readCookie(req: IncomingMessage, name = COOKIE): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [n, ...rest] = part.trim().split('=');
    if (n === name) return rest.join('=');
  }
  return undefined;
}

function cookieHeader(req: IncomingMessage, value: string, maxAge: number, name = COOKIE, sameSite = 'Lax'): string {
  // Secure on HTTPS (Vercel); left off on plain-HTTP local runs, where the browser would drop it.
  const https = req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  return `${name}=${value}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${https ? '; Secure' : ''}`;
}

/**
 * Only the session cookie counts. HTTP Basic auth is deliberately NOT accepted: a
 * browser that once answered a password prompt keeps sending those credentials on
 * every request, which made Sign out sign the person straight back in. Scripts sign
 * in the way the page does: POST /api/login, then send the cookie it sets.
 */
export function signedIn(req: IncomingMessage): boolean {
  const password = process.env.APP_PASSWORD;
  if (!password) return true;
  return validToken(readCookie(req), password);
}

/** Where to go after signing in: only a path on this site, never another site or the sign-in page itself. */
export function safeNext(raw: unknown): string {
  const next = typeof raw === 'string' ? raw : '';
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\') || next.length > 500 || /[\u0000-\u001f]/.test(next)) return '/';
  if (next === '/login' || next.startsWith('/login?')) return '/';
  return next;
}

// Wrong passwords: each one waits a moment, and an address that keeps guessing
// is turned away for a while. Per server instance, which is enough for a team tool.
const FAIL_WINDOW_MS = 10 * 60_000;
const MAX_FAILS = 8;
const fails = new Map<string, { count: number; since: number }>();
const clientIp = (req: IncomingMessage) =>
  String(req.headers['x-forwarded-for'] ?? '').split(',')[0]!.trim() || req.socket.remoteAddress || 'unknown';

function blocked(ip: string): boolean {
  const f = fails.get(ip);
  if (f && Date.now() - f.since > FAIL_WINDOW_MS) fails.delete(ip);
  return (fails.get(ip)?.count ?? 0) >= MAX_FAILS;
}

/** Counts a wrong password (team or admin, one count) and waits a moment before answering. */
async function noteWrongPassword(ip: string): Promise<void> {
  const f = fails.get(ip) ?? { count: 0, since: Date.now() };
  f.count++;
  fails.set(ip, f);
  await new Promise((r) => setTimeout(r, 700));
}

const sendJson = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};

/** POST /api/login { password, next } */
export async function login(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): Promise<void> {
  const password = process.env.APP_PASSWORD;
  if (!password) return sendJson(res, 200, { ok: true, next: safeNext(body.next) });
  const ip = clientIp(req);
  if (blocked(ip)) return sendJson(res, 429, { error: 'Too many wrong passwords from this network. Wait 10 minutes, then try again.' });
  const given = typeof body.password === 'string' ? body.password : '';
  if (!given || !samePassword(given, password)) {
    await noteWrongPassword(ip);
    return sendJson(res, 401, { error: given ? "That password isn't right. Check it and try again." : 'Enter the team password.' });
  }
  fails.delete(ip);
  sendJson(res, 200, { ok: true, next: safeNext(body.next) }, { 'set-cookie': cookieHeader(req, newToken(password), SESSION_DAYS * 86_400) });
}

/** POST /api/logout */
export function logout(req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, '', 0) });
}

/**
 * Lets the request through (true) or answers it (false): "locked" on a Vercel
 * deployment with no password, a redirect to the sign-in page for a page, or 401
 * for an API call (the page then goes to the sign-in page itself).
 */
export function gate(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  if (!authEnabled()) {
    if (!process.env.VERCEL || process.env.APP_PUBLIC === '1') return true;
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(
      'FabInsight is deployed but locked. In the Vercel project, set APP_PASSWORD (and ANTHROPIC_BASE_URL with your llmgate key in ANTHROPIC_API_KEY) under Settings → Environment Variables, then redeploy.\n' +
        'To open it to anyone with the link instead, set APP_PUBLIC=1.',
    );
    return false;
  }
  const path = url.pathname;
  if (path === '/login' || path === '/api/login' || path === '/api/logout') return true;
  if (req.method === 'GET' && OPEN_FILES.has(path)) return true;
  if (signedIn(req)) return true;
  if (req.method === 'GET' && !path.startsWith('/api/')) {
    res.writeHead(302, { location: `/login?next=${encodeURIComponent(path + url.search)}`, 'cache-control': 'no-store' });
    res.end();
    return false;
  }
  sendJson(res, 401, { error: 'Your sign-in has ended. Sign in again to continue.' }, { 'x-fabinsight-login': '/login' });
  return false;
}

// ── admin ───────────────────────────────────────────────────────────────────
// The admin page (/admin) changes how the app works for everyone, so on top of
// the team sign-in it asks for its own password, ADMIN_PASSWORD. The admin
// session lasts ADMIN_HOURS and its cookie is sent only from this site's own
// pages (SameSite=Strict). Without ADMIN_PASSWORD the page is open on a local
// run, like the rest of the app, and locked on a deployment.

export const ADMIN_HOURS = 12;
const ADMIN_COOKIE = 'fabinsight_admin';

/** open: no admin password, local run · signed-in · needs-password · locked: deployed without ADMIN_PASSWORD. */
export type AdminAccess = 'open' | 'signed-in' | 'needs-password' | 'locked';

export function adminAccess(req: IncomingMessage): AdminAccess {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return process.env.VERCEL ? 'locked' : 'open';
  return validToken(readCookie(req, ADMIN_COOKIE), password, ADMIN) ? 'signed-in' : 'needs-password';
}

export const isAdmin = (req: IncomingMessage) => ['open', 'signed-in'].includes(adminAccess(req));

/** POST /api/admin/login { password } */
export async function adminLogin(req: IncomingMessage, res: ServerResponse, body: Record<string, unknown>): Promise<void> {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    return process.env.VERCEL
      ? sendJson(res, 403, { error: 'The admin page is locked: set ADMIN_PASSWORD in the Vercel project, then redeploy.' })
      : sendJson(res, 200, { ok: true });
  }
  const ip = clientIp(req);
  if (blocked(ip)) return sendJson(res, 429, { error: 'Too many wrong passwords from this network. Wait 10 minutes, then try again.' });
  const given = typeof body.password === 'string' ? body.password : '';
  if (!given || !samePassword(given, password)) {
    await noteWrongPassword(ip);
    return sendJson(res, 401, { error: given ? "That admin password isn't right. Check it and try again." : 'Enter the admin password.' });
  }
  fails.delete(ip);
  const seconds = ADMIN_HOURS * 3600;
  sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, newToken(password, seconds, ADMIN), seconds, ADMIN_COOKIE, 'Strict') });
}

/** POST /api/admin/logout */
export function adminLogout(req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader(req, '', 0, ADMIN_COOKIE, 'Strict') });
}
