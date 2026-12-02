// Builds the Vercel deployment into .vercel/output (Vercel's Build Output API v3),
// so Vercel deploys exactly this and never compiles the TypeScript itself:
//
//   static/                  app.js, styles.css, vendor/, fonts/ (served by Vercel's CDN)
//   functions/api.func/      the app as one bundled Node function, plus the fab
//                            database (seeded now) and the page
//   config.json              routes: "/" and anything that isn't a static file
//                            go to the function
//
// Run by Vercel as the project's build command (`npm run build`). Locally it only
// writes .vercel/output and never touches data/ or output/.

import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed } from '../src/db/seed.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, '.vercel/output');
const FUNC = resolve(OUT, 'functions/api.func');
const STATIC = resolve(OUT, 'static');

// Longest one answer may run, in seconds: 300 is the most a Hobby plan allows; Pro allows up to 800.
const MAX_DURATION = Number(process.env.FUNCTION_MAX_DURATION ?? 300);

const copy = (from: string, to: string) => {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(resolve(ROOT, from), to);
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(FUNC, { recursive: true });

// 1. The function: app.ts and every dependency in one ES module. A few CommonJS
//    packages need require/__dirname, which an ES module doesn't have, so the
//    banner provides them.
await build({
  entryPoints: [resolve(ROOT, 'src/vercel/entry.ts')],
  outfile: resolve(FUNC, 'index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['pg-native'], // optional native driver that pg never loads unless asked
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      "import { dirname as __pathDirname } from 'node:path';",
      'const require = __createRequire(import.meta.url);',
      'const __filename = __fileURLToPath(import.meta.url);',
      'const __dirname = __pathDirname(__filename);',
    ].join('\n'),
  },
  legalComments: 'none',
  logLevel: 'warning',
});

// 2. Beside it: a freshly seeded fab database ("now" = this build), the page, and
//    Chart.js, which every dashboard file embeds (read at run time, not bundled).
const { lots, asOf } = seed(resolve(FUNC, 'data/fab.db'));
copy('public/index.html', resolve(FUNC, 'public/index.html'));
copy('public/login.html', resolve(FUNC, 'public/login.html'));
copy('node_modules/chart.js/dist/chart.umd.min.js', resolve(FUNC, 'vendor/chart.umd.min.js'));
writeFileSync(
  resolve(FUNC, '.vc-config.json'),
  JSON.stringify(
    {
      runtime: 'nodejs24.x',
      handler: 'index.mjs',
      launcherType: 'Nodejs',
      shouldAddHelpers: false,
      supportsResponseStreaming: true,
      maxDuration: MAX_DURATION,
    },
    null,
    2,
  ),
);

// 3. Static files for the CDN. The pages (/ and /login) are sent by the function.
copy('public/app.js', resolve(STATIC, 'app.js'));
copy('public/styles.css', resolve(STATIC, 'styles.css'));
copy('public/wafer.js', resolve(STATIC, 'wafer.js'));
copy('public/login.js', resolve(STATIC, 'login.js'));
copy('node_modules/marked/lib/marked.esm.js', resolve(STATIC, 'vendor/marked.js'));
copy('node_modules/dompurify/dist/purify.es.mjs', resolve(STATIC, 'vendor/purify.js'));
copy('node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', resolve(STATIC, 'fonts/archivo.woff2'));
copy('node_modules/@fontsource-variable/martian-mono/files/martian-mono-latin-wght-normal.woff2', resolve(STATIC, 'fonts/martian-mono.woff2'));

// 4. Routes. The function gets the original path; it is also passed as ?__path=
//    in case the platform hands the function the rewritten one.
writeFileSync(
  resolve(OUT, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: '^/$', dest: '/api?__path=/' },
        { handle: 'filesystem' },
        { src: '^/(.*)$', dest: '/api?__path=$1' },
      ],
    },
    null,
    2,
  ),
);

console.log(`Built .vercel/output: function (max ${MAX_DURATION} s) with ${lots} lots as of ${asOf}, static files, routes.`);
