// The fab database's tables, with a plain-language description of each table and
// column. The seed creates them; the MCP server's describe_schema tool reads the
// descriptions from here so the agent knows what every column means.

export interface ColumnDoc {
  name: string;
  type: string;
  description: string;
}

export interface TableDoc {
  name: string;
  description: string;
  columns: ColumnDoc[];
}

export const TABLES: TableDoc[] = [
  {
    name: 'fab_meta',
    description:
      'One row. as_of is the data snapshot time (UTC). Use (SELECT as_of FROM fab_meta) as "now" in every time filter, never datetime(\'now\').',
    columns: [
      { name: 'fab_name', type: 'TEXT', description: 'Fab / site name' },
      { name: 'as_of', type: 'TEXT', description: 'Snapshot time, UTC, "YYYY-MM-DD HH:MM:SS"' },
      { name: 'timezone_note', type: 'TEXT', description: 'All timestamps in this database are UTC text' },
    ],
  },
  {
    name: 'products',
    description: 'Products (devices) made in the fab.',
    columns: [
      { name: 'product_id', type: 'TEXT', description: 'Product code, e.g. MCU-40LP' },
      { name: 'product_name', type: 'TEXT', description: 'Display name' },
      { name: 'technology', type: 'TEXT', description: 'Process technology node, e.g. 40nm LP' },
      { name: 'customer', type: 'TEXT', description: 'Main customer for the product' },
      { name: 'die_per_wafer', type: 'INTEGER', description: 'Gross die per wafer' },
      { name: 'target_yield_pct', type: 'REAL', description: 'Target probe yield, percent' },
    ],
  },
  {
    name: 'steps',
    description: 'The process route (same for every product), in sequence order. Like Opcenter Spec / Workflow steps.',
    columns: [
      { name: 'step_id', type: 'TEXT', description: 'Step code, e.g. S040' },
      { name: 'step_name', type: 'TEXT', description: 'Step name, e.g. Gate Litho' },
      { name: 'area', type: 'TEXT', description: 'Fab area: WET, DIFF, LITHO, ETCH, IMPLANT, CVD, CMP, METRO, TEST' },
      { name: 'sequence', type: 'INTEGER', description: 'Order in the route (1 = first)' },
      { name: 'std_process_hours', type: 'REAL', description: 'Standard processing time per lot, hours' },
    ],
  },
  {
    name: 'equipment',
    description: 'Process tools (Opcenter Resources). Current state is in current_state; the full timeline is in equipment_events.',
    columns: [
      { name: 'equipment_id', type: 'TEXT', description: 'Tool id, e.g. ETC03' },
      { name: 'equipment_name', type: 'TEXT', description: 'Tool description' },
      { name: 'area', type: 'TEXT', description: 'Fab area the tool belongs to' },
      { name: 'equipment_type', type: 'TEXT', description: 'Tool type, e.g. Plasma Etcher' },
      { name: 'current_state', type: 'TEXT', description: 'Productive, Standby, Down-Scheduled, Down-Unscheduled or Engineering' },
      { name: 'state_since', type: 'TEXT', description: 'When the current state started (UTC)' },
    ],
  },
  {
    name: 'lots',
    description: 'Production lots (Opcenter Containers). One row per lot with its current status and location.',
    columns: [
      { name: 'lot_id', type: 'TEXT', description: 'Lot id, e.g. L24113' },
      { name: 'product_id', type: 'TEXT', description: 'Product made in this lot (products.product_id)' },
      { name: 'wafer_qty', type: 'INTEGER', description: 'Wafers currently in the lot' },
      { name: 'start_qty', type: 'INTEGER', description: 'Wafers at lot start' },
      { name: 'priority', type: 'TEXT', description: 'Hot, High, Normal' },
      { name: 'status', type: 'TEXT', description: 'Active, OnHold, Completed or Scrapped' },
      { name: 'current_step_id', type: 'TEXT', description: 'Step the lot is at now (NULL when Completed/Scrapped)' },
      { name: 'current_equipment_id', type: 'TEXT', description: 'Tool processing the lot now (NULL when waiting in queue)' },
      { name: 'step_arrival_time', type: 'TEXT', description: 'When the lot arrived at its current step (UTC)' },
      { name: 'start_time', type: 'TEXT', description: 'Lot start (UTC)' },
      { name: 'due_time', type: 'TEXT', description: 'Committed completion time (UTC)' },
      { name: 'completed_time', type: 'TEXT', description: 'When the lot finished the route (UTC), NULL if not finished' },
    ],
  },
  {
    name: 'lot_history',
    description: 'Every lot transaction, like Opcenter shop-floor transactions: MoveIn / MoveOut at each step, Hold, Release, Scrap.',
    columns: [
      { name: 'txn_id', type: 'INTEGER', description: 'Transaction id' },
      { name: 'lot_id', type: 'TEXT', description: 'Lot (lots.lot_id)' },
      { name: 'step_id', type: 'TEXT', description: 'Step (steps.step_id)' },
      { name: 'equipment_id', type: 'TEXT', description: 'Tool used (NULL for Hold / Release)' },
      { name: 'txn_type', type: 'TEXT', description: 'MoveIn, MoveOut, Hold, Release or Scrap' },
      { name: 'txn_time', type: 'TEXT', description: 'Transaction time (UTC)' },
      { name: 'wafer_qty', type: 'INTEGER', description: 'Wafers in the lot after the transaction' },
      { name: 'operator', type: 'TEXT', description: 'Operator or system user' },
    ],
  },
  {
    name: 'holds',
    description: 'Lot holds. release_time is NULL while the hold is still open.',
    columns: [
      { name: 'hold_id', type: 'INTEGER', description: 'Hold id' },
      { name: 'lot_id', type: 'TEXT', description: 'Lot on hold' },
      { name: 'step_id', type: 'TEXT', description: 'Step where the hold was placed' },
      { name: 'hold_reason', type: 'TEXT', description: 'SPC Violation, Defect Excursion, Equipment Issue, Engineering Request, Customer Request, Metrology OOS' },
      { name: 'hold_time', type: 'TEXT', description: 'When the hold was placed (UTC)' },
      { name: 'release_time', type: 'TEXT', description: 'When it was released (UTC), NULL if still open' },
      { name: 'held_by', type: 'TEXT', description: 'Who placed the hold' },
      { name: 'comment', type: 'TEXT', description: 'Free-text comment' },
    ],
  },
  {
    name: 'equipment_events',
    description: 'Equipment state timeline (SEMI E10 style). Each row is one interval; end_time NULL means the state is still current.',
    columns: [
      { name: 'event_id', type: 'INTEGER', description: 'Event id' },
      { name: 'equipment_id', type: 'TEXT', description: 'Tool (equipment.equipment_id)' },
      { name: 'state', type: 'TEXT', description: 'Productive, Standby, Down-Scheduled, Down-Unscheduled, Engineering' },
      { name: 'reason', type: 'TEXT', description: 'Reason for the state, e.g. Preventive Maintenance, RF Generator Fault' },
      { name: 'start_time', type: 'TEXT', description: 'Interval start (UTC)' },
      { name: 'end_time', type: 'TEXT', description: 'Interval end (UTC), NULL if ongoing' },
      { name: 'duration_hours', type: 'REAL', description: 'Interval length in hours (up to as_of when ongoing)' },
    ],
  },
  {
    name: 'yield_results',
    description: 'Final probe (wafer sort) results, one row per completed lot.',
    columns: [
      { name: 'lot_id', type: 'TEXT', description: 'Lot' },
      { name: 'product_id', type: 'TEXT', description: 'Product' },
      { name: 'test_time', type: 'TEXT', description: 'When the lot was tested (UTC)' },
      { name: 'wafers_tested', type: 'INTEGER', description: 'Wafers tested' },
      { name: 'total_die', type: 'INTEGER', description: 'Die tested' },
      { name: 'good_die', type: 'INTEGER', description: 'Die that passed' },
      { name: 'yield_pct', type: 'REAL', description: 'good_die / total_die * 100' },
    ],
  },
  {
    name: 'defect_inspections',
    description: 'In-line defect inspections after selected steps.',
    columns: [
      { name: 'inspection_id', type: 'INTEGER', description: 'Inspection id' },
      { name: 'lot_id', type: 'TEXT', description: 'Lot inspected' },
      { name: 'step_id', type: 'TEXT', description: 'Step just completed before the inspection' },
      { name: 'equipment_id', type: 'TEXT', description: 'Tool that processed the lot at that step' },
      { name: 'inspect_time', type: 'TEXT', description: 'Inspection time (UTC)' },
      { name: 'defect_type', type: 'TEXT', description: 'Particle, Scratch, Pattern, Residue, Void' },
      { name: 'defect_count', type: 'INTEGER', description: 'Defects found on the sampled wafers' },
    ],
  },
];

