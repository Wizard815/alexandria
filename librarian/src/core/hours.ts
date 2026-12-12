// Opening hours on the world clock, for anything a party can walk into: a casino, a shop, a temple, a bar.
// One shape everywhere, so a place reads the same wherever it is shown:
//
//   { always: true }                      open all day and night
//   { always: false, from: 480, to: 1140 } open 8 AM to 7 PM (minutes after midnight)
//   { always: false, from: 1080, to: 240 } open 6 PM to 4 AM: past midnight is fine
//
// Days on the world clock are always 24 hours of 60 minutes (clock/calendar.ts), so the minute of the day is
// `clockMinutes % 1440`. Pure: no database, no clock reads.

export interface Hours { always: boolean; from: number; to: number }

export const DAY = 1440;
export const ALWAYS: Hours = { always: true, from: 0, to: 0 };

const mod = (m: number) => ((Math.round(m) % DAY) + DAY) % DAY;

/** Whatever came in (JSON text, a body, null): good hours, or open all day and night. Accepts "HH:MM" strings too. */
export function cleanHours(v: unknown): Hours {
  const x = typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v;
  if (!x || typeof x !== 'object') return ALWAYS;
  const o = x as Record<string, unknown>;
  const min = (t: unknown): number | null => {
    if (typeof t === 'number' && Number.isFinite(t)) return mod(t);
    const m = typeof t === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(t.trim()) : null;
    return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const from = min(o.from), to = min(o.to);
  if (o.always === true || from === null || to === null || from === to) return ALWAYS;
  return { always: false, from, to };
}

/** Open at this point on the world clock (its minutes, or the minute of the day)? */
export function openAt(h: Hours, clockMinutes: number): boolean {
  if (h.always) return true;
  const m = mod(clockMinutes);
  return h.from < h.to ? m >= h.from && m < h.to : m >= h.from || m < h.to;
}

/** Minutes until it next opens (0 when open now). */
export function opensIn(h: Hours, clockMinutes: number): number {
  if (openAt(h, clockMinutes)) return 0;
  return mod(h.from - mod(clockMinutes));
}

/** Minutes until it next closes (Infinity when always open). */
export function closesIn(h: Hours, clockMinutes: number): number {
  if (h.always) return Infinity;
  if (!openAt(h, clockMinutes)) return 0;
  return mod(h.to - mod(clockMinutes)) || DAY;
}

/** "7 PM", "6:30 AM", "midnight", "noon". */
export function clockWord(m: number): string {
  const x = mod(m), h = Math.floor(x / 60), mm = x % 60;
  if (x === 0) return 'midnight';
  if (x === 720) return 'noon';
  return `${h % 12 || 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Open all day and night" or "8 AM to 7 PM". */
export function hoursLabel(h: Hours): string {
  return h.always ? 'Open all day and night' : `${clockWord(h.from)} to ${clockWord(h.to)}`;
}

/** What a closed sign says: "Closed. Opens at 6 PM." */
export function closedSign(h: Hours): string {
  return `Closed. Opens at ${clockWord(h.from)}.`;
}
