/** The coins a world uses: 'gsc', 'all', 'gold', or a list like 'pp,gp,sp,cp' (the server's core/money.ts). */
export type CoinMode = string;
export const COIN_CP: Record<string, number> = { pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1 };
const NAMED_COINS: Record<string, string[]> = { gsc: ['gp', 'sp', 'cp'], all: ['pp', 'gp', 'ep', 'sp', 'cp'], gold: ['gp'] };
/** The coins in use, largest first. */
export function coinList(mode: CoinMode): string[] {
  if (NAMED_COINS[mode]) return NAMED_COINS[mode];
  const got = String(mode ?? '').split(',');
  const out = NAMED_COINS.all.filter((k) => got.includes(k));
  return out.length ? out : NAMED_COINS.gsc;
}
// Coins are stored in copper. Show them the way the world counts them. What the smallest coin cannot pay is a decimal of it.
export function coins(cp: number, mode: CoinMode = 'gsc'): string {
  const list = coinList(mode);
  const small = list[list.length - 1];
  let n = Math.abs(Math.round(cp));
  const parts: string[] = [];
  for (const k of list) {
    const q = k === small ? n / COIN_CP[k] : Math.floor(n / COIN_CP[k]);
    if (q) parts.push(`${q.toLocaleString(undefined, { maximumFractionDigits: 3 })} ${k}`);
    n -= Math.floor(q) * COIN_CP[k];
  }
  return (cp < 0 ? '−' : '') + (parts.join(' ') || `0 ${small}`);
}

/** A price as people quote it: "15 gp", never "1 pp 5 gp". Platinum and electrum are for purses, unless gold is not in use. */
export function price(cp: number, mode: CoinMode = 'gsc'): string {
  const l = coinList(mode);
  return coins(cp, l.includes('gp') ? l.filter((k) => k !== 'pp' && k !== 'ep').join(',') : mode);
}

/** "12 gp 5 sp" or "-3sp" → copper. Plain numbers are gold. */
export function parseCoins(s: string): number | null {
  const t = s.trim().toLowerCase().replace(/,/g, '');
  if (!t) return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 100);
  const sign = t.startsWith('-') || t.startsWith('−') ? -1 : 1;
  const rates: Record<string, number> = { pp: 1000, gp: 100, ep: 50, sp: 10, cp: 1 };
  let total = 0;
  let found = false;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(pp|gp|ep|sp|cp)/g)) { total += Number(m[1]) * rates[m[2]]; found = true; }
  return found ? sign * Math.round(total) : null;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function dateLong(iso: string): string {
  return new Date(iso).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

export function timeShort(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
