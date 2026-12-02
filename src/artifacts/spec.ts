// Artifact specs (dashboard, presentation, Excel) and the resolver that fills
// them with data. The agent describes WHAT to show; each KPI / chart / table can
// be bound to an MCP tool call ("query"), and the server runs that call itself.
// So the numbers come straight from the database (the model never copies them),
// and the artifact can be refreshed later by re-running the same calls — a small
// version of FabInsight's "replay program".

import { z } from 'zod';

// ── schemas ─────────────────────────────────────────────────────────────────
export const QueryRef = z
  .object({
    tool: z.string().describe('MCP tool to call, e.g. get_wip_by_step, get_yield_trend or run_sql'),
    arguments: z.record(z.string(), z.unknown()).optional().describe('Arguments for that tool, exactly as you would pass them when calling it'),
  })
  .describe('Live data binding: the server calls this MCP tool and reads its rows, so values come straight from the database and refresh later.');

const Format = z.enum(['auto', 'integer', 'decimal1', 'decimal2', 'percent', 'hours', 'text']);

export const KpiSpec = z.object({
  label: z.string().describe('Short KPI name, e.g. "WIP lots"'),
  query: QueryRef.optional(),
  column: z.string().optional().describe('With query: the column to read'),
  row: z.number().int().min(0).optional().describe('With query: row index to read (default 0 = first row)'),
  value: z.union([z.string(), z.number()]).optional().describe('Fixed value. Only for values that no tool returns; prefer query'),
  format: Format.optional().describe('percent appends % to a value that is already a percentage (88.9 -> 88.9%)'),
  unit: z.string().optional().describe('Unit shown after the value, e.g. "wafers"'),
  note: z.string().optional().describe('One short line under the value, e.g. "target 90%"'),
  status: z.enum(['good', 'warning', 'critical', 'neutral']).optional().describe('Status marker; use only when the data supports it'),
});

export const ChartSpec = z.object({
  title: z.string(),
  type: z.enum(['bar', 'horizontal_bar', 'stacked_bar', 'line', 'area', 'pie', 'doughnut']),
  query: QueryRef.optional(),
  x: z.string().optional().describe('With query: column for the categories / x axis'),
  y: z.array(z.string()).optional().describe('With query: numeric column(s) to plot, one series each. All must share one unit (never mix scales on one axis)'),
  series: z.string().optional().describe('With query: column whose values become separate series (long to wide). Then y has exactly one column'),
  inline: z
    .object({ labels: z.array(z.string()), datasets: z.array(z.object({ label: z.string(), data: z.array(z.number().nullable()) })) })
    .optional()
    .describe('Fixed data, only when no tool returns it'),
  labels: z.record(z.string(), z.string()).optional().describe('Display names for columns / series, e.g. {"yield_pct": "Probe yield %"}'),
  y_label: z.string().optional().describe('Axis title for the values, with unit'),
  target_line: z.number().optional().describe('Horizontal reference line, e.g. a yield target'),
  target_label: z.string().optional(),
  note: z.string().optional().describe('One-line caption under the chart'),
});

export const TableSpec = z.object({
  title: z.string(),
  query: QueryRef.optional(),
  columns: z.array(z.string()).optional().describe('Columns to show, in order (default: all)'),
  labels: z.record(z.string(), z.string()).optional().describe('Header names for columns, e.g. {"hold_hours": "Hours on hold"}'),
  inline: z
    .object({ columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))) })
    .optional(),
  max_rows: z.number().int().min(1).max(200).optional().describe('Rows to show (default 25)'),
});

export const DashboardSpec = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  kpis: z.array(KpiSpec).max(8).optional(),
  charts: z.array(ChartSpec).max(8).optional(),
  tables: z.array(TableSpec).max(4).optional(),
  insights: z.array(z.string()).max(8).optional().describe('Short findings, one sentence each, based only on data you have seen'),
});

export const SlideSpec = z.object({
  title: z.string(),
  bullets: z.array(z.string()).max(7).optional().describe('Short bullet points'),
  kpis: z.array(KpiSpec).max(4).optional(),
  chart: ChartSpec.optional(),
  table: TableSpec.optional(),
  notes: z.string().optional().describe('Speaker notes'),
});

export const PresentationSpec = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  slides: z.array(SlideSpec).min(1).max(15),
});

export const ExcelSpec = z.object({
  title: z.string().describe('Workbook title, also used for the file name'),
  sheets: z
    .array(
      z.object({
        name: z.string().max(31),
        query: QueryRef.optional(),
        columns: z.array(z.string()).optional(),
        inline: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))) }).optional(),
      }),
    )
    .min(1)
    .max(10),
});

export type QueryRefT = z.infer<typeof QueryRef>;
export type KpiSpecT = z.infer<typeof KpiSpec>;
export type ChartSpecT = z.infer<typeof ChartSpec>;
export type TableSpecT = z.infer<typeof TableSpec>;
export type DashboardSpecT = z.infer<typeof DashboardSpec>;
export type PresentationSpecT = z.infer<typeof PresentationSpec>;
export type ExcelSpecT = z.infer<typeof ExcelSpec>;

