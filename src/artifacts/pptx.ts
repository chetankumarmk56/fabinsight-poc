// Renders a resolved presentation into a .pptx with native (editable) PowerPoint
// charts and tables, in the FabInsight design: cleanroom-steel slides with white
// panels, silicon-slate ink, one amber accent, status shown as small dies, and a
// wafer map drawn from native shapes on the cover.
//
// Type: PowerPoint can only use installed fonts, so the deck stands in for the
// app's faces with ones Office ships everywhere: Arial Black for titles and
// figures (the closest match to Archivo Expanded), Segoe UI for text, Consolas
// for tool calls.

import pptxgenImport from 'pptxgenjs';
import type { ResolvedChart, ResolvedKpi, ResolvedTable } from './spec.ts';
import { SERIES } from './theme.ts';

// pptxgenjs's types describe a CommonJS module while Node loads its ES build:
// at runtime the default import IS the class; the types put it under .default.
const PptxGen = ((pptxgenImport as unknown as { default?: unknown }).default ?? pptxgenImport) as unknown as typeof pptxgenImport.default;
type Pptx = InstanceType<typeof PptxGen>;
type Slide = ReturnType<Pptx['addSlide']>;

export interface SlideModel { title: string; bullets: string[]; kpis: ResolvedKpi[]; chart?: ResolvedChart; table?: ResolvedTable; notes?: string }
export interface DeckModel { title: string; subtitle?: string; asOf: string | null; generatedAt: string; serverName: string; slides: SlideModel[]; sources: string[] }

// The app's tokens (public/styles.css), as PowerPoint hex.
const C = {
  page: 'EEF2F3', surface: 'FFFFFF', surface2: 'F6F8F9',
  ink: '1B2631', ink2: '4E5D69', muted: '74828D',
  line: 'D6DEE2', lineStrong: 'B9C5CB',
  amber: 'F2A900', ok: '1F8A4C', down: 'C8423A',
  die: '3E5A6D', die2: '7D95A4', disc: 'E6ECEF',
};
const STATUS: Record<string, { color: string; label: string }> = {
  good: { color: C.ok, label: 'On track' },
  warning: { color: C.amber, label: 'Watch' },
  critical: { color: C.down, label: 'Action needed' },
};
const DISPLAY = 'Arial Black';
const TEXT = 'Segoe UI';
const CODE = 'Consolas';
const hex = (c: string) => c.replace('#', '').toUpperCase();

const W = 13.333; // LAYOUT_WIDE
const M = 0.6;
const TOP = 1.45;
const BOTTOM = 6.75;

// ── wafer map from native shapes ────────────────────────────────────────────
function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

/** A wafer with its notch at (x, y), diameter d inches. `colour` picks each die's fill. */
function addWafer(pptx: Pptx, slide: Slide, x: number, y: number, d: number, cells: number, background: string, colour: (dist: number, r: number) => string) {
  const r = d / 2;
  const cx = x + r;
  const cy = y + r;
  slide.addShape(pptx.ShapeType.ellipse, { x, y, w: d, h: d, fill: { color: C.disc }, line: { color: C.lineStrong, width: 0.75 } });
  const usable = r * 0.93;
  const pitch = (usable * 2) / cells;
  const size = pitch * 0.84;
  const rand = seeded(cells * 7919);
  for (let row = 0; row < cells; row++) {
    for (let col = 0; col < cells; col++) {
      const dx = -usable + col * pitch;
      const dy = -usable + row * pitch;
      const corners = [[dx, dy], [dx + pitch, dy], [dx, dy + pitch], [dx + pitch, dy + pitch]] as const;
      if (!corners.every(([px, py]) => Math.hypot(px, py) <= usable)) continue;
      const dist = Math.hypot(dx + pitch / 2, dy + pitch / 2) / usable;
      slide.addShape(pptx.ShapeType.rect, {
        x: cx + dx + (pitch - size) / 2, y: cy + dy + (pitch - size) / 2, w: size, h: size,
        fill: { color: colour(dist, rand()) }, line: { type: 'none' },
      });
    }
  }
  // The notch: a small V cut into the wafer's edge, in the background colour.
  const n = d * 0.045;
  slide.addShape(pptx.ShapeType.triangle, { x: cx - n / 2, y: y + d - n * 0.9, w: n, h: n, fill: { color: background }, line: { type: 'none' } });
}

