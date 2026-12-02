// Builds data/fab.db: 30 days of SYNTHETIC wafer-fab data shaped like Opcenter MES
// data (products, route steps, tools, lots, transactions, holds, tool states,
// probe yield, defect inspections). Deterministic: the same seed gives the same
// fab; timestamps are anchored to the hour the seed runs, so "last 7 days" always
// has data. Re-run `npm run seed` to refresh the anchor.
//
// Built-in stories the agent can find:
//   - ETC03 (Plasma Etcher) caused a particle excursion ~6-9 days ago: lots it
//     etched show high Particle defects, extra holds and a probe-yield dip a few
//     days later; it ended with an unscheduled "Chamber Leak" repair.
//   - SCN02 (DUV Scanner) has been down (Laser Fault) for the last 14 hours, so
//     WIP is piling up at the litho steps.
//   - FUR03 is in preventive maintenance now; CMP02 is on an engineering qual.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DDL } from './schema.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const DB_PATH = resolve(here, '../../data/fab.db');

const H = 3_600_000;
const DAY = 24 * H;
const AS_OF = Math.floor(Date.now() / H) * H; // now, rounded down to the hour
const WINDOW_START = AS_OF - 30 * DAY;

// ── deterministic random ────────────────────────────────────────────────────
let seedState = 20261201;
function rand(): number {
  seedState = (seedState + 0x6d2b79f5) | 0;
  let t = seedState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
const chance = (p: number) => rand() < p;
function normal(mean: number, sd: number): number {
  const u = Math.max(rand(), 1e-9);
  const v = rand();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
function pick<T>(items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)]!;
}
function pickWeighted<T>(items: readonly { item: T; w: number }[]): T {
  const total = items.reduce((s, i) => s + i.w, 0);
  let r = rand() * total;
  for (const i of items) {
    r -= i.w;
    if (r <= 0) return i.item;
  }
  return items[items.length - 1]!.item;
}
function poisson(mean: number): number {
  // Knuth for small means, normal approximation above that.
  if (mean > 30) return Math.max(0, Math.round(normal(mean, Math.sqrt(mean))));
  const l = Math.exp(-mean);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rand();
  } while (p > l);
  return k - 1;
}
const ts = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const hours = (ms: number) => Math.round((ms / H) * 100) / 100;

// ── master data ─────────────────────────────────────────────────────────────
const PRODUCTS = [
  { id: 'MCU-40LP', name: '40nm Low-Power Microcontroller', tech: '40nm LP', customer: 'Nordwave Systems', die: 3800, target: 90, w: 0.35 },
  { id: 'PMIC-180', name: '180nm Power Management IC', tech: '180nm BCD', customer: 'Voltera Power', die: 1450, target: 94, w: 0.2 },
  { id: 'SENSOR-90', name: '90nm Image Sensor', tech: '90nm CIS', customer: 'Optisense', die: 2200, target: 92, w: 0.18 },
  { id: 'RF-65', name: '65nm RF Transceiver', tech: '65nm RF', customer: 'Skylink RF', die: 2900, target: 89, w: 0.15 },
  { id: 'DRV-130', name: '130nm Display Driver', tech: '130nm HV', customer: 'Lumen Display', die: 1900, target: 93, w: 0.12 },
] as const;

const STEPS = [
  { id: 'S010', name: 'Pre-Clean', area: 'WET', hours: 1.0 },
  { id: 'S020', name: 'Field Oxidation', area: 'DIFF', hours: 6.0 },
  { id: 'S030', name: 'Active Litho', area: 'LITHO', hours: 1.5 },
  { id: 'S040', name: 'Active Etch', area: 'ETCH', hours: 2.0 },
  { id: 'S050', name: 'Well Implant', area: 'IMPLANT', hours: 1.5 },
  { id: 'S060', name: 'Anneal', area: 'DIFF', hours: 4.0 },
  { id: 'S070', name: 'Gate Litho', area: 'LITHO', hours: 1.5 },
  { id: 'S080', name: 'Gate Etch', area: 'ETCH', hours: 2.0 },
  { id: 'S090', name: 'Gate CD Measure', area: 'METRO', hours: 0.5 },
  { id: 'S100', name: 'Spacer Deposition', area: 'CVD', hours: 3.0 },
  { id: 'S110', name: 'Contact Litho', area: 'LITHO', hours: 1.5 },
  { id: 'S120', name: 'Contact Etch', area: 'ETCH', hours: 2.0 },
  { id: 'S130', name: 'Metal Deposition', area: 'CVD', hours: 3.0 },
  { id: 'S140', name: 'Metal CMP', area: 'CMP', hours: 2.0 },
  { id: 'S150', name: 'Final Inspection', area: 'METRO', hours: 0.5 },
  { id: 'S160', name: 'Wafer Probe', area: 'TEST', hours: 4.0 },
] as const;
type Step = (typeof STEPS)[number];

