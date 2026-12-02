// Builds artifacts (resolve data through the fab tools -> render -> save) and
// keeps each with its spec, so any artifact can be rebuilt later from fresh data
// ("Refresh data"). Kept under output/<id>/ locally, or in Postgres when one is
// configured (db/pg.ts), because a Vercel function can't keep files.

import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  ArtifactError, DashboardSpec, DataResolver, ExcelSpec, PresentationSpec, describeQuery,
  type CallTool, type DashboardSpecT, type ExcelSpecT, type PresentationSpecT,
} from './spec.ts';
import { renderDashboardHtml } from './dashboard.ts';
import { renderDeck } from './pptx.ts';
import { renderWorkbook } from './excel.ts';
import { databaseUrl, query } from '../db/pg.ts';
import { paths } from '../paths.ts';

export type ArtifactKind = 'dashboard' | 'presentation' | 'excel';
export interface ArtifactMeta {
  id: string;
  kind: ArtifactKind;
  title: string;
  file: string;
  contentType: string;
  createdAt: string;
  refreshedAt: string;
  asOf: string | null;
  calls: { tool: string; arguments: Record<string, unknown>; rows: number }[];
}

const FILES: Record<ArtifactKind, { file: string; contentType: string }> = {
  dashboard: { file: 'dashboard.html', contentType: 'text/html; charset=utf-8' },
  presentation: { file: 'presentation.pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  excel: { file: 'data.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
};

const nowText = () => new Date().toISOString().replace('T', ' ').slice(0, 16);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'artifact';

/** Resolves every element, collecting all binding errors so the agent can fix them in one go. */
async function settle<T>(items: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(items);
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason instanceof Error ? r.reason.message : String(r.reason)] : []));
  if (errors.length) throw new ArtifactError(errors.join('\n'));
  return results.map((r) => (r as PromiseFulfilledResult<T>).value);
}

async function render(kind: ArtifactKind, spec: unknown, r: DataResolver, id: string, serverName: string): Promise<{ title: string; body: string | Buffer; asOf: string | null }> {
  const asOf = await r.asOf();
  const generatedAt = nowText();
  if (kind === 'dashboard') {
    const s = spec as DashboardSpecT;
    const [kpis, charts, tables] = await Promise.all([
      settle((s.kpis ?? []).map((k) => r.kpi(k))),
      settle((s.charts ?? []).map((c) => r.chart(c))),
      settle((s.tables ?? []).map((t) => r.table(t))),
    ]);
    const sources = r.calls.map((c) => describeQuery(c));
    const html = renderDashboardHtml({ id, title: s.title, subtitle: s.subtitle, asOf, generatedAt, kpis, charts, tables, insights: s.insights ?? [], sources, serverName });
    return { title: s.title, body: html, asOf };
  }
  if (kind === 'presentation') {
    const s = spec as PresentationSpecT;
    const slides = await settle(
      s.slides.map(async (sl) => ({
        title: sl.title,
        bullets: sl.bullets ?? [],
        kpis: await settle((sl.kpis ?? []).map((k) => r.kpi(k))),
        chart: sl.chart ? await r.chart(sl.chart) : undefined,
        table: sl.table ? await r.table(sl.table) : undefined,
        notes: sl.notes,
      })),
    );
    const sources = r.calls.map((c) => describeQuery(c));
    const body = await renderDeck({ title: s.title, subtitle: s.subtitle, asOf, generatedAt, serverName, slides, sources });
    return { title: s.title, body, asOf };
  }
  const s = spec as ExcelSpecT;
  const sheets = await settle(s.sheets.map((sh) => r.sheet(sh)));
  const body = await renderWorkbook({ title: s.title, asOf, serverName, sheets });
  return { title: s.title, body, asOf };
}

