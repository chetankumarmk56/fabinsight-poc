// Renders a resolved dashboard into ONE self-contained HTML file (Chart.js is
// inlined), so it opens from disk, in the chat, or as an email attachment.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import type { ResolvedChart, ResolvedKpi, ResolvedTable } from './spec.ts';
import { FONT, INK, SERIES, STATUS } from './theme.ts';
import { paths } from '../paths.ts';

const require = createRequire(import.meta.url);
let chartJs: string | null = null;
/** The Vercel function ships Chart.js beside itself (vendor/); locally it comes from node_modules. */
function chartJsPath(): string {
  const shipped = resolve(paths.root, 'vendor/chart.umd.min.js');
  if (existsSync(shipped)) return shipped;
  // The package's exports hide dist/ files, so locate dist/ from its main entry.
  return join(dirname(require.resolve('chart.js')), 'chart.umd.min.js');
}
const chartJsSource = () => (chartJs ??= readFileSync(chartJsPath(), 'utf8'));

export interface DashboardModel {
  id: string;
  title: string;
  subtitle?: string;
  asOf: string | null;
  generatedAt: string;
  kpis: ResolvedKpi[];
  charts: ResolvedChart[];
  tables: ResolvedTable[];
  insights: string[];
  sources: string[];
  serverName: string;
}

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// JSON inside <script>: escape "<" so no value can close the tag.
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

function kpiCard(k: ResolvedKpi): string {
  const s = k.status && STATUS[k.status];
  return `<div class="kpi">
    <div class="kpi-label">${esc(k.label)}</div>
    <div class="kpi-value">${esc(k.display)}${k.unit ? `<span class="kpi-unit">${esc(k.unit)}</span>` : ''}</div>
    ${k.note || s ? `<div class="kpi-note">${s ? `<span class="status" style="--status:${s.color}"><span class="status-icon" aria-hidden="true">${s.icon}</span>${esc(s.label)}</span>` : ''}${k.note ? `<span>${esc(k.note)}</span>` : ''}</div>` : ''}
  </div>`;
}

function chartCard(c: ResolvedChart, i: number): string {
  const tall = c.type === 'horizontal_bar' ? Math.max(260, c.labels.length * 26 + 80) : 300;
  return `<figure class="card chart-card">
    <figcaption class="card-title">${esc(c.title)}</figcaption>
    <div class="chart-box" style="height:${tall}px"><canvas id="chart-${i}" role="img" aria-label="${esc(c.title)}"></canvas></div>
    ${c.note || c.foldedSeries ? `<p class="caption">${esc(c.note ?? '')}${c.foldedSeries ? ` ${c.foldedSeries} smaller groups folded into "Other".` : ''}</p>` : ''}
  </figure>`;
}

function isNumeric(v: unknown) {
  return typeof v === 'number';
}