const AREA_TOOLS: Record<string, { prefix: string; count: number; type: string }> = {
  WET: { prefix: 'WET', count: 2, type: 'Wet Bench' },
  DIFF: { prefix: 'FUR', count: 4, type: 'Vertical Furnace' },
  LITHO: { prefix: 'SCN', count: 4, type: 'DUV Scanner' },
  ETCH: { prefix: 'ETC', count: 5, type: 'Plasma Etcher' },
  IMPLANT: { prefix: 'IMP', count: 2, type: 'Ion Implanter' },
  CVD: { prefix: 'CVD', count: 3, type: 'CVD Chamber' },
  CMP: { prefix: 'CMP', count: 2, type: 'CMP Polisher' },
  METRO: { prefix: 'MET', count: 2, type: 'CD-SEM / Inspection' },
  TEST: { prefix: 'PRB', count: 3, type: 'Wafer Prober' },
};

const DOWN_REASONS: Record<string, string[]> = {
  WET: ['Chemical Supply Alarm', 'Robot Arm Fault'],
  DIFF: ['Temperature Controller Fault', 'Gas Flow Alarm', 'Boat Elevator Jam'],
  LITHO: ['Reticle Stage Error', 'Laser Fault', 'Wafer Handler Jam', 'Overlay Drift'],
  ETCH: ['RF Generator Fault', 'Endpoint Detector Error', 'Chamber Pressure Alarm'],
  IMPLANT: ['Beam Current Unstable', 'Vacuum Fault'],
  CVD: ['Gas Flow Alarm', 'Heater Fault'],
  CMP: ['Pad Conditioner Fault', 'Slurry Flow Alarm'],
  METRO: ['Stage Calibration Error', 'Vacuum Fault'],
  TEST: ['Probe Card Contact Issue', 'Tester Communication Error'],
};

const OPERATORS = ['op.arun', 'op.bella', 'op.chen', 'op.divya', 'op.erik', 'op.farah', 'op.gopal', 'op.hana', 'op.ivan', 'op.jaya'];

// ── equipment timelines ─────────────────────────────────────────────────────
interface Interval { state: string; reason: string; start: number; end: number }
interface Tool { id: string; name: string; area: string; type: string; weight: number; timeline: Interval[] }

const EXCURSION_START = AS_OF - 9.5 * DAY;
const EXCURSION_END = AS_OF - 6.2 * DAY;
const SCRIPTED: Record<string, Interval[]> = {
  ETC03: [
    { state: 'Down-Unscheduled', reason: 'Chamber Leak', start: EXCURSION_END, end: EXCURSION_END + 12 * H },
    { state: 'Engineering', reason: 'Post-repair Qualification', start: EXCURSION_END + 12 * H, end: EXCURSION_END + 17 * H },
  ],
  SCN02: [{ state: 'Down-Unscheduled', reason: 'Laser Fault', start: AS_OF - 14 * H, end: AS_OF }],
  FUR03: [{ state: 'Down-Scheduled', reason: 'Preventive Maintenance', start: AS_OF - 3 * H, end: AS_OF }],
  CMP02: [{ state: 'Engineering', reason: 'Process Qualification', start: AS_OF - 5 * H, end: AS_OF }],
};

function randomInterval(area: string, prev: string | undefined): { state: string; reason: string; dur: number } {
  if (prev !== 'Productive') return { state: 'Productive', reason: 'Running production', dur: between(4, 16) * H };
  return pickWeighted([
    { item: { state: 'Standby', reason: 'No WIP', dur: between(0.5, 3) * H }, w: 55 },
    { item: { state: 'Down-Unscheduled', reason: pick(DOWN_REASONS[area]!), dur: between(1, 6) * H }, w: 8 },
    { item: { state: 'Engineering', reason: pick(['Process Qualification', 'Recipe Tuning']), dur: between(1, 4) * H }, w: 8 },
    { item: { state: 'Down-Scheduled', reason: 'Preventive Maintenance', dur: between(3, 6) * H }, w: 7 },
    { item: { state: 'Productive', reason: 'Running production', dur: between(4, 12) * H }, w: 17 },
  ]);
}