export function parseSpec(kind: ArtifactKind, input: unknown): unknown {
  const schema = kind === 'dashboard' ? DashboardSpec : kind === 'presentation' ? PresentationSpec : ExcelSpec;
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new ArtifactError(`Invalid ${kind} spec: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

export async function createArtifact(kind: ArtifactKind, spec: unknown, callTool: CallTool, serverName: string): Promise<ArtifactMeta> {
  const title = (spec as { title: string }).title;
  const id = `${slug(title)}-${randomBytes(3).toString('hex')}`;
  return build(kind, spec, callTool, serverName, id, nowText());
}

async function build(kind: ArtifactKind, spec: unknown, callTool: CallTool, serverName: string, id: string, createdAt: string): Promise<ArtifactMeta> {
  const resolver = new DataResolver(callTool);
  const out = await render(kind, spec, resolver, id, serverName);
  const { file, contentType } = FILES[kind];
  const meta: ArtifactMeta = { id, kind, title: out.title, file, contentType, createdAt, refreshedAt: nowText(), asOf: out.asOf, calls: resolver.calls };
  await backend().save(meta, { kind, spec }, Buffer.isBuffer(out.body) ? out.body : Buffer.from(out.body, 'utf8'));
  return meta;
}

export async function refreshArtifact(id: string, callTool: CallTool, serverName: string): Promise<ArtifactMeta> {
  const b = backend();
  const [meta, stored] = validId(id) ? await Promise.all([b.meta(id), b.spec(id)]) : [null, null];
  if (!meta || !stored) throw new ArtifactError(`No artifact ${id}`);
  return build(stored.kind, stored.spec, callTool, serverName, id, meta.createdAt);
}

const validId = (id: string) => /^[a-z0-9-]{1,64}$/.test(id);

export async function readMeta(id: string): Promise<ArtifactMeta | null> {
  return validId(id) ? backend().meta(id) : null;
}

/** The artifact's file, when `file` is its file name (dashboard.html, presentation.pptx, data.xlsx). */
export async function readArtifactFile(id: string, file: string): Promise<{ meta: ArtifactMeta; body: Buffer } | null> {
  if (!validId(id)) return null;
  const b = backend();
  const meta = await b.meta(id);
  if (!meta || meta.file !== file) return null;
  const body = await b.body(id, meta);
  return body ? { meta, body } : null;
}

export async function listArtifacts(): Promise<ArtifactMeta[]> {
  return (await backend().list()).sort((a, b) => b.refreshedAt.localeCompare(a.refreshedAt));
}

// ── where artifacts are kept ────────────────────────────────────────────────

interface StoredSpec { kind: ArtifactKind; spec: unknown }
interface Backend {
  save(meta: ArtifactMeta, spec: StoredSpec, body: Buffer): Promise<void>;
  meta(id: string): Promise<ArtifactMeta | null>;
  spec(id: string): Promise<StoredSpec | null>;
  body(id: string, meta: ArtifactMeta): Promise<Buffer | null>;
  list(): Promise<ArtifactMeta[]>;
}

function fileDir(id: string): string | null {
  const root = paths.outputDir;
  const dir = resolve(root, id);
  return validId(id) && dir.startsWith(root + sep) && existsSync(resolve(dir, 'meta.json')) ? dir : null;
}

const fileBackend: Backend = {
  async save(meta, spec, body) {
    const dir = resolve(paths.outputDir, meta.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, meta.file), body);
    writeFileSync(resolve(dir, 'spec.json'), JSON.stringify(spec, null, 2));
    writeFileSync(resolve(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  },
  async meta(id) {
    const dir = fileDir(id);
    return dir ? (JSON.parse(readFileSync(resolve(dir, 'meta.json'), 'utf8')) as ArtifactMeta) : null;
  },
  async spec(id) {
    const dir = fileDir(id);
    return dir ? (JSON.parse(readFileSync(resolve(dir, 'spec.json'), 'utf8')) as StoredSpec) : null;
  },
  async body(id, meta) {
    const dir = fileDir(id);
    if (!dir) return null;
    const file = resolve(dir, meta.file);
    return file.startsWith(dir + sep) && existsSync(file) ? readFileSync(file) : null;
  },
  async list() {
    const root = paths.outputDir;
    if (!existsSync(root)) return [];
    const metas = await Promise.all(readdirSync(root).map((id) => fileBackend.meta(id)));
    return metas.filter((m): m is ArtifactMeta => m !== null);
  },
};

const pgBackend: Backend = {
  async save(meta, spec, body) {
    await query(
      `INSERT INTO fabinsight_artifacts (id, meta, spec, body, refreshed_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET meta = EXCLUDED.meta, spec = EXCLUDED.spec, body = EXCLUDED.body, refreshed_at = EXCLUDED.refreshed_at`,
      [meta.id, JSON.stringify(meta), JSON.stringify(spec), body, meta.refreshedAt],
    );
  },
  async meta(id) {
    const r = await query<{ meta: string }>('SELECT meta FROM fabinsight_artifacts WHERE id = $1', [id]);
    return r.rows[0] ? (JSON.parse(r.rows[0].meta) as ArtifactMeta) : null;
  },
  async spec(id) {
    const r = await query<{ spec: string }>('SELECT spec FROM fabinsight_artifacts WHERE id = $1', [id]);
    return r.rows[0] ? (JSON.parse(r.rows[0].spec) as StoredSpec) : null;
  },
  async body(id) {
    const r = await query<{ body: Buffer }>('SELECT body FROM fabinsight_artifacts WHERE id = $1', [id]);
    return r.rows[0]?.body ?? null;
  },
  async list() {
    const r = await query<{ meta: string }>('SELECT meta FROM fabinsight_artifacts ORDER BY refreshed_at DESC LIMIT 200');
    return r.rows.map((x) => JSON.parse(x.meta) as ArtifactMeta);
  },
};

const backend = (): Backend => (databaseUrl() ? pgBackend : fileBackend);