// Same yield map as the app's welcome wafer: good die in two silicon tones, failures toward the edge.
const yieldMap = (dist: number, r: number) => {
  const failP = 0.025 + Math.max(0, dist - 0.72) * 1.3;
  if (r < failP) return C.amber;
  return r < 0.5 + dist * 0.3 ? C.die2 : C.die;
};

// ── slide furniture ─────────────────────────────────────────────────────────
function titleSize(text: string): number {
  return text.length <= 42 ? 26 : text.length <= 62 ? 22 : 19;
}

function frame(pptx: Pptx, slide: Slide, deck: DeckModel, title: string, n: number) {
  slide.background = { color: C.page };
  slide.addText(title, {
    x: M, y: 0.38, w: W - 2 * M - 0.8, h: 0.85, fontFace: DISPLAY, fontSize: titleSize(title), color: C.ink, valign: 'middle', fit: 'shrink',
  });
  addWafer(pptx, slide, W - M - 0.46, 0.55, 0.46, 6, C.page, () => C.die);
  slide.addText(
    [
      { text: deck.title, options: { color: C.ink2 } },
      { text: `      Data as of ${deck.asOf ?? 'unknown'} UTC, read from ${deck.serverName} through MCP`, options: { color: C.muted } },
    ],
    { x: M, y: 7.0, w: W - 2 * M - 0.8, h: 0.3, fontFace: TEXT, fontSize: 9 },
  );
  slide.addText(String(n), { x: W - M - 0.6, y: 7.0, w: 0.6, h: 0.3, fontFace: TEXT, fontSize: 9, color: C.muted, align: 'right' });
}

function panel(pptx: Pptx, slide: Slide, box: Box) {
  slide.addShape(pptx.ShapeType.roundRect, { ...box, fill: { color: C.surface }, line: { color: C.line, width: 0.75 }, rectRadius: 0.06 });
}

interface Box { x: number; y: number; w: number; h: number }

function addKpis(pptx: Pptx, slide: Slide, kpis: ResolvedKpi[], y: number): number {
  const gap = 0.22;
  const h = 1.18;
  const w = (W - 2 * M - gap * (kpis.length - 1)) / kpis.length;
  kpis.forEach((k, i) => {
    const x = M + i * (w + gap);
    panel(pptx, slide, { x, y, w, h });
    slide.addText(k.label, { x: x + 0.18, y: y + 0.1, w: w - 0.36, h: 0.3, fontFace: TEXT, fontSize: 11, color: C.ink2 });
    slide.addText(
      [
        { text: k.display, options: { fontFace: DISPLAY, fontSize: 24, color: C.ink } },
        ...(k.unit ? [{ text: ` ${k.unit}`, options: { fontFace: TEXT, fontSize: 12, color: C.ink2 } }] : []),
      ],
      { x: x + 0.18, y: y + 0.38, w: w - 0.36, h: 0.48, valign: 'middle' },
    );
    const s = k.status ? STATUS[k.status] : undefined;
    let noteX = x + 0.18;
    if (s) {
      slide.addShape(pptx.ShapeType.rect, { x: noteX, y: y + 0.93, w: 0.1, h: 0.1, fill: { color: s.color }, line: { type: 'none' } });
      noteX += 0.17;
    }
    const note = [s?.label, k.note].filter(Boolean).join(', ');
    if (note) slide.addText(note, { x: noteX, y: y + 0.85, w: x + w - 0.18 - noteX, h: 0.26, fontFace: TEXT, fontSize: 10, color: C.ink2, valign: 'middle' });
  });
  return y + h + 0.25;
}

/**
 * A round axis minimum a little below the data for line charts, so a change
 * like 91% -> 86% is visible instead of flattened against zero. Undefined
 * (PowerPoint's own axis) when the data touches zero or spans most of its range.
 */
function niceFloor(values: number[]): number | undefined {
  const vals = values.filter(Number.isFinite);
  if (!vals.length) return undefined;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  if (lo <= 0 || hi - lo > hi * 0.6) return undefined;
  const span = hi - lo || hi * 0.1;
  const raw = span / 5;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  return Math.max(0, Math.floor((lo - span * 0.1) / step) * step);
}