// ── resolved shapes (what the renderers draw) ───────────────────────────────
export type Cell = string | number | null;
export interface ResolvedKpi { label: string; display: string; unit?: string; note?: string; status?: string; source?: string }
export interface ResolvedChart {
  title: string; type: ChartSpecT['type']; labels: string[]; datasets: { label: string; data: (number | null)[] }[];
  yLabel?: string; targetLine?: number; targetLabel?: string; note?: string; source?: string; foldedSeries?: number;
}
export interface ResolvedTable { title: string; columns: string[]; rows: Cell[][]; totalRows: number; source?: string }

export class ArtifactError extends Error {}

// ── resolver ────────────────────────────────────────────────────────────────
export interface ToolRows { columns: string[]; rows: Record<string, unknown>[] }
export type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolRows>;

const MAX_SERIES = 8;
const MAX_SLICES = 7;

export class DataResolver {
  private cache = new Map<string, Promise<ToolRows>>();
  readonly calls: { tool: string; arguments: Record<string, unknown>; rows: number }[] = [];
  private readonly callTool: CallTool;

  constructor(callTool: CallTool) {
    this.callTool = callTool;
  }

  rows(q: QueryRefT): Promise<ToolRows> {
    const args = q.arguments ?? {};
    const key = `${q.tool}:${JSON.stringify(args)}`;
    let p = this.cache.get(key);
    if (!p) {
      p = this.callTool(q.tool, args).then((r) => {
        this.calls.push({ tool: q.tool, arguments: args, rows: r.rows.length });
        return r;
      });
      this.cache.set(key, p);
    }
    return p;
  }

  /** The data snapshot time, read through MCP like everything else (not listed as a source). */
  async asOf(): Promise<string | null> {
    try {
      const r = await this.callTool('run_sql', { sql: 'SELECT as_of FROM fab_meta' });
      return r.rows[0] ? String(r.rows[0].as_of) : null;
    } catch {
      return null;
    }
  }

  async kpi(k: KpiSpecT): Promise<ResolvedKpi> {
    let raw: unknown = k.value;
    let source: string | undefined;
    if (k.query) {
      if (!k.column) throw new ArtifactError(`KPI "${k.label}": "column" is required with "query".`);
      const r = await this.rows(k.query);
      requireColumns(`KPI "${k.label}"`, k.query, r, [k.column]);
      const row = r.rows[k.row ?? 0];
      if (!row) throw new ArtifactError(`KPI "${k.label}": ${k.query.tool} returned ${r.rows.length} rows, no row ${k.row ?? 0}.`);
      raw = row[k.column];
      source = describeQuery(k.query);
    } else if (raw === undefined) {
      throw new ArtifactError(`KPI "${k.label}": give either "query" + "column" or a fixed "value".`);
    }
    return { label: k.label, display: formatValue(raw, k.format), unit: k.unit, note: k.note, status: k.status, source };
  }

  async chart(c: ChartSpecT): Promise<ResolvedChart> {
    const base = { title: c.title, type: c.type, yLabel: c.y_label, targetLine: c.target_line, targetLabel: c.target_label, note: c.note };
    if (c.inline && !c.query) return { ...base, labels: c.inline.labels, datasets: c.inline.datasets };
    if (!c.query) throw new ArtifactError(`Chart "${c.title}": give "query" (+ x, y) or "inline" data.`);
    if (!c.x || !c.y?.length) throw new ArtifactError(`Chart "${c.title}": "x" and at least one "y" column are required with "query".`);
    const r = await this.rows(c.query);
    requireColumns(`Chart "${c.title}"`, c.query, r, [c.x, ...c.y, ...(c.series ? [c.series] : [])]);
    let labels: string[];
    let datasets: { label: string; data: (number | null)[] }[];
    if (c.series) {
      if (c.y.length !== 1) throw new ArtifactError(`Chart "${c.title}": with "series", "y" must have exactly one column.`);
      labels = unique(r.rows.map((row) => String(row[c.x!])));
      const names = unique(r.rows.map((row) => String(row[c.series!])));
      datasets = names.map((name) => ({
        label: name,
        data: labels.map((l) => {
          const hit = r.rows.find((row) => String(row[c.x!]) === l && String(row[c.series!]) === name);
          return hit ? toNumber(hit[c.y![0]!]) : null;
        }),
      }));
    } else {
      labels = r.rows.map((row) => String(row[c.x!]));
      datasets = c.y.map((col) => ({ label: c.labels?.[col] ?? humanize(col), data: r.rows.map((row) => toNumber(row[col])) }));
    }
    let foldedSeries: number | undefined;
    if (c.type === 'pie' || c.type === 'doughnut') {
      // One series; past MAX_SLICES the smallest slices fold into "Other".
      const values = datasets[0]!.data.map((v) => v ?? 0);
      if (labels.length > MAX_SLICES) {
        const order = values.map((v, i) => i).sort((a, b) => values[b]! - values[a]!);
        const keep = order.slice(0, MAX_SLICES - 1);
        const other = order.slice(MAX_SLICES - 1).reduce((s, i) => s + values[i]!, 0);
        labels = [...keep.map((i) => labels[i]!), 'Other'];
        datasets = [{ label: datasets[0]!.label, data: [...keep.map((i) => values[i]!), other] }];
        foldedSeries = order.length - keep.length;
      }
    } else if (datasets.length > MAX_SERIES) {
      // Never generate a 9th colour: fold the rest into "Other".
      const rest = datasets.slice(MAX_SERIES - 1);
      const other = labels.map((_, i) => rest.reduce((s, d) => s + (d.data[i] ?? 0), 0));
      foldedSeries = rest.length;
      datasets = [...datasets.slice(0, MAX_SERIES - 1), { label: 'Other', data: other }];
    }
    return { ...base, labels, datasets, source: describeQuery(c.query), foldedSeries };
  }