function tableCard(t: ResolvedTable): string {
  const numericCols = t.columns.map((_, ci) => t.rows.length > 0 && t.rows.every((r) => r[ci] === null || isNumeric(r[ci])));
  const fmt = (v: unknown) => (v === null ? '—' : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : esc(v));
  return `<section class="card table-card">
    <div class="card-title">${esc(t.title)}</div>
    <div class="table-wrap"><table>
      <thead><tr>${t.columns.map((c, ci) => `<th class="${numericCols[ci] ? 'num' : ''}">${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${t.rows.map((r) => `<tr>${r.map((v, ci) => `<td class="${numericCols[ci] ? 'num' : ''}">${fmt(v)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${t.columns.length}" class="empty">No rows</td></tr>`}</tbody>
    </table></div>
    ${t.totalRows > t.rows.length ? `<p class="caption">Showing ${t.rows.length} of ${t.totalRows} rows.</p>` : ''}
  </section>`;
}

export function renderDashboardHtml(m: DashboardModel): string {
  const chartData = m.charts.map((c) => ({ type: c.type, labels: c.labels, datasets: c.datasets, yLabel: c.yLabel ?? null, target: c.targetLine ?? null, targetLabel: c.targetLabel ?? 'Target' }));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(m.title)}</title>
<style>
  @font-face { font-family: "Archivo"; src: url("/fonts/archivo.woff2") format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }
  :root { color-scheme: light; --surface:${INK.surface}; --page:${INK.page}; --ink:${INK.primary}; --ink-2:${INK.secondary}; --muted:${INK.muted}; --grid:${INK.grid}; --axis:${INK.axis}; --border:${INK.border}; --accent:${SERIES[0]}; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--ink); font: 14px/1.45 ${FONT}; }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 28px 28px 48px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 20px; }
  h1 { font-size: 26px; margin: 0 0 4px; font-weight: 780; font-stretch: 118%; letter-spacing: -0.015em; line-height: 1.1; }
  .subtitle { color: var(--ink-2); margin: 0 0 10px; }
  .meta { display: flex; flex-wrap: wrap; gap: 8px; }
  .chip { font-size: 12px; color: var(--ink-2); background: var(--surface); border: 1px solid var(--border); border-radius: 999px; padding: 3px 10px; }
  .chip b { color: var(--ink); font-weight: 600; }
  button.refresh { font: inherit; font-size: 13px; border: 1px solid var(--border); background: var(--surface); color: var(--ink); border-radius: 8px; padding: 7px 12px; cursor: pointer; white-space: nowrap; }
  button.refresh:hover { border-color: var(--accent); }
  button.refresh[disabled] { opacity: .6; cursor: progress; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi, .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .kpi { padding: 14px 16px; }
  .kpi-label { color: var(--ink-2); font-size: 12.5px; }
  .kpi-value { font-size: 28px; font-weight: 720; font-stretch: 112%; margin-top: 2px; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
  .kpi-unit { font-size: 13px; font-weight: 500; color: var(--ink-2); margin-left: 5px; }
  .kpi-note { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; color: var(--ink-2); font-size: 12px; margin-top: 4px; }
  .status { display: inline-flex; align-items: center; gap: 5px; color: var(--ink); font-weight: 600; }
  .status-icon { display: inline-grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; background: var(--status); color: #fff; font-size: 10px; }
  .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .card { padding: 14px 16px; margin: 0; }
  .card-title { font-weight: 600; font-size: 14px; margin-bottom: 10px; }
  .chart-box { position: relative; }
  .caption { color: var(--ink-2); font-size: 12px; margin: 8px 0 0; }
  .table-card { margin-bottom: 16px; }
  .table-wrap { overflow: auto; max-height: 520px; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--grid); white-space: nowrap; }
  th { position: sticky; top: 0; background: var(--surface); color: var(--ink-2); font-weight: 600; font-size: 12px; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.empty { color: var(--muted); text-align: center; }
  .insights ul { margin: 0; padding-left: 18px; }
  .insights li { margin: 4px 0; }
  details.sources { margin-top: 18px; color: var(--ink-2); font-size: 12px; }
  details.sources code { font-size: 11.5px; }
  @media (max-width: 640px) { .charts { grid-template-columns: 1fr; } header { flex-direction: column; } }
</style>
</head>
<body data-artifact-id="${esc(m.id)}">
<div class="wrap">
  <header>
    <div>
      <h1>${esc(m.title)}</h1>
      ${m.subtitle ? `<p class="subtitle">${esc(m.subtitle)}</p>` : ''}
      <div class="meta">
        <span class="chip">Data as of <b>${esc(m.asOf ?? 'unknown')} UTC</b></span>
        <span class="chip">Source <b>${esc(m.serverName)}</b> via MCP</span>
        <span class="chip">Built ${esc(m.generatedAt)} UTC</span>
      </div>
    </div>
    <button class="refresh" id="refresh" hidden title="Re-run this dashboard's queries against the database">Refresh data</button>
  </header>
  ${m.kpis.length ? `<section class="kpis">${m.kpis.map(kpiCard).join('')}</section>` : ''}
  ${m.charts.length ? `<section class="charts">${m.charts.map(chartCard).join('')}</section>` : ''}
  ${m.tables.map(tableCard).join('')}
  ${m.insights.length ? `<section class="card insights"><div class="card-title">Insights</div><ul>${m.insights.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>` : ''}
  <details class="sources"><summary>Data sources: ${m.sources.length} MCP tool call${m.sources.length === 1 ? '' : 's'} (re-run on refresh)</summary>
    <ul>${m.sources.map((s) => `<li><code>${esc(s)}</code></li>`).join('')}</ul>
  </details>
</div>
<script>${chartJsSource()}</script>
<script id="fab-data" type="application/json">${scriptJson({ charts: chartData, series: SERIES, ink: INK, font: FONT })}</script>
<script>
(function () {
  var data = JSON.parse(document.getElementById('fab-data').textContent);
  var ink = data.ink, series = data.series;
  Chart.defaults.font.family = data.font;
  Chart.defaults.color = ink.muted;
  function fmt(v) { return typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : v; }
  function alpha(hex, a) { var n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'; }
  // Draw once the web font is ready, so axis labels use it too (no font: draw at once).
  var ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  ready.then(function () { data.charts.forEach(drawChart); });
  function drawChart(c, i) {
    var el = document.getElementById('chart-' + i);
    if (!el) return;
    var round = c.type === 'pie' || c.type === 'doughnut';
    var horizontal = c.type === 'horizontal_bar';
    var stacked = c.type === 'stacked_bar';
    var isLine = c.type === 'line' || c.type === 'area';
    var datasets = c.datasets.map(function (d, k) {
      var color = series[k % series.length];
      if (round) return { label: d.label, data: d.data, backgroundColor: c.labels.map(function (_, j) { return series[j % series.length]; }), borderColor: ink.surface, borderWidth: 2, hoverOffset: 4 };
      if (isLine) return { label: d.label, data: d.data, borderColor: color, backgroundColor: c.type === 'area' ? alpha(color, 0.15) : color, fill: c.type === 'area', borderWidth: 2, tension: 0.25, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12, spanGaps: true };
      return { label: d.label, data: d.data, backgroundColor: color, borderColor: ink.surface, borderWidth: stacked ? 1 : 0, borderRadius: stacked ? 0 : 4, borderSkipped: 'start', maxBarThickness: 36, categoryPercentage: 0.7, barPercentage: 0.9 };
    });
    if (c.target !== null && !round) {
      datasets.push({ type: 'line', label: c.targetLabel, data: c.labels.map(function () { return c.target; }), borderColor: ink.secondary, borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, pointHitRadius: 0, fill: false, order: -1 });
    }
    var showLegend = round || datasets.length > 1;
    var valueAxis = { beginAtZero: !isLine, stacked: stacked, grid: { color: ink.grid }, border: { color: ink.axis }, ticks: { callback: function (v) { return fmt(v); } }, title: { display: !!c.yLabel, text: c.yLabel || '', color: ink.secondary } };
    var catAxis = { stacked: stacked, grid: { display: false }, border: { color: ink.axis }, ticks: { autoSkip: true, maxRotation: 0 } };
    new Chart(el, {
      type: round ? c.type : isLine ? 'line' : 'bar',
      data: { labels: c.labels, datasets: datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        indexAxis: horizontal ? 'y' : 'x',
        interaction: round ? { mode: 'nearest', intersect: true } : { mode: 'index', intersect: false },
        plugins: {
          legend: { display: showLegend, position: round ? 'right' : 'top', align: 'start', labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true, color: ink.secondary } },
          tooltip: { callbacks: { label: function (ctx) { var v = ctx.parsed && typeof ctx.parsed === 'object' ? (horizontal ? ctx.parsed.x : ctx.parsed.y) : ctx.parsed; return ' ' + ctx.dataset.label + ': ' + fmt(v); } } }
        },
        scales: round ? {} : (horizontal ? { x: valueAxis, y: catAxis } : { x: catAxis, y: valueAxis })
      }
    });
  }
  var btn = document.getElementById('refresh');
  var id = document.body.getAttribute('data-artifact-id');
  if (location.protocol.indexOf('http') === 0 && id) {
    btn.hidden = false;
    btn.addEventListener('click', function () {
      btn.disabled = true; btn.textContent = 'Refreshing…';
      fetch('/api/artifacts/' + encodeURIComponent(id) + '/refresh', { method: 'POST' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); location.reload(); })
        .catch(function (e) { btn.disabled = false; btn.textContent = 'Refresh failed — retry'; console.error(e); });
    });
  }
})();
</script>
</body>
</html>`;
}
