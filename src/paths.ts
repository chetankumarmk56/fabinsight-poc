// Where the app's files live. Everything is relative to the project root, which
// the Vercel function moves (APP_ROOT) because it runs from a bundled copy.
// Getters, so a value set before the first request is always honoured.

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const paths = {
  get root(): string {
    return process.env.APP_ROOT ?? resolve(here, '..');
  },
  /** The fab database, opened read-only by the tools. */
  get fabDb(): string {
    return process.env.FAB_DB_PATH ?? resolve(this.root, 'data/fab.db');
  },
  /** The fine-tuned model that sizes up questions on Auto without a model call (model-select-tuned.ts). */
  get tunedModelDir(): string {
    return process.env.TUNED_MODEL_DIR ?? resolve(this.root, 'models/fine-tuned-bge-base');
  },
  /** Saved chats and generated files when no Postgres is configured. Vercel can only write to /tmp. */
  get dataDir(): string {
    return process.env.DATA_DIR ?? (process.env.VERCEL ? '/tmp/fabinsight' : resolve(this.root, 'data'));
  },
  get outputDir(): string {
    return process.env.DATA_DIR || process.env.VERCEL ? resolve(this.dataDir, 'output') : resolve(this.root, 'output');
  },
  get conversationsDir(): string {
    return resolve(this.dataDir, 'conversations');
  },
};
