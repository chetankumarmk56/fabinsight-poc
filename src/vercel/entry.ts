// The Vercel function: the whole app (app.ts) bundled into one file by
// scripts/build-vercel.ts, with the fab database and the page beside it:
//
//   index.mjs               this file, bundled
//   data/fab.db             the fab database, opened read-only
//   public/*.html           the app and sign-in pages (sent by the function, so sign-in covers them)
//   vendor/chart.umd.min.js Chart.js, embedded in every dashboard file
//   models/fine-tuned-bge-base/    the fine-tuned model that sizes up questions on Auto
//   node_modules/onnxruntime-*     its runtime (not bundled: a compiled library)
//
// The fab tools run in this process ("builtin"): Vercel can't run the MCP server.

import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';

process.env.APP_ROOT ??= dirname(fileURLToPath(import.meta.url));
process.env.FAB_SOURCE ??= 'builtin';

const app = import('../agent/app.ts');

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { handleRequest } = await app;
  await handleRequest(req, res);
}
