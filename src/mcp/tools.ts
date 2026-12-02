// The MCP server's tools. Curated tools hold fixed, parameterised SQL (like the
// FabOrchestrator on-the-fly MCP manifests); run_sql allows ad-hoc read-only
// SELECTs for anything the curated tools don't cover. Every tool returns
// { columns, rowCount, capped, rows } so results look the same to the agent.

import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { TABLES } from '../db/schema.ts';
import { assertReadOnlySql, ToolError } from './guard.ts';

type Json = Record<string, unknown>;

export interface JsonSchemaProp {
  type: 'string' | 'integer' | 'number' | 'boolean';
  description: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  default?: unknown;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, JsonSchemaProp>; required?: string[]; additionalProperties: false };
  run: (db: DatabaseSync, args: Json) => ToolOutput;
}

export interface ToolOutput {
  columns: string[];
  rowCount: number;
  capped: boolean;
  rows: Json[];
  [extra: string]: unknown;
}

const DEFAULT_ROW_CAP = 500;

/** Runs a query and returns at most `cap` rows without materialising the rest. */
export function query(db: DatabaseSync, sql: string, params: Record<string, SQLInputValue> = {}, cap = DEFAULT_ROW_CAP): ToolOutput {
  const stmt = db.prepare(sql);
  const rows: Json[] = [];
  let capped = false;
  for (const row of stmt.iterate(params)) {
    if (rows.length >= cap) {
      capped = true;
      break;
    }
    rows.push({ ...(row as Json) });
  }
  const columns = stmt.columns().map((c) => c.name);
  return { columns, rowCount: rows.length, capped, rows };
}

const NOW = `m AS (SELECT as_of AS now FROM fab_meta)`;
// Overlap (in hours) of an equipment_events row with the window [m.since, m.now].
const OVERLAP_HOURS = `(julianday(MIN(COALESCE(e.end_time, m.now), m.now)) - julianday(MAX(e.start_time, m.since))) * 24`;

const str = (description: string, extra: Partial<JsonSchemaProp> = {}): JsonSchemaProp => ({ type: 'string', description, ...extra });
const int = (description: string, min: number, max: number, dflt: number): JsonSchemaProp => ({ type: 'integer', description, minimum: min, maximum: max, default: dflt });
const AREAS = ['WET', 'DIFF', 'LITHO', 'ETCH', 'IMPLANT', 'CVD', 'CMP', 'METRO', 'TEST'];
const schema = (properties: Record<string, JsonSchemaProp>, required: string[] = []): ToolDef['inputSchema'] =>
  ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const opt = (v: unknown): SQLInputValue => (v === undefined || v === '' ? null : (v as SQLInputValue));