export const DDL = `
CREATE TABLE fab_meta (fab_name TEXT NOT NULL, as_of TEXT NOT NULL, timezone_note TEXT NOT NULL);
CREATE TABLE products (
  product_id TEXT PRIMARY KEY, product_name TEXT NOT NULL, technology TEXT NOT NULL, customer TEXT NOT NULL,
  die_per_wafer INTEGER NOT NULL, target_yield_pct REAL NOT NULL);
CREATE TABLE steps (
  step_id TEXT PRIMARY KEY, step_name TEXT NOT NULL, area TEXT NOT NULL, sequence INTEGER NOT NULL UNIQUE,
  std_process_hours REAL NOT NULL);
CREATE TABLE equipment (
  equipment_id TEXT PRIMARY KEY, equipment_name TEXT NOT NULL, area TEXT NOT NULL, equipment_type TEXT NOT NULL,
  current_state TEXT NOT NULL, state_since TEXT NOT NULL);
CREATE TABLE lots (
  lot_id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES products(product_id), wafer_qty INTEGER NOT NULL,
  start_qty INTEGER NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, current_step_id TEXT REFERENCES steps(step_id),
  current_equipment_id TEXT REFERENCES equipment(equipment_id), step_arrival_time TEXT, start_time TEXT NOT NULL,
  due_time TEXT NOT NULL, completed_time TEXT);
CREATE TABLE lot_history (
  txn_id INTEGER PRIMARY KEY, lot_id TEXT NOT NULL REFERENCES lots(lot_id), step_id TEXT NOT NULL REFERENCES steps(step_id),
  equipment_id TEXT REFERENCES equipment(equipment_id), txn_type TEXT NOT NULL, txn_time TEXT NOT NULL,
  wafer_qty INTEGER NOT NULL, operator TEXT NOT NULL);
CREATE TABLE holds (
  hold_id INTEGER PRIMARY KEY, lot_id TEXT NOT NULL REFERENCES lots(lot_id), step_id TEXT NOT NULL REFERENCES steps(step_id),
  hold_reason TEXT NOT NULL, hold_time TEXT NOT NULL, release_time TEXT, held_by TEXT NOT NULL, comment TEXT);
CREATE TABLE equipment_events (
  event_id INTEGER PRIMARY KEY, equipment_id TEXT NOT NULL REFERENCES equipment(equipment_id), state TEXT NOT NULL,
  reason TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT, duration_hours REAL NOT NULL);
CREATE TABLE yield_results (
  lot_id TEXT PRIMARY KEY REFERENCES lots(lot_id), product_id TEXT NOT NULL REFERENCES products(product_id),
  test_time TEXT NOT NULL, wafers_tested INTEGER NOT NULL, total_die INTEGER NOT NULL, good_die INTEGER NOT NULL,
  yield_pct REAL NOT NULL);
CREATE TABLE defect_inspections (
  inspection_id INTEGER PRIMARY KEY, lot_id TEXT NOT NULL REFERENCES lots(lot_id), step_id TEXT NOT NULL REFERENCES steps(step_id),
  equipment_id TEXT REFERENCES equipment(equipment_id), inspect_time TEXT NOT NULL, defect_type TEXT NOT NULL,
  defect_count INTEGER NOT NULL);
CREATE INDEX ix_hist_lot ON lot_history(lot_id);
CREATE INDEX ix_hist_time ON lot_history(txn_time);
CREATE INDEX ix_events_eq ON equipment_events(equipment_id, start_time);
CREATE INDEX ix_lots_status ON lots(status);
CREATE INDEX ix_yield_time ON yield_results(test_time);
CREATE INDEX ix_defect_time ON defect_inspections(inspect_time);
`;
