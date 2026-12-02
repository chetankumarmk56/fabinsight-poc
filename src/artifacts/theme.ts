// One palette for dashboards and decks: the validated reference palette from the
// dataviz guidance (categorical slots in fixed order, reserved status colours,
// recessive chrome). Categorical slots are assigned in order and never cycled.

export const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];

export const INK = {
  primary: '#0b0b0b',
  secondary: '#52514e',
  muted: '#898781',
  surface: '#fcfcfb',
  page: '#f9f9f7',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  border: 'rgba(11,11,11,0.10)',
};

export const STATUS: Record<string, { color: string; icon: string; label: string }> = {
  good: { color: '#0ca30c', icon: '✓', label: 'On track' },
  warning: { color: '#fab219', icon: '!', label: 'Watch' },
  critical: { color: '#d03b3b', icon: '✕', label: 'Action needed' },
};

// Archivo is served by the POC at /fonts/archivo.woff2; a dashboard opened from disk falls back to the system sans.
export const FONT = '"Archivo", system-ui, -apple-system, "Segoe UI", sans-serif';