function addChart(pptx: Pptx, slide: Slide, c: ResolvedChart, box: Box) {
  panel(pptx, slide, box);
  const round = c.type === 'pie' || c.type === 'doughnut';
  const isLine = c.type === 'line' || c.type === 'area';
  const target = c.targetLine !== undefined && !round ? ` (${c.targetLabel ?? 'target'} ${c.targetLine})` : '';
  slide.addText(isLine ? c.title : `${c.title}${target}`, {
    x: box.x + 0.2, y: box.y + 0.12, w: box.w - 0.4, h: 0.36, fontFace: TEXT, fontSize: 13, bold: true, color: C.ink, valign: 'middle',
  });
  // PowerPoint draws a horizontal bar chart's first category at the BOTTOM; reverse so it reads top-down like the dashboard.
  const flip = <T,>(xs: T[]) => (c.type === 'horizontal_bar' ? [...xs].reverse() : xs);
  const labels = flip(c.labels);
  const series = c.datasets.map((d) => ({ name: d.label, labels, values: flip(d.data.map((v) => v ?? 0)) }));
  if (c.targetLine !== undefined && isLine) series.push({ name: c.targetLabel ?? 'Target', labels, values: labels.map(() => c.targetLine!) });
  const lineMin = isLine ? niceFloor(series.flatMap((s) => s.values)) : undefined;
  // A long horizontal bar chart shows every category: labels shrink to fit their bars instead of PowerPoint skipping them.
  const catFont = c.type === 'horizontal_bar' ? Math.max(7, Math.min(10, ((box.h - 1.0) * 72 * 0.62) / Math.max(1, labels.length))) : 10;
  const type = round ? (c.type === 'pie' ? pptx.ChartType.pie : pptx.ChartType.doughnut) : isLine ? (c.type === 'area' ? pptx.ChartType.area : pptx.ChartType.line) : pptx.ChartType.bar;
  const colors = round
    ? c.labels.map((_, i) => hex(SERIES[i % SERIES.length]!))
    : series.map((_, i) => (i >= c.datasets.length ? C.ink2 : hex(SERIES[i % SERIES.length]!)));
  slide.addChart(type, series, {
    x: box.x + 0.12, y: box.y + 0.5, w: box.w - 0.24, h: box.h - 0.62,
    chartColors: colors,
    showTitle: false,
    showLegend: round || series.length > 1, legendPos: round ? 'r' : 't', legendFontSize: 10, legendFontFace: TEXT, legendColor: C.ink2,
    barDir: c.type === 'horizontal_bar' ? 'bar' : 'col',
    barGrouping: c.type === 'stacked_bar' ? 'stacked' : 'clustered',
    barGapWidthPct: 55,
    lineSize: 2, lineDataSymbol: 'none',
    catAxisLabelFontSize: catFont, valAxisLabelFontSize: 10, catAxisLabelFontFace: TEXT, valAxisLabelFontFace: TEXT,
    ...(c.type === 'horizontal_bar' ? { catAxisLabelFrequency: '1' } : {}),
    catAxisLabelColor: C.muted, valAxisLabelColor: C.muted,
    catAxisLineShow: true, catAxisLineColor: C.lineStrong, valAxisLineShow: false,
    valGridLine: { color: C.line, size: 0.5 }, catGridLine: { style: 'none' },
    ...(!round && !isLine ? { valAxisMinVal: 0 } : {}), // bars always start at zero
    ...(lineMin !== undefined ? { valAxisMinVal: lineMin } : {}), // lines zoom to the data's range
    ...(c.yLabel && !round ? { showValAxisTitle: true, valAxisTitle: c.yLabel, valAxisTitleFontSize: 10, valAxisTitleFontFace: TEXT, valAxisTitleColor: C.ink2 } : {}),
    ...(round ? { showPercent: true, dataLabelColor: 'FFFFFF', dataLabelFontSize: 10, dataLabelFontFace: TEXT, holeSize: 58 } : {}),
    ...(c.type === 'area' ? { chartColorsOpacity: 35 } : {}),
  });
}

