// The colours of the high-contrast and colour-blind safe looks, and the maths that checks them. Pure data and functions
// (no DOM, no React), so librarian/test/accessibility.test.ts measures the very values the page uses.
// The tokens are the theme's own (web/src/theme.css); a palette only replaces them, so every page follows.

export type Contrast = 'off' | 'dark' | 'light';
export type Colours = 'off' | 'redgreen' | 'blueyellow';
export type Tokens = Record<string, string>;

/** .t-fantasy in theme.css, the part of it that colour-blind palettes are read against. A test keeps it in step. */
export const BASE: Tokens = {
  bg: '#12161F', panel: '#1C222D', 'panel-2': '#232A37', side: '#171C26', input: '#12161F', text: '#EDE3CF', accent: '#D9B26A', 'on-accent': '#12161F',
};

/** High contrast: every text colour is at least 7:1 on every surface (WCAG AAA), lines at least 3:1. */
export const HIGH: Record<Exclude<Contrast, 'off'>, Tokens> = {
  dark: {
    bg: '#000000', panel: '#0B0B0B', 'panel-2': '#181818', side: '#000000', input: '#000000', line: '#9A9A9A', 'line-strong': '#FFFFFF',
    text: '#FFFFFF', muted: '#E6E6E6', faint: '#CFCFCF', accent: '#FFD75E', 'accent-strong': '#FFE999', 'accent-bg': '#2B2300', 'on-accent': '#000000',
    danger: '#FF9C94', 'danger-text': '#FFB8B2', 'danger-bg': '#2A0000', ok: '#7CE38B', 'ok-text': '#A6F0B0', 'ok-bg': '#002A0A', teal: '#7FE8DA', 'teal-bg': '#002622',
  },
  light: {
    bg: '#FFFFFF', panel: '#FFFFFF', 'panel-2': '#F1F1F1', side: '#FFFFFF', input: '#FFFFFF', line: '#6B6B6B', 'line-strong': '#000000',
    text: '#000000', muted: '#2E2E2E', faint: '#404040', accent: '#5C3D00', 'accent-strong': '#4A3000', 'accent-bg': '#FFF2CC', 'on-accent': '#FFFFFF',
    danger: '#8F0000', 'danger-text': '#7A0000', 'danger-bg': '#FFECEA', ok: '#00531A', 'ok-text': '#004A17', 'ok-bg': '#E5F7E9', teal: '#004F49', 'teal-bg': '#E2F5F2',
  },
};

/** "Good" and "bad" for people who mix up colours, for each background: the usual look, high contrast dark and light. */
export const STATE: Record<Exclude<Colours, 'off'>, Record<Contrast, Tokens>> = {
  // Red and green look alike: blue is good, orange is bad, and gold turns pale so it is not taken for orange.
  redgreen: {
    off: { ok: '#4C9BE8', 'ok-text': '#9CCBFF', 'ok-bg': '#14283F', danger: '#F5822A', 'danger-text': '#FFB877', 'danger-bg': '#3A2208', accent: '#F2E3AE', 'accent-strong': '#FBF1CC', teal: '#C9BDF5', 'teal-bg': '#262238' },
    dark: { ok: '#7FBFFF', 'ok-text': '#A9D4FF', 'ok-bg': '#001F3D', danger: '#FF9A3D', 'danger-text': '#FFBE85', 'danger-bg': '#2E1600', accent: '#FFF3B0', 'accent-strong': '#FFF8D6', teal: '#D6CCFF', 'teal-bg': '#1C1633' },
    light: { ok: '#00429D', 'ok-text': '#003A8C', 'ok-bg': '#E3EEFF', danger: '#8A3A00', 'danger-text': '#7A3300', 'danger-bg': '#FFEFE0', teal: '#4A2A9C', 'teal-bg': '#EFEAFF' },
  },
  // Blue and yellow look alike: a light sea green is good, red is bad.
  blueyellow: {
    off: { ok: '#2FA98C', 'ok-text': '#7FE0C6', 'ok-bg': '#12302A', danger: '#F0605A', 'danger-text': '#FF9D98', 'danger-bg': '#3A1716', accent: '#F0DDD0', 'accent-strong': '#FBEFE7' },
    dark: { ok: '#5FE3C0', 'ok-text': '#8FF0D6', 'ok-bg': '#00291F', danger: '#FF8A84', 'danger-text': '#FFACA7', 'danger-bg': '#300505', accent: '#FFE9DC', 'accent-strong': '#FFF4EC' },
    light: { ok: '#005744', 'ok-text': '#004D3C', 'ok-bg': '#E0F6EF', danger: '#9A0010', 'danger-text': '#83000E', 'danger-bg': '#FFEBEC' },
  },
};

/** The tokens a choice changes, or null when nothing changes. */
export function tokensFor(contrast: Contrast, colours: Colours): Tokens | null {
  if (contrast === 'off' && colours === 'off') return null;
  return { ...(contrast === 'off' ? {} : HIGH[contrast]), ...(colours === 'off' ? {} : STATE[colours][contrast]) };
}

/** Every colour the page ends up with, for the checks. */
export const resolved = (contrast: Contrast, colours: Colours): Tokens => ({ ...BASE, ...tokensFor(contrast, colours) });

// ---- the maths ----
const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linear = (hex: string) => rgb(hex).map(lin) as [number, number, number];

/** WCAG 2.x contrast ratio of two colours, 1 to 21. */
export function ratio(a: string, b: string): number {
  const l = [a, b].map((h) => { const [r, g, bl] = linear(h); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; }).sort((x, y) => y - x);
  return (l[0] + 0.05) / (l[1] + 0.05);
}

export type Sight = 'protan' | 'deutan' | 'tritan';
// Machado, Oliveira and Fernandes (2009), full strength, on linear RGB.
const SIM: Record<Sight, number[][]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const lab = ([r, g, b]: number[]): [number, number, number] => {
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
/** How far apart two colours look (CIE Lab distance) to someone with this sight. Under about 20 they are easy to mix up. */
export function apart(a: string, b: string, sight?: Sight): number {
  const see = (hex: string) => { const c = linear(hex); return lab(sight ? SIM[sight].map((row) => Math.min(1, Math.max(0, row[0] * c[0] + row[1] * c[1] + row[2] * c[2]))) : c); };
  const p = see(a), q = see(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
