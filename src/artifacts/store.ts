// Builds artifacts (resolve data through MCP -> render -> save) and keeps them
// under output/<id>/ with the spec, so any artifact can be rebuilt later from
// fresh data ("Refresh data").

import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  ArtifactError, DashboardSpec, DataResolver, ExcelSpec, PresentationSpec, describeQuery,
  type CallTool, type DashboardSpecT, type ExcelSpecT, type PresentationSpecT,
} from './spec.ts';
import { renderDashboardHtml } from './dashboard.ts';
import { renderDeck } from './pptx.ts';
import { renderWorkbook } from './excel.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const OUTPUT_DIR = resolve(here, '../../output');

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
  const dir = resolve(OUTPUT_DIR, id);
  mkdirSync(dir, { recursive: true });
  const { file, contentType } = FILES[kind];
  writeFileSync(resolve(dir, file), out.body);
  const meta: ArtifactMeta = { id, kind, title: out.title, file, contentType, createdAt, refreshedAt: nowText(), asOf: out.asOf, calls: resolver.calls };
  writeFileSync(resolve(dir, 'spec.json'), JSON.stringify({ kind, spec }, null, 2));
  writeFileSync(resolve(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}

export async function refreshArtifact(id: string, callTool: CallTool, serverName: string): Promise<ArtifactMeta> {
  const dir = artifactDir(id);
  if (!dir) throw new ArtifactError(`No artifact ${id}`);
  const { kind, spec } = JSON.parse(readFileSync(resolve(dir, 'spec.json'), 'utf8')) as { kind: ArtifactKind; spec: unknown };
  const meta = JSON.parse(readFileSync(resolve(dir, 'meta.json'), 'utf8')) as ArtifactMeta;
  return build(kind, spec, callTool, serverName, id, meta.createdAt);
}

export function artifactDir(id: string): string | null {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) return null;
  const dir = resolve(OUTPUT_DIR, id);
  return dir.startsWith(OUTPUT_DIR + sep) && existsSync(resolve(dir, 'meta.json')) ? dir : null;
}

export function readMeta(id: string): ArtifactMeta | null {
  const dir = artifactDir(id);
  return dir ? (JSON.parse(readFileSync(resolve(dir, 'meta.json'), 'utf8')) as ArtifactMeta) : null;
}

export function listArtifacts(): ArtifactMeta[] {
  if (!existsSync(OUTPUT_DIR)) return [];
  return readdirSync(OUTPUT_DIR)
    .map((id) => readMeta(id))
    .filter((m): m is ArtifactMeta => m !== null)
    .sort((a, b) => b.refreshedAt.localeCompare(a.refreshedAt));
}