/**
 * Column widths: every column at least as wide as its longest word (so "L26274" or
 * "PRB03" never breaks), then the spare width shared out by how much text each
 * column holds. `charW` is an average character width in inches at the table's size.
 */
function columnWidths(t: ResolvedTable, rows: ResolvedTable['rows'], total: number, charW: number): number[] {
  const pad = 0.26;
  const texts = (ci: number) => [t.columns[ci]!, ...rows.map((r) => (r[ci] === null || r[ci] === undefined ? '—' : String(r[ci])))];
  const minW = t.columns.map((_, ci) => pad + charW * Math.max(...texts(ci).flatMap((s) => s.split(/\s+/)).map((w) => w.length)));
  const idealW = t.columns.map((_, ci) => pad + charW * Math.min(30, Math.max(...texts(ci).map((s) => s.length))));
  const minSum = minW.reduce((a, b) => a + b, 0);
  if (minSum >= total) return minW.map((w) => (w / minSum) * total);
  const extra = idealW.map((w, i) => Math.max(0, w - minW[i]!));
  const extraSum = extra.reduce((a, b) => a + b, 0) || 1;
  const spare = total - minSum;
  const grow = Math.min(1, spare / extraSum);
  const widths = minW.map((w, i) => w + extra[i]! * grow);
  const left = total - widths.reduce((a, b) => a + b, 0); // any width still free goes to the widest column
  const widest = widths.indexOf(Math.max(...widths));
  widths[widest]! += left;
  return widths;
}

// A table sits straight on the page (white rows, steel header) so it is only as tall as its rows.
function addTable(_pptx: Pptx, slide: Slide, t: ResolvedTable, box: Box) {
  slide.addText(t.title, { x: box.x, y: box.y, w: box.w, h: 0.36, fontFace: TEXT, fontSize: 13, bold: true, color: C.ink, valign: 'middle' });
  const maxRows = Math.max(3, Math.floor((box.h - 0.95) / 0.3));
  const rows = t.rows.slice(0, maxRows);
  const numeric = t.columns.map((_, ci) => rows.length > 0 && rows.every((r) => r[ci] === null || typeof r[ci] === 'number'));
  // Top, right, bottom, left: only a hairline under each row, like the app's tables.
  type Border = { type: 'none' | 'solid'; pt?: number; color?: string };
  const rule = (color: string): [Border, Border, Border, Border] => [{ type: 'none' }, { type: 'none' }, { type: 'solid', pt: 0.75, color }, { type: 'none' }];
  const cell = (v: unknown, ci: number, header = false) => ({
    text: v === null || v === undefined ? '—' : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(v),
    options: {
      bold: header, color: header ? C.ink2 : C.ink, fill: { color: header ? C.surface2 : C.surface },
      align: numeric[ci] ? ('right' as const) : ('left' as const), valign: 'middle' as const, border: rule(header ? C.lineStrong : C.line),
    },
  });
  const fontSize = t.columns.length > 7 ? 9 : 10.5;
  slide.addTable([t.columns.map((c, ci) => cell(c, ci, true)), ...rows.map((r) => r.map((v, ci) => cell(v, ci)))], {
    x: box.x, y: box.y + 0.45, w: box.w, colW: columnWidths(t, rows, box.w, fontSize * 0.0088),
    fontFace: TEXT, fontSize, rowH: 0.3,
    margin: [0.05, 0.1, 0.05, 0.1], autoPage: false,
  });
  if (t.totalRows > rows.length) {
    slide.addText(`Showing ${rows.length} of ${t.totalRows} rows`, { x: box.x, y: box.y + box.h - 0.3, w: box.w, h: 0.26, fontFace: TEXT, fontSize: 9, color: C.muted });
  }
}

function addBullets(slide: Slide, bullets: string[], box: Box, size: number) {
  slide.addText(
    bullets.map((b) => ({ text: b, options: { bullet: { characterCode: '25AA', indent: 16 }, paraSpaceAfter: 10, breakLine: true } })),
    { ...box, fontFace: TEXT, fontSize: size, color: C.ink, valign: 'top', lineSpacingMultiple: 1.05 },
  );
}