function buildTimeline(tool: Tool): Interval[] {
  const out: Interval[] = [];
  const push = (iv: Interval) => {
    const last = out[out.length - 1];
    if (last && last.state === iv.state && last.reason === iv.reason && last.end === iv.start) last.end = iv.end;
    else if (iv.end > iv.start) out.push(iv);
  };
  let t = WINDOW_START;
  const scripted = [...(SCRIPTED[tool.id] ?? [])].sort((a, b) => a.start - b.start);
  for (const target of [...scripted, null]) {
    const until = target ? target.start : AS_OF;
    while (t < until) {
      const next = randomInterval(tool.area, out[out.length - 1]?.state);
      const end = Math.min(t + next.dur, until);
      push({ state: next.state, reason: next.reason, start: t, end });
      t = end;
    }
    if (target) {
      push({ ...target });
      t = target.end;
    }
  }
  return out;
}

function stateAt(tool: Tool, t: number): string {
  for (const iv of tool.timeline) if (t >= iv.start && t < iv.end) return iv.state;
  return 'Productive';
}

function pickTool(tools: Tool[], t: number): Tool {
  const up = tools.filter((x) => ['Productive', 'Standby'].includes(stateAt(x, t)));
  const pool = up.length ? up : tools;
  return pickWeighted(pool.map((x) => ({ item: x, w: x.weight })));
}

