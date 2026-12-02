// Starts both processes: the fab MCP server and the agent web app.
// (Seeds the database first if it doesn't exist.)

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = (script: string): ChildProcess =>
  spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script], { cwd: root, stdio: 'inherit' });

if (!existsSync(resolve(root, 'data/fab.db'))) {
  await new Promise<void>((done, fail) => node('src/db/seed.ts').on('exit', (code) => (code === 0 ? done() : fail(new Error('seed failed')))));
}

const children = [node('src/mcp/server.ts')];
await new Promise((r) => setTimeout(r, 600)); // let the MCP server bind before the app connects
children.push(node('src/agent/server.ts'));

const stop = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', (code) => { if (code) { console.error(`A process exited with code ${code}; stopping.`); stop(); } });