// ── deck ────────────────────────────────────────────────────────────────────
export async function renderDeck(deck: DeckModel): Promise<Buffer> {
  const pptx = new PptxGen();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = deck.title;
  pptx.company = 'FabInsight POC';

  // Cover: the title, and the wafer.
  const cover = pptx.addSlide();
  cover.background = { color: C.page };
  addWafer(pptx, cover, M, 0.5, 0.36, 6, C.page, () => C.die);
  cover.addText('FabInsight', { x: M + 0.48, y: 0.5, w: 4, h: 0.36, fontFace: DISPLAY, fontSize: 13, color: C.ink, valign: 'middle' });
  cover.addText(deck.title, { x: M, y: 2.0, w: 7.2, h: 2.0, fontFace: DISPLAY, fontSize: 40, color: C.ink, valign: 'bottom', fit: 'shrink' });
  if (deck.subtitle) cover.addText(deck.subtitle, { x: M, y: 4.15, w: 7.0, h: 0.8, fontFace: TEXT, fontSize: 18, color: C.ink2, valign: 'top' });
  cover.addText(`Data as of ${deck.asOf ?? 'unknown'} UTC, read from ${deck.serverName} through MCP. Built ${deck.generatedAt} UTC.`, {
    x: M, y: 6.55, w: 7.4, h: 0.4, fontFace: TEXT, fontSize: 11, color: C.muted,
  });
  addWafer(pptx, cover, 8.05, 1.25, 4.7, 18, C.page, yieldMap);

  deck.slides.forEach((s, idx) => {
    const slide = pptx.addSlide();
    frame(pptx, slide, deck, s.title, idx + 2);
    let y = TOP;
    if (s.kpis.length) y = addKpis(pptx, slide, s.kpis, y);
    const h = BOTTOM - y;
    const full: Box = { x: M, y, w: W - 2 * M, h };
    const left: Box = { x: M, y, w: 8.0, h };
    const right: Box = { x: M + 8.3, y: y + 0.1, w: W - 2 * M - 8.3, h: h - 0.1 };
    const notes = s.notes ? [s.notes] : [];
    if (s.chart && s.table) {
      addChart(pptx, slide, s.chart, { ...left, w: 6.2 });
      addTable(pptx, slide, s.table, { x: M + 6.45, y, w: W - 2 * M - 6.45, h });
      if (s.bullets.length) notes.unshift(s.bullets.map((b) => `• ${b}`).join('\n'));
    } else if ((s.chart || s.table) && s.bullets.length) {
      if (s.chart) addChart(pptx, slide, s.chart, left);
      else addTable(pptx, slide, s.table!, left);
      addBullets(slide, s.bullets, right, 15);
    } else if (s.chart) {
      addChart(pptx, slide, s.chart, full);
    } else if (s.table) {
      addTable(pptx, slide, s.table, full);
    } else if (s.bullets.length) {
      addBullets(slide, s.bullets, { x: M, y: y + 0.1, w: 9.5, h: h - 0.1 }, 20);
    }
    if (notes.length) slide.addNotes(notes.join('\n\n'));
  });

  // Where every number came from.
  const src = pptx.addSlide();
  frame(pptx, src, deck, 'Where every number came from', deck.slides.length + 2);
  src.addText(`Each chart, table and figure in this deck was read from the fab database by the FabInsight agent, through the ${deck.serverName} MCP server (read-only). Refreshing the deck re-runs these calls.`, {
    x: M, y: TOP, w: 9.8, h: 0.75, fontFace: TEXT, fontSize: 14, color: C.ink2, valign: 'top',
  });
  const listH = Math.min(BOTTOM - TOP - 0.95, 0.45 + deck.sources.length * 0.27);
  const box: Box = { x: M, y: TOP + 0.95, w: W - 2 * M, h: listH };
  panel(pptx, src, box);
  src.addText(
    deck.sources.map((s) => ({ text: s, options: { breakLine: true, paraSpaceAfter: 6 } })),
    { x: box.x + 0.25, y: box.y + 0.2, w: box.w - 0.5, h: box.h - 0.4, fontFace: CODE, fontSize: 11, color: C.ink, valign: 'top', fit: 'shrink' },
  );

  return (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
}
