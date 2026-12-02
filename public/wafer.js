// The wafer map, shared by the app and the sign-in page. A wafer with its notch,
// gridded into dies the way a prober sees it. Dies are numbered in the prober's
// serpentine stepping order (row by row, alternating direction), which drives
// both the probe animation and the "working" avatar.

const SVGNS = 'http://www.w3.org/2000/svg';

export function seeded(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

export function wafer({ cells, className, final }) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '-50 -50 100 100');
  svg.setAttribute('role', 'presentation');
  if (className) svg.setAttribute('class', className);
  const id = `notch-${Math.random().toString(36).slice(2, 8)}`;
  svg.innerHTML = `<defs><mask id="${id}"><circle r="49" fill="#fff"/><path d="M-3.2 49.5 L0 45 L3.2 49.5 Z" fill="#000"/></mask></defs>`;
  const g = document.createElementNS(SVGNS, 'g');
  g.setAttribute('mask', `url(#${id})`);
  const disc = document.createElementNS(SVGNS, 'circle');
  disc.setAttribute('r', '49');
  disc.setAttribute('class', 'wafer-disc');
  g.append(disc);

  const pitch = 92 / cells;
  const size = pitch * 0.84;
  const edge = 45.5; // usable radius (edge exclusion)
  const rand = seeded(cells * 7919);
  let order = 0;
  for (let row = 0; row < cells; row++) {
    const cols = [...Array(cells).keys()];
    if (row % 2) cols.reverse(); // serpentine
    for (const col of cols) {
      const x = -46 + col * pitch;
      const y = -46 + row * pitch;
      const corners = [[x, y], [x + pitch, y], [x, y + pitch], [x + pitch, y + pitch]];
      if (!corners.every(([cx, cy]) => Math.hypot(cx, cy) <= edge)) continue;
      const r = document.createElementNS(SVGNS, 'rect');
      r.setAttribute('x', (x + (pitch - size) / 2).toFixed(2));
      r.setAttribute('y', (y + (pitch - size) / 2).toFixed(2));
      r.setAttribute('width', size.toFixed(2));
      r.setAttribute('height', size.toFixed(2));
      r.setAttribute('rx', (size * 0.12).toFixed(2));
      r.setAttribute('class', 'die-cell');
      r.style.setProperty('--i', String(order));
      if (final) {
        const d = Math.hypot(x + pitch / 2, y + pitch / 2) / edge; // 0 centre … 1 edge
        r.style.setProperty('--d', `${order * 4}ms`);
        r.style.setProperty('--c', final(d, rand()));
      }
      g.append(r);
      order++;
    }
  }
  svg.append(g);
  return svg;
}

// Yield-map colouring for the welcome wafer: good die in two silicon tones,
// with failing die (amber) clustering toward the edge, as real bin maps do.
export const yieldMap = (d, r) => {
  const failP = 0.025 + Math.max(0, d - 0.72) * 1.3;
  if (r < failP) return 'var(--amber)';
  return r < 0.5 + d * 0.3 ? 'var(--die-2)' : 'var(--die)';
};