export const TOOLS: ToolDef[] = [
  {
    name: 'describe_schema',
    title: 'Describe the fab database',
    description:
      'Lists every table and column in the fab MES database with what each one means, plus row counts. Call this before writing run_sql. ' +
      'Times are UTC text; "now" is fab_meta.as_of.',
    inputSchema: schema({}),
    run: (db) => {
      const tables = TABLES.map((t) => {
        const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${t.name}`).get() as { n: number }).n;
        return { table: t.name, row_count: n, description: t.description };
      });
      const rows = TABLES.flatMap((t) => t.columns.map((c) => ({ table: t.name, column: c.name, type: c.type, description: c.description })));
      return { columns: ['table', 'column', 'type', 'description'], rowCount: rows.length, capped: false, rows, tables };
    },
  },
  {
    name: 'get_fab_overview',
    title: 'Fab overview KPIs',
    description:
      'One row of headline KPIs as of the data snapshot: WIP lots and wafers, lots on hold, past-due WIP, wafer outs (24 h and 7 days), ' +
      '7-day probe yield, average cycle time of lots finished in the last 7 days, and tools down now.',
    inputSchema: schema({}),
    run: (db) =>
      query(db, `WITH ${NOW}
        SELECT m.now AS as_of,
          (SELECT COUNT(*) FROM lots WHERE status IN ('Active','OnHold')) AS wip_lots,
          (SELECT COALESCE(SUM(wafer_qty),0) FROM lots WHERE status IN ('Active','OnHold')) AS wip_wafers,
          (SELECT COUNT(*) FROM lots WHERE status = 'OnHold') AS lots_on_hold,
          (SELECT COUNT(*) FROM lots WHERE status IN ('Active','OnHold') AND due_time < m.now) AS wip_lots_past_due,
          (SELECT COALESCE(SUM(wafer_qty),0) FROM lots WHERE completed_time > datetime(m.now,'-1 day')) AS wafer_outs_24h,
          (SELECT COALESCE(SUM(wafer_qty),0) FROM lots WHERE completed_time > datetime(m.now,'-7 days')) AS wafer_outs_7d,
          (SELECT ROUND(SUM(good_die)*100.0/SUM(total_die),2) FROM yield_results WHERE test_time > datetime(m.now,'-7 days')) AS probe_yield_7d_pct,
          (SELECT ROUND(AVG((julianday(completed_time)-julianday(start_time))*24),1) FROM lots WHERE completed_time > datetime(m.now,'-7 days')) AS avg_cycle_time_hours_7d,
          (SELECT COUNT(*) FROM equipment WHERE current_state LIKE 'Down%') AS tools_down_now,
          (SELECT COUNT(*) FROM equipment) AS tools_total
        FROM m`),
  },
  {
    name: 'get_wip_by_step',
    title: 'WIP by route step',
    description:
      'Work in progress (Active + OnHold lots) at every step of the route, in route order: lots, wafers, lots on hold, lots being processed, ' +
      'and average / max hours the lots have been waiting at the step. Use it to find bottlenecks.',
    inputSchema: schema({
      area: str('Only steps in this fab area', { enum: AREAS }),
      product_id: str('Only lots of this product, e.g. MCU-40LP'),
    }),
    run: (db, a) =>
      query(db, `WITH ${NOW}
        SELECT s.sequence, s.step_id, s.step_name, s.area,
          COUNT(l.lot_id) AS lots, COALESCE(SUM(l.wafer_qty),0) AS wafers,
          SUM(CASE WHEN l.status='OnHold' THEN 1 ELSE 0 END) AS lots_on_hold,
          SUM(CASE WHEN l.current_equipment_id IS NOT NULL THEN 1 ELSE 0 END) AS lots_processing,
          ROUND(AVG((julianday(m.now)-julianday(l.step_arrival_time))*24),1) AS avg_hours_at_step,
          ROUND(MAX((julianday(m.now)-julianday(l.step_arrival_time))*24),1) AS max_hours_at_step
        FROM steps s CROSS JOIN m
        LEFT JOIN lots l ON l.current_step_id = s.step_id AND l.status IN ('Active','OnHold')
          AND (:product_id IS NULL OR l.product_id = :product_id)
        WHERE (:area IS NULL OR s.area = :area)
        GROUP BY s.step_id ORDER BY s.sequence`, { area: opt(a.area), product_id: opt(a.product_id) }),
  },
  {
    name: 'get_wip_lots',
    title: 'WIP lot list',
    description:
      'Lists lots in WIP with product, priority, status, current step and tool, hours at the step, age, due time and whether they are past due. ' +
      'Filter by step, area, product or status.',
    inputSchema: schema({
      step_id: str('Only lots at this step, e.g. S070'),
      area: str('Only lots at steps in this area', { enum: AREAS }),
      product_id: str('Only this product'),
      status: str('Active, OnHold or all (default all WIP)', { enum: ['Active', 'OnHold', 'all'], default: 'all' }),
      past_due_only: { type: 'boolean', description: 'Only lots past their due time', default: false },
    }),
    run: (db, a) =>
      query(db, `WITH ${NOW}
        SELECT l.lot_id, l.product_id, l.priority, l.status, l.wafer_qty, l.current_step_id AS step_id, s.step_name, s.area,
          l.current_equipment_id AS processing_on,
          ROUND((julianday(m.now)-julianday(l.step_arrival_time))*24,1) AS hours_at_step,
          ROUND((julianday(m.now)-julianday(l.start_time))*24,1) AS lot_age_hours,
          l.start_time, l.due_time, CASE WHEN l.due_time < m.now THEN 1 ELSE 0 END AS past_due
        FROM lots l JOIN steps s ON s.step_id = l.current_step_id CROSS JOIN m
        WHERE l.status IN ('Active','OnHold')
          AND (:step_id IS NULL OR l.current_step_id = :step_id)
          AND (:area IS NULL OR s.area = :area)
          AND (:product_id IS NULL OR l.product_id = :product_id)
          AND (:status = 'all' OR l.status = :status)
          AND (:past_due_only = 0 OR l.due_time < m.now)
        ORDER BY s.sequence, hours_at_step DESC`, {
        step_id: opt(a.step_id), area: opt(a.area), product_id: opt(a.product_id),
        status: (a.status as string) ?? 'all', past_due_only: a.past_due_only ? 1 : 0,
      }),
  },
  {
    name: 'get_lot_details',
    title: 'Lot details and history',
    description: 'Everything about one lot: its current record, every transaction (MoveIn/MoveOut/Hold/Release/Scrap) in order, its holds, defect inspections and probe yield.',
    inputSchema: schema({ lot_id: str('Lot id, e.g. L26150') }, ['lot_id']),
    run: (db, a) => {
      const lot = db.prepare('SELECT * FROM lots WHERE lot_id = ?').get(String(a.lot_id));
      if (!lot) throw new ToolError(`No lot with id ${String(a.lot_id)}. Lot ids look like L26150.`);
      const history = query(db, `SELECT h.txn_time, h.txn_type, h.step_id, s.step_name, h.equipment_id, h.wafer_qty, h.operator
        FROM lot_history h JOIN steps s ON s.step_id = h.step_id WHERE h.lot_id = :lot ORDER BY h.txn_time, h.txn_id`, { lot: String(a.lot_id) }, 1000);
      const holds = db.prepare('SELECT * FROM holds WHERE lot_id = ? ORDER BY hold_time').all(String(a.lot_id));
      const defects = db.prepare('SELECT step_id, equipment_id, inspect_time, defect_type, defect_count FROM defect_inspections WHERE lot_id = ? ORDER BY inspect_time').all(String(a.lot_id));
      const yieldResult = db.prepare('SELECT * FROM yield_results WHERE lot_id = ?').get(String(a.lot_id)) ?? null;
      return { ...history, lot, holds, defects, yield: yieldResult };
    },
  },
  {
    name: 'get_equipment_status',
    title: 'Equipment status and utilization',
    description:
      'Per tool: current state and how long it has been in it, plus over the last N days: utilization % (Productive time), availability % (not Down), ' +
      'and scheduled / unscheduled down hours.',
    inputSchema: schema({
      area: str('Only tools in this fab area', { enum: AREAS }),
      days: int('Look-back window in days', 1, 30, 7),
    }),
    run: (db, a) => {
      const days = Number(a.days ?? 7);
      return query(db, `WITH m AS (SELECT as_of AS now, datetime(as_of, '-' || :days || ' days') AS since FROM fab_meta),
        ev AS (SELECT e.equipment_id, e.state, ${OVERLAP_HOURS} AS hrs FROM equipment_events e, m WHERE COALESCE(e.end_time, m.now) > m.since)
        SELECT q.equipment_id, q.equipment_name, q.area, q.equipment_type, q.current_state, q.state_since,
          ROUND((julianday(m.now)-julianday(q.state_since))*24,1) AS hours_in_state,
          ROUND(100.0*SUM(CASE WHEN ev.state='Productive' THEN ev.hrs ELSE 0 END)/(:days*24),1) AS utilization_pct,
          ROUND(100.0*SUM(CASE WHEN ev.state NOT LIKE 'Down%' THEN ev.hrs ELSE 0 END)/(:days*24),1) AS availability_pct,
          ROUND(SUM(CASE WHEN ev.state='Down-Unscheduled' THEN ev.hrs ELSE 0 END),1) AS unscheduled_down_hours,
          ROUND(SUM(CASE WHEN ev.state='Down-Scheduled' THEN ev.hrs ELSE 0 END),1) AS scheduled_down_hours
        FROM equipment q CROSS JOIN m LEFT JOIN ev ON ev.equipment_id = q.equipment_id
        WHERE (:area IS NULL OR q.area = :area)
        GROUP BY q.equipment_id ORDER BY q.area, q.equipment_id`, { days, area: opt(a.area) });
    },
  },
  {
    name: 'get_downtime_pareto',
    title: 'Downtime Pareto',
    description:
      'Down hours over the last N days, largest first, grouped by reason, tool, area or state. Down = Down-Scheduled + Down-Unscheduled ' +
      '(set unscheduled_only for breakdowns only).',
    inputSchema: schema({
      days: int('Look-back window in days', 1, 30, 7),
      group_by: str('What to group by', { enum: ['reason', 'equipment', 'area', 'state'], default: 'reason' }),
      area: str('Only tools in this fab area', { enum: AREAS }),
      equipment_id: str('Only this tool, e.g. ETC03'),
      unscheduled_only: { type: 'boolean', description: 'Only unscheduled downtime (breakdowns)', default: false },
    }),
    run: (db, a) => {
      const groupCol = ({ reason: 'ev.reason', equipment: 'ev.equipment_id', area: 'q.area', state: 'ev.state' } as Record<string, string>)[String(a.group_by ?? 'reason')]!;
      return query(db, `WITH m AS (SELECT as_of AS now, datetime(as_of, '-' || :days || ' days') AS since FROM fab_meta),
        ev AS (SELECT e.equipment_id, e.state, e.reason, ${OVERLAP_HOURS} AS hrs FROM equipment_events e, m WHERE COALESCE(e.end_time, m.now) > m.since)
        SELECT ${groupCol} AS ${String(a.group_by ?? 'reason')}, ROUND(SUM(ev.hrs),1) AS down_hours, COUNT(*) AS events
        FROM ev JOIN equipment q ON q.equipment_id = ev.equipment_id
        WHERE ev.state LIKE 'Down%' AND (:unscheduled = 0 OR ev.state = 'Down-Unscheduled')
          AND (:area IS NULL OR q.area = :area) AND (:equipment_id IS NULL OR ev.equipment_id = :equipment_id)
        GROUP BY ${groupCol} ORDER BY down_hours DESC`,
      { days: Number(a.days ?? 7), area: opt(a.area), equipment_id: opt(a.equipment_id), unscheduled: a.unscheduled_only ? 1 : 0 });
    },
  },
  {
    name: 'get_yield_trend',
    title: 'Probe yield trend',
    description:
      'Final probe yield (die-weighted: good die / total die) over the last N days, grouped by day, ISO week or product, with lots tested ' +
      'and the worst lot. Grouped by product it also returns the product target.',
    inputSchema: schema({
      days: int('Look-back window in days', 1, 30, 30),
      group_by: str('Group by day, week or product', { enum: ['day', 'week', 'product'], default: 'day' }),
      product_id: str('Only this product'),
    }),
    run: (db, a) => {
      const g = String(a.group_by ?? 'day');
      const key = g === 'week' ? `strftime('%Y-W%W', y.test_time)` : g === 'product' ? 'y.product_id' : 'date(y.test_time)';
      const alias = g === 'week' ? 'week' : g === 'product' ? 'product_id' : 'day';
      return query(db, `WITH ${NOW}
        SELECT ${key} AS ${alias}, COUNT(*) AS lots_tested, SUM(y.wafers_tested) AS wafers_tested,
          ROUND(SUM(y.good_die)*100.0/SUM(y.total_die),2) AS yield_pct, ROUND(MIN(y.yield_pct),2) AS worst_lot_yield_pct
          ${g === 'product' ? ', MAX(p.target_yield_pct) AS target_yield_pct' : ''}
        FROM yield_results y JOIN products p ON p.product_id = y.product_id CROSS JOIN m
        WHERE y.test_time > datetime(m.now, '-' || :days || ' days') AND (:product_id IS NULL OR y.product_id = :product_id)
        GROUP BY ${key} ORDER BY ${g === 'product' ? 'yield_pct' : key}`, { days: Number(a.days ?? 30), product_id: opt(a.product_id) });
    },
  },
  {
    name: 'get_throughput',
    title: 'Daily throughput',
    description:
      'Per day for the last N days: wafer starts, wafer outs (lots finishing the route), lot moves and wafer moves (MoveOut transactions). ' +
      'The last day is partial (it ends at the snapshot time).',
    inputSchema: schema({ days: int('Number of days', 1, 30, 14) }),
    run: (db, a) =>
      query(db, `WITH RECURSIVE ${NOW},
        d(day) AS (SELECT date((SELECT now FROM m), '-' || (:days - 1) || ' days') UNION ALL SELECT date(day, '+1 day') FROM d WHERE day < date((SELECT now FROM m)))
        SELECT day,
          (SELECT COALESCE(SUM(start_qty),0) FROM lots WHERE date(start_time) = day) AS wafer_starts,
          (SELECT COALESCE(SUM(wafer_qty),0) FROM lots WHERE date(completed_time) = day) AS wafer_outs,
          (SELECT COUNT(*) FROM lot_history WHERE txn_type = 'MoveOut' AND date(txn_time) = day) AS lot_moves,
          (SELECT COALESCE(SUM(wafer_qty),0) FROM lot_history WHERE txn_type = 'MoveOut' AND date(txn_time) = day) AS wafer_moves
        FROM d ORDER BY day`, { days: Number(a.days ?? 14) }),
  },
  {
    name: 'get_holds',
    title: 'Lot holds',
    description:
      'Lot holds with lot, product, priority, step, reason, who placed it, when, and hours on hold (to now for open holds). ' +
      'status=open (default) lists every open hold; released/all look back N days.',
    inputSchema: schema({
      status: str('open, released or all', { enum: ['open', 'released', 'all'], default: 'open' }),
      days: int('Look-back window in days for released/all', 1, 30, 7),
      reason: str('Only this hold reason, e.g. SPC Violation'),
    }),
    run: (db, a) =>
      query(db, `WITH ${NOW}
        SELECT h.hold_id, h.lot_id, l.product_id, l.priority, h.step_id, s.step_name, s.area, h.hold_reason,
          h.hold_time, h.release_time, CASE WHEN h.release_time IS NULL THEN 'open' ELSE 'released' END AS hold_status,
          ROUND((julianday(COALESCE(h.release_time, m.now)) - julianday(h.hold_time))*24,1) AS hold_hours, h.held_by, h.comment
        FROM holds h JOIN lots l ON l.lot_id = h.lot_id JOIN steps s ON s.step_id = h.step_id CROSS JOIN m
        WHERE (CASE :status WHEN 'open' THEN h.release_time IS NULL
                            WHEN 'released' THEN h.release_time IS NOT NULL AND h.hold_time > datetime(m.now, '-' || :days || ' days')
                            ELSE (h.release_time IS NULL OR h.hold_time > datetime(m.now, '-' || :days || ' days')) END)
          AND (:reason IS NULL OR h.hold_reason = :reason)
        ORDER BY h.hold_time DESC`, { status: String(a.status ?? 'open'), days: Number(a.days ?? 7), reason: opt(a.reason) }),
  },
  {
    name: 'get_defects',
    title: 'Defect inspection summary',
    description:
      'In-line defect inspections over the last N days, grouped by defect type, tool, step or day: total defects, inspections, ' +
      'and average defects per inspection.',
    inputSchema: schema({
      days: int('Look-back window in days', 1, 30, 14),
      group_by: str('Group by defect_type, equipment, step or day', { enum: ['defect_type', 'equipment', 'step', 'day'], default: 'defect_type' }),
      defect_type: str('Only this defect type', { enum: ['Particle', 'Scratch', 'Pattern', 'Residue', 'Void'] }),
      equipment_id: str('Only inspections of lots processed on this tool'),
    }),
    run: (db, a) => {
      const g = String(a.group_by ?? 'defect_type');
      const key = ({ defect_type: 'd.defect_type', equipment: 'd.equipment_id', step: 'd.step_id', day: 'date(d.inspect_time)' } as Record<string, string>)[g]!;
      return query(db, `WITH ${NOW}
        SELECT ${key} AS ${g}, SUM(d.defect_count) AS total_defects, COUNT(*) AS inspections,
          ROUND(AVG(d.defect_count),1) AS avg_defects_per_inspection
        FROM defect_inspections d CROSS JOIN m
        WHERE d.inspect_time > datetime(m.now, '-' || :days || ' days')
          AND (:defect_type IS NULL OR d.defect_type = :defect_type) AND (:equipment_id IS NULL OR d.equipment_id = :equipment_id)
        GROUP BY ${key} ORDER BY ${g === 'day' ? key : 'total_defects DESC'}`,
      { days: Number(a.days ?? 14), defect_type: opt(a.defect_type), equipment_id: opt(a.equipment_id) });
    },
  },
  {
    name: 'run_sql',
    title: 'Run a read-only SQL query',
    description:
      'Runs ONE read-only SQLite SELECT (or WITH ... SELECT) against the fab database and returns the rows. Use only when no other tool fits; ' +
      'call describe_schema first. Use (SELECT as_of FROM fab_meta) as the current time, never datetime(\'now\'). Times are UTC text.',
    inputSchema: schema({
      sql: str('A single SQLite SELECT statement'),
      max_rows: int('Maximum rows to return', 1, 1000, 200),
    }, ['sql']),
    run: (db, a) => {
      const sql = assertReadOnlySql(String(a.sql ?? ''));
      try {
        return query(db, sql, {}, Number(a.max_rows ?? 200));
      } catch (err) {
        throw new ToolError(`SQLite error: ${(err as Error).message}`);
      }
    },
  },
];

/** Checks arguments against a tool's schema, applies defaults, and returns the cleaned arguments. */
export function validateArgs(tool: ToolDef, raw: unknown): Json {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) throw new ToolError('arguments must be an object');
  const input = (raw ?? {}) as Json;
  const props = tool.inputSchema.properties;
  const out: Json = {};
  for (const key of Object.keys(input)) if (!(key in props)) throw new ToolError(`Unknown argument "${key}". Allowed: ${Object.keys(props).join(', ') || 'none'}.`);
  for (const [key, p] of Object.entries(props)) {
    let v = input[key];
    if (v === undefined || v === null || v === '') {
      if (tool.inputSchema.required?.includes(key)) throw new ToolError(`Missing required argument "${key}".`);
      if (p.default !== undefined) out[key] = p.default;
      continue;
    }
    if (p.type === 'integer' || p.type === 'number') {
      if (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) v = Number(v);
      if (typeof v !== 'number' || (p.type === 'integer' && !Number.isInteger(v))) throw new ToolError(`"${key}" must be ${p.type === 'integer' ? 'an integer' : 'a number'}.`);
      if (p.minimum !== undefined && v < p.minimum) throw new ToolError(`"${key}" must be at least ${p.minimum}.`);
      if (p.maximum !== undefined && v > p.maximum) throw new ToolError(`"${key}" must be at most ${p.maximum}.`);
    } else if (p.type === 'boolean') {
      if (v === 'true' || v === 'false') v = v === 'true';
      if (typeof v !== 'boolean') throw new ToolError(`"${key}" must be true or false.`);
    } else {
      if (typeof v !== 'string') throw new ToolError(`"${key}" must be a string.`);
      if (p.enum && !p.enum.includes(v)) throw new ToolError(`"${key}" must be one of: ${p.enum.join(', ')}.`);
    }
    out[key] = v;
  }
  return out;
}