// ── main ────────────────────────────────────────────────────────────────────
export function seed(path = DB_PATH): { lots: number; asOf: string } {
  mkdirSync(dirname(path), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) rmSync(path + suffix);
  const db = new DatabaseSync(path);
  db.exec(DDL);
  db.exec('BEGIN');
  // A lot's row is written after its history, so check foreign keys at COMMIT.
  db.exec('PRAGMA defer_foreign_keys = ON');

  db.prepare('INSERT INTO fab_meta VALUES (?, ?, ?)').run('FAB-7 Demo Fab (synthetic data)', ts(AS_OF), 'All timestamps are UTC');
  const insProduct = db.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?)');
  for (const p of PRODUCTS) insProduct.run(p.id, p.name, p.tech, p.customer, p.die, p.target);
  const insStep = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)');
  STEPS.forEach((s, i) => insStep.run(s.id, s.name, s.area, i + 1, s.hours));

  // Tools and their state timelines.
  const toolsByArea: Record<string, Tool[]> = {};
  const allTools: Tool[] = [];
  for (const [area, spec] of Object.entries(AREA_TOOLS)) {
    toolsByArea[area] = [];
    for (let n = 1; n <= spec.count; n++) {
      const id = `${spec.prefix}${String(n).padStart(2, '0')}`;
      const tool: Tool = { id, name: `${spec.type} #${n}`, area, type: spec.type, weight: id === 'ETC03' ? 2 : 1, timeline: [] };
      tool.timeline = buildTimeline(tool);
      toolsByArea[area].push(tool);
      allTools.push(tool);
    }
  }
  const insTool = db.prepare('INSERT INTO equipment VALUES (?, ?, ?, ?, ?, ?)');
  const insEvent = db.prepare('INSERT INTO equipment_events (equipment_id, state, reason, start_time, end_time, duration_hours) VALUES (?, ?, ?, ?, ?, ?)');
  for (const tool of allTools) {
    const last = tool.timeline[tool.timeline.length - 1]!;
    insTool.run(tool.id, tool.name, tool.area, tool.type, last.state, ts(last.start));
    for (const iv of tool.timeline) {
      const ongoing = iv.end >= AS_OF;
      insEvent.run(tool.id, iv.state, iv.reason, ts(iv.start), ongoing ? null : ts(iv.end), hours(iv.end - iv.start));
    }
  }

  // Lots flowing through the route.
  const insLot = db.prepare('INSERT INTO lots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insTxn = db.prepare('INSERT INTO lot_history (lot_id, step_id, equipment_id, txn_type, txn_time, wafer_qty, operator) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insHold = db.prepare('INSERT INTO holds (lot_id, step_id, hold_reason, hold_time, release_time, held_by, comment) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insYield = db.prepare('INSERT INTO yield_results VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insDefect = db.prepare('INSERT INTO defect_inspections (lot_id, step_id, equipment_id, inspect_time, defect_type, defect_count) VALUES (?, ?, ?, ?, ?, ?)');

  const QUEUE_MEAN: Record<string, number> = { WET: 2, DIFF: 4.5, LITHO: 9, ETCH: 5, IMPLANT: 3.5, CVD: 4.5, CMP: 3.5, METRO: 2, TEST: 4.5 };
  const HOLD_REASONS = [
    { reason: 'SPC Violation', comment: 'Gate CD outside control limits', w: 25 },
    { reason: 'Metrology OOS', comment: 'Film thickness out of spec', w: 18 },
    { reason: 'Equipment Issue', comment: 'Tool alarm during processing', w: 20 },
    { reason: 'Engineering Request', comment: 'Hold for split-lot experiment', w: 15 },
    { reason: 'Customer Request', comment: 'Customer asked to hold pending spec update', w: 7 },
    { reason: 'Defect Excursion', comment: 'Particle count above limit after etch', w: 15 },
  ];

  let lotCount = 0;
  let start = WINDOW_START + between(0, 2) * H;
  while (start < AS_OF - 1 * H) {
    lotCount++;
    const lotId = `L${26000 + lotCount}`;
    const product = pickWeighted(PRODUCTS.map((p) => ({ item: p, w: p.w })));
    const priority = pickWeighted([{ item: 'Hot', w: 5 }, { item: 'High', w: 15 }, { item: 'Normal', w: 80 }]);
    const queueFactor = priority === 'Hot' ? 0.3 : priority === 'High' ? 0.6 : 1;
    const due = start + (priority === 'Hot' ? 4 : priority === 'High' ? 5.5 : 7) * DAY;
    let qty = 25;
    let t = start;
    let status = 'Active';
    let curStep: Step | null = null;
    let curTool: string | null = null;
    let arrival: number | null = null;
    let completed: number | null = null;
    let excursionHit = false;
    const op = () => pick(OPERATORS);

    for (let i = 0; i < STEPS.length; i++) {
      const step = STEPS[i]!;
      const arrive = t;
      let queueMean = QUEUE_MEAN[step.area]! * queueFactor;
      if (step.area === 'LITHO' && arrive > AS_OF - 14 * H) queueMean *= 3; // SCN02 down: litho backs up
      const moveIn = arrive + Math.max(0.1, -Math.log(Math.max(rand(), 1e-6)) * queueMean) * H;
      if (moveIn > AS_OF) {
        curStep = step;
        arrival = arrive;
        // Some waiting lots are on hold right now (open hold at this step).
        if (arrive < AS_OF - 1 * H && chance(0.22)) {
          const h = step.area === 'LITHO' && arrive > AS_OF - 14 * H
            ? HOLD_REASONS.find((r) => r.reason === 'Equipment Issue')!
            : pickWeighted(HOLD_REASONS.map((r) => ({ item: r, w: r.reason === 'Defect Excursion' ? 3 : r.w })));
          const holdAt = arrive + between(0.1, 0.9) * (AS_OF - arrive);
          const heldBy = pick(['eng.process', 'eng.yield', 'eng.equipment', 'spc.system', 'eng.integration']);
          insTxn.run(lotId, step.id, null, 'Hold', ts(holdAt), qty, heldBy);
          insHold.run(lotId, step.id, h.reason, ts(holdAt), null, heldBy, h.comment);
          status = 'OnHold';
        }
        break;
      }
      const tool = pickTool(toolsByArea[step.area]!, moveIn);
      insTxn.run(lotId, step.id, tool.id, 'MoveIn', ts(moveIn), qty, op());
      const done = moveIn + step.hours * between(0.9, 1.25) * H;
      if (done > AS_OF) {
        curStep = step;
        curTool = tool.id;
        arrival = arrive;
        break;
      }
      // Rare scrap during processing.
      if (chance(0.004)) {
        const lost = Math.min(qty, 1 + Math.floor(rand() * 3));
        qty -= lost;
        insTxn.run(lotId, step.id, tool.id, 'Scrap', ts(done), qty, op());
      }
      insTxn.run(lotId, step.id, tool.id, 'MoveOut', ts(done), qty, op());
      t = done;

      const inExcursion = tool.id === 'ETC03' && (step.id === 'S080' || step.id === 'S120') && moveIn >= EXCURSION_START && moveIn < EXCURSION_END;
      if (inExcursion) excursionHit = true;

      // In-line defect inspection after the etch steps and final inspection.
      if ((step.area === 'ETCH' || step.id === 'S150') && chance(0.55)) {
        const inspectAt = done + between(0.2, 1) * H;
        if (inspectAt < AS_OF) {
          const type = pickWeighted([
            { item: 'Particle', w: 45 }, { item: 'Residue', w: 20 }, { item: 'Pattern', w: 15 }, { item: 'Scratch', w: 12 }, { item: 'Void', w: 8 },
          ]);
          const mean = inExcursion && type === 'Particle' ? 38 : inExcursion ? 9 : 4;
          insDefect.run(lotId, step.id, tool.id, ts(inspectAt), type, poisson(mean));
          if (inExcursion && type !== 'Particle') insDefect.run(lotId, step.id, tool.id, ts(inspectAt), 'Particle', poisson(38));
        }
      }

      // Whole-lot scrap (very rare).
      if (chance(0.0007)) {
        insTxn.run(lotId, step.id, tool.id, 'Scrap', ts(done), 0, op());
        qty = 0;
        status = 'Scrapped';
        break;
      }

      // Holds are placed when the lot arrives at the next step.
      const next = STEPS[i + 1];
      const holdChance = inExcursion ? 0.45 : step.area === 'METRO' ? 0.06 : 0.018;
      if (next && chance(holdChance)) {
        const h = inExcursion
          ? HOLD_REASONS.find((r) => r.reason === 'Defect Excursion')!
          : pickWeighted(HOLD_REASONS.map((r) => ({ item: r, w: r.reason === 'Defect Excursion' ? 3 : r.w })));
        const holdAt = done + between(0.05, 0.5) * H;
        if (holdAt >= AS_OF) {
          t = done;
          continue;
        }
        const holdHours = Math.max(1, Math.exp(normal(2.0, 0.8))); // ~2-30 h
        const release = holdAt + holdHours * H;
        const heldBy = pick(['eng.process', 'eng.yield', 'eng.equipment', 'spc.system', 'eng.integration']);
        insTxn.run(lotId, next.id, null, 'Hold', ts(holdAt), qty, heldBy);
        if (release > AS_OF) {
          insHold.run(lotId, next.id, h.reason, ts(holdAt), null, heldBy, h.comment);
          status = 'OnHold';
          curStep = next;
          arrival = done;
          break;
        }
        insHold.run(lotId, next.id, h.reason, ts(holdAt), ts(release), heldBy, h.comment);
        insTxn.run(lotId, next.id, null, 'Release', ts(release), qty, heldBy);
        t = release;
      }

      if (i === STEPS.length - 1) {
        status = 'Completed';
        completed = done;
        const p = product;
        let y = normal(p.target + 0.5, 1.2);
        if (excursionHit) y -= normal(10, 3);
        y = Math.min(99, Math.max(55, y));
        const total = p.die * qty;
        const good = Math.round((total * y) / 100);
        insYield.run(lotId, p.id, ts(done), qty, total, good, Math.round((good / total) * 10000) / 100);
      }
    }

    insLot.run(
      lotId, product.id, qty, 25, priority, status,
      status === 'Completed' || status === 'Scrapped' ? null : curStep?.id ?? null,
      status === 'Active' ? curTool : null,
      status === 'Completed' || status === 'Scrapped' || arrival === null ? null : ts(arrival),
      ts(start), ts(due), completed === null ? null : ts(completed),
    );
    start += -Math.log(Math.max(rand(), 1e-6)) * (24 / 9) * H; // ~9 lot starts a day
  }

  db.exec('COMMIT');
  db.close();
  return { lots: lotCount, asOf: ts(AS_OF) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { lots, asOf } = seed();
  console.log(`Seeded ${DB_PATH}\n  ${lots} lots, data as of ${asOf} UTC`);
}