  async table(t: TableSpecT): Promise<ResolvedTable> {
    const max = t.max_rows ?? 25;
    const header = (c: string) => t.labels?.[c] ?? humanize(c);
    if (t.inline && !t.query) {
      return { title: t.title, columns: t.inline.columns.map(header), rows: t.inline.rows.slice(0, max), totalRows: t.inline.rows.length };
    }
    if (!t.query) throw new ArtifactError(`Table "${t.title}": give "query" or "inline" rows.`);
    const r = await this.rows(t.query);
    const columns = t.columns?.length ? t.columns : r.columns;
    requireColumns(`Table "${t.title}"`, t.query, r, columns);
    const rows = r.rows.slice(0, max).map((row) => columns.map((c) => toCell(row[c])));
    return { title: t.title, columns: columns.map(header), rows, totalRows: r.rows.length, source: describeQuery(t.query) };
  }

  async sheet(s: ExcelSpecT['sheets'][number]): Promise<{ name: string; columns: string[]; rows: Cell[][]; source?: string }> {
    if (s.inline && !s.query) return { name: s.name, columns: s.inline.columns, rows: s.inline.rows };
    if (!s.query) throw new ArtifactError(`Sheet "${s.name}": give "query" or "inline" rows.`);
    const r = await this.rows(s.query);
    const columns = s.columns?.length ? s.columns : r.columns;
    requireColumns(`Sheet "${s.name}"`, s.query, r, columns);
    return { name: s.name, columns, rows: r.rows.map((row) => columns.map((c) => toCell(row[c]))), source: describeQuery(s.query) };
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────
function requireColumns(what: string, q: QueryRefT, r: ToolRows, cols: string[]) {
  const have = r.columns.length ? r.columns : Object.keys(r.rows[0] ?? {});
  const missing = cols.filter((c) => !have.includes(c));
  if (missing.length) {
    throw new ArtifactError(`${what}: column(s) ${missing.map((m) => `"${m}"`).join(', ')} not in the result of ${q.tool}. Available columns: ${have.join(', ') || '(none — no rows)'}.`);
  }
}

export function describeQuery(q: QueryRefT): string {
  const args = q.arguments && Object.keys(q.arguments).length ? JSON.stringify(q.arguments) : '';
  return `${q.tool}${args ? ' ' + args : ''}`;
}

const unique = (xs: string[]) => [...new Set(xs)];

const WORDS: Record<string, string> = { pct: '%', id: 'ID', wip: 'WIP', qty: 'qty', avg: 'avg', max: 'max', min: 'min', '24h': '(24 h)', '7d': '(7 d)' };
/** "probe_yield_7d_pct" -> "Probe yield (7 d) %", "lot_id" -> "Lot ID". */
export function humanize(col: string): string {
  if (!/_/.test(col) && col !== col.toLowerCase()) return col;
  const words = col.split('_').filter(Boolean).map((w) => WORDS[w.toLowerCase()] ?? w.toLowerCase());
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function toNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function toCell(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'bigint') return Number(v);
  return JSON.stringify(v);
}

export function formatValue(v: unknown, format: z.infer<typeof Format> = 'auto'): string {
  if (v === null || v === undefined || v === '') return '—';
  const n = typeof v === 'number' ? v : Number(v);
  if (format === 'text' || !Number.isFinite(n)) return String(v);
  const fixed = (d: number) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  switch (format) {
    case 'integer': return fixed(0);
    case 'decimal1': return fixed(1);
    case 'decimal2': return fixed(2);
    case 'percent': return `${fixed(1)}%`;
    case 'hours': return `${fixed(1)} h`;
    default: return Number.isInteger(n) ? fixed(0) : fixed(Math.abs(n) >= 100 ? 0 : 1);
  }
}

/** JSON schema for a tool input, from a zod schema (input side, so defaults stay optional). */
export function toolInputSchema(schema: z.ZodType): { type: 'object'; properties?: Record<string, unknown>; required?: string[] } {
  const js = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  delete js.$schema;
  return js as { type: 'object' };
}
