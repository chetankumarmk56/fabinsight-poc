// The local web server for the POC (`npm run agent`, or `npm run dev` with the
// MCP server). It loads the settings, then serves the app's request handler
// (app.ts), which is also what runs on Vercel.

import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// Settings come from .env here, then from another env file named by POC_ENV_FILE
// (set in the shell or in .env; e.g. the FabOrchestrator demo's .env, for its
// LiteLLM gateway URL and key), so keys never need to be copied. A value already
// set (shell first, then .env) is never overridden by a later file.
for (const file of [resolve(ROOT, '.env'), 'POC_ENV_FILE']) {
  const path = file === 'POC_ENV_FILE' ? (process.env.POC_ENV_FILE ? resolve(ROOT, process.env.POC_ENV_FILE) : null) : file;
  if (!path) continue;
  try {
    process.loadEnvFile(path);
  } catch {
    /* file missing: use what is set so far */
  }
}

// Imported after the settings are loaded, so every module sees them.
const { handleRequest, appContext } = await import('./app.ts');
const { storageKind } = await import('./conversations.ts');

const PORT = Number(process.env.PORT ?? 3100);
const server = createServer((req, res) => void handleRequest(req, res));

server.listen(PORT, '127.0.0.1', async () => {
  const { llm, fab } = appContext();
  console.log(`FabInsight POC on http://127.0.0.1:${PORT}  (model ${llm.model}, effort ${llm.effort}, via ${llm.via}; chats and files: ${storageKind()})`);
  try {
    await fab.connect();
    console.log(`Fab tools: ${fab.kind === 'mcp' ? `MCP server ${fab.serverName} at ${fab.url}` : fab.url} — ${fab.tools.length} tools`);
  } catch (err) {
    console.warn(`Fab tools: ${(err as Error).message}${fab.kind === 'mcp' ? '\n     Start the MCP server with "npm run mcp"; the app retries on the next request.' : ''}`);
  }
});
