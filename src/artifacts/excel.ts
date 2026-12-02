// Renders resolved sheets into an .xlsx: one sheet per query, header row frozen
// and filterable, numbers kept as numbers, plus a "Sources" sheet.

import ExcelJS from 'exceljs';
import type { Cell } from './spec.ts';

export interface WorkbookModel {
  title: string;
  asOf: string | null;
  serverName: string;
  sheets: { name: string; columns: string[]; rows: Cell[][]; source?: string }[];
}

export async function renderWorkbook(m: WorkbookModel): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FabInsight POC';
  wb.created = new Date();
  const used = new Set<string>();
  for (const s of m.sheets) {
    let name = s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet';
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${name.slice(0, 28)} ${n}`;
    used.add(name.toLowerCase());
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.addRow(s.columns);
    for (const r of s.rows) ws.addRow(r.map((v) => (v === null ? null : v)));
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FF0B0B0B' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F0EC' } };
    s.columns.forEach((c, i) => {
      const longest = Math.max(c.length, ...s.rows.slice(0, 200).map((r) => String(r[i] ?? '').length));
      ws.getColumn(i + 1).width = Math.min(50, Math.max(10, longest + 2));
    });
    if (s.columns.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
  }
  const src = wb.addWorksheet('Sources');
  src.addRow(['Workbook', m.title]);
  src.addRow(['Data as of (UTC)', m.asOf ?? 'unknown']);
  src.addRow(['Read through', `${m.serverName} MCP server (read-only)`]);
  src.addRow([]);
  src.addRow(['Sheet', 'MCP tool call']).font = { bold: true };
  for (const s of m.sheets) src.addRow([s.name, s.source ?? 'fixed values']);
  src.getColumn(1).width = 22;
  src.getColumn(2).width = 90;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
