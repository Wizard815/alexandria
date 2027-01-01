// The built-in home-screen panels (the Android "Alexandria panel" widget, one panel per widget):
// turn order, party HP, quick event, mana, game night, table chat, recording, inventory and the
// live transcript. Each panel is what this viewer may see in the app anyway, and its buttons do
// what this viewer may do there. They register through core/panels.ts like a mod's panels do.
//
// A button id "open:<page>" is not a press: the widget opens the app at that page of the world.
// Every other button is pressed with POST /api/worlds/:w/glance/panels/:panel/:button, which a
// widget key may reach (core/auth.ts isGlanceWrite), so each press checks the viewer again here.
import type { Deps } from '../../app.ts';
import { all, one, run, tx } from '../../core/db.ts';
import { balance, money } from '../../core/coin.ts';
import { moveTurn } from '../../core/combatTurn.ts';
import { combatViewFor } from '../../core/combatView.ts';
import { everyone, gmAnd } from '../../core/events.ts';
import { addPanelPress, addPanelSource, type Panel, type PanelLine, type PressResult } from '../../core/panels.ts';
import { DEFAULT_SETTINGS, featureSetting, type Viewer, type WorldSettings } from '../../core/policy.ts';
import { now, parseJson } from '../../core/util.ts';
import { answerQuick, isCheck } from '../../core/quickAnswer.ts';
import { canRead, currentSession, viewMessage } from '../sessionchat/chat.ts';
import { manaRules } from '../spells/index.ts';
import { poolMax, poolNow } from '../spells/mana.ts';
import { character, logEntry, saveCharacter } from '../spells/store.ts';
import { vitalsOf } from '../sheet/vitals.ts';
import { COMBAT_ORDER } from '../../core/combatView.ts';

/** The built-in panels, in the order the widget's picker lists them. */
export const BUILT_IN = ['turn-order', 'party-hp', 'quick', 'mana', 'game-night', 'chat', 'record', 'inventory', 'transcript'] as const;

const settingsOf = (d: Deps, w: string): WorldSettings => ({ ...DEFAULT_SETTINGS, ...parseJson(one<any>(d.db, 'SELECT settings FROM worlds WHERE id = ?', w)?.settings ?? '{}', {}) });
const safe = <T>(f: () => T, fallback: T): T => { try { return f(); } catch { return fallback; } };
const clip = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const nameOf = (d: Deps, w: string, aid: string | null) => (aid ? one<any>(d.db, 'SELECT COALESCE(NULLIF(m.character_name, \'\'), a.display_name) AS n FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.account_id = ?', w, aid)?.n : null) ?? '';
const hpText = (hp: number | null, max: number | null, temp = 0) => (hp === null || hp === undefined ? '?' : `${hp}${max ? ` / ${max}` : ''}${temp ? ` +${temp}` : ''}`);
const bar = (label: string, value: string, nowN: number | null | undefined, max: number | null | undefined): PanelLine =>
  (typeof nowN === 'number' && typeof max === 'number' && max > 0 ? { label, value, now: nowN, max } : { label, value });
const ago = (iso: string) => { const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const until = (iso: string) => {
  const m = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (m <= 0) return 'now';
  if (m < 60) return `in ${m} min`;
  if (m < 48 * 60) return `in ${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
  return `in ${Math.round(m / 1440)} days`;
};

// ---- the panels ----------------------------------------------------------------------------------

function turnOrder(d: Deps, w: string, self: string, gm: boolean, s: WorldSettings): Panel {
  const st = one<any>(d.db, 'SELECT active, round, turn FROM combat WHERE world_id = ?', w) ?? { active: 0, round: 1, turn: 0 };
  const order = all<any>(d.db, `SELECT id, name, account_id, hidden, hp, max_hp, temp_hp FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, w);
  const p: Panel = { id: 'turn-order', title: st.active ? `Turn order · round ${st.round}` : 'Turn order', lines: [], buttons: [] };
  if (!st.active || !order.length) {
    p.lines.push({ label: 'No fight right now', value: '' });
    if (gm) p.buttons.push({ id: 'open:combat', label: 'Combat' });
    return p;
  }
  const cur = st.turn % order.length;
  // Players see the order only when the GM shows it, and never a hidden foe; always their own line.
  const rows = order.map((x, i) => ({ x, i })).filter(({ x }) => gm || x.account_id === self || (s.initiativeVisible && !x.hidden));
  const from = Math.max(0, rows.findIndex((r) => r.i >= cur));
  for (const { x, i } of [...rows.slice(from), ...rows.slice(0, from)].slice(0, 5)) {
    const mine = x.account_id === self;
    const showHp = gm || mine;
    p.lines.push(bar(`${i === cur ? '▶ ' : ''}${x.name}${mine ? ' (you)' : ''}`, showHp ? hpText(x.hp, x.max_hp, x.temp_hp ?? 0) : i === cur ? 'up now' : '', showHp ? x.hp : null, showHp ? x.max_hp : null));
  }
  p.buttons = gm ? [{ id: 'back', label: '◀ Back' }, { id: 'next', label: 'Next ▶' }] : [{ id: 'open:live', label: 'Open' }];
  return p;
}

function partyHp(d: Deps, w: string): Panel {
  const rows = all<any>(d.db, "SELECT m.account_id FROM members m JOIN accounts a ON a.id = m.account_id WHERE m.world_id = ? AND m.role = 'player' ORDER BY COALESCE(NULLIF(m.character_name, ''), a.display_name) COLLATE NOCASE LIMIT 6", w);
  const lines = rows.map(({ account_id: aid }) => {
    // The sheet keeps HP between fights and stays in step with the combat tracker (features/sheet/vitals.ts).
    const v = safe(() => vitalsOf(d.db, w, aid), null);
    return bar(nameOf(d, w, aid), v && v.hp !== null ? hpText(v.hp, v.maxHp, v.tempHp) : 'no HP yet', v?.hp ?? null, v?.maxHp ?? null);
  });
  return { id: 'party-hp', title: 'Party HP', lines: lines.length ? lines : [{ label: 'No players yet', value: '' }], buttons: [{ id: 'open:sheets', label: 'Sheets' }] };
}

function quick(d: Deps, w: string, self: string, gm: boolean): Panel {
  const players = all<any>(d.db, "SELECT account_id FROM members WHERE world_id = ? AND role = 'player'", w).map((r) => r.account_id as string);
  const open = all<any>(d.db, `SELECT id, kind, title, prompt, audience, options FROM quick_events WHERE world_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 10`, w);
  const p: Panel = { id: 'quick', title: 'Quick event', lines: [], buttons: [] };
  for (const ev of open) {
    const aud = parseJson<string[] | 'party'>(ev.audience, []);
    const ids = aud === 'party' ? players : aud;
    const answered = all<any>(d.db, 'SELECT account_id FROM quick_responses WHERE event_id = ?', ev.id).map((r) => r.account_id as string);
    if (gm) { p.lines.push({ label: clip(ev.title || ev.kind, 40), value: `${answered.filter((a) => ids.includes(a)).length} of ${ids.length} answered` }); continue; }
    if (!ids.includes(self) || answered.includes(self)) continue;
    // The newest open one for me: its question, and how to answer it here.
    p.title = clip(ev.title || 'Quick event', 40);
    p.lines.push({ label: clip(ev.prompt, 120), value: '' });
    const options = parseJson<string[]>(ev.options, []);
    if (isCheck(ev.kind)) p.buttons.push({ id: `roll:${ev.id}`, label: 'Roll for me' });
    else options.slice(0, 2).forEach((o, i) => p.buttons.push({ id: `choice:${ev.id}:${i}`, label: clip(o, 20) }));
    if (options.length > 2) p.lines.push({ label: `${options.length} choices: open the app for the rest`, value: '' });
    return p;
  }
  if (!p.lines.length) p.lines.push({ label: gm ? 'No quick events open' : 'Nothing to answer', value: '' });
  p.buttons.push({ id: gm ? 'open:quick' : 'open:', label: 'Open' });
  return p;
}

function mana(d: Deps, w: string, self: string, s: WorldSettings): Panel | null {
  const r = manaRules(s);
  if (!r.on) return null;
  const c = character(d.db, w, self);
  const max = poolMax(c, r);
  const cur = max === null ? null : poolNow(c, max) ?? max;
  const p: Panel = { id: 'mana', title: 'Mana', lines: [bar('Mana', max === null ? 'set your level first' : `${cur} / ${max}`, cur, max)], buttons: [] };
  if (max !== null && featureSetting<boolean>(s, 'spellManaPlayerEdit') !== false) p.buttons = [{ id: 'down', label: '−1' }, { id: 'up', label: '+1' }];
  else p.buttons = [{ id: 'open:sheet', label: 'Sheet' }];
  return p;
}

function gameNight(d: Deps, w: string, self: string, s: WorldSettings): Panel | null {
  if (s.calendar === 'off') return null;
  const n = one<any>(d.db, `SELECT id, title, starts_at, ends_at, location FROM cal_sessions WHERE world_id = ? AND status = 'scheduled' AND ends_at > ? ORDER BY starts_at LIMIT 1`, w, now());
  if (!n) return { id: 'game-night', title: 'Game night', lines: [{ label: 'Nothing scheduled', value: '' }], buttons: [{ id: 'open:calendar', label: 'Calendar' }] };
  const mine = one<any>(d.db, 'SELECT answer FROM cal_rsvps WHERE session_id = ? AND account_id = ?', n.id, self)?.answer ?? null;
  const going = one<any>(d.db, `SELECT COUNT(*) AS n FROM cal_rsvps WHERE session_id = ? AND answer = 'yes'`, n.id)?.n ?? 0;
  const lines: PanelLine[] = [
    { label: clip(n.title, 40), value: until(n.starts_at) },
    { label: 'Going', value: String(going) },
    { label: 'You', value: mine === 'yes' ? 'going' : mine === 'no' ? 'not going' : mine === 'maybe' ? 'maybe' : 'not answered' },
  ];
  if (n.location) lines.splice(1, 0, { label: 'Where', value: clip(n.location, 40) });
  return { id: 'game-night', title: 'Game night', lines, buttons: [{ id: 'yes', label: 'Going' }, { id: 'no', label: "Can't" }] };
}

function chat(d: Deps, w: string, v: Viewer): Panel {
  const s = currentSession(d.db, w);
  const p: Panel = { id: 'chat', title: 'Table chat', lines: [], buttons: [{ id: 'open:chat', label: 'Open chat' }] };
  if (!s || !canRead(v, 'table')) { p.lines.push({ label: 'No session running', value: '' }); return p; }
  const rows = all<any>(d.db, `SELECT * FROM sessionchat_messages WHERE session_id = ? AND channel = 'table' AND deleted_at IS NULL ORDER BY at DESC, rowid DESC LIMIT 8`, s.id).reverse();
  for (const m of rows) {
    const out = viewMessage(d.db, m, v, w);
    const text = out.kind === 'roll' && out.roll ? `rolled ${(out.roll as any).total}` : clip(String(out.body).replace(/\[\[page:[^|\]]+\|([^\]]*)\]\]/g, '$1').replace(/[*_`>#]/g, ''), 90);
    if (text) p.lines.push({ label: nameOf(d, w, m.author_id) || 'Someone', value: text });
  }
  p.lines = p.lines.slice(-4);
  if (!p.lines.length) p.lines.push({ label: 'Nothing said yet', value: '' });
  return p;
}

function record(d: Deps, w: string, gm: boolean): Panel {
  const rec = safe(() => one<any>(d.db, 'SELECT name, started_at FROM audio_sessions WHERE world_id = ? AND stopped_at IS NULL ORDER BY started_at DESC', w), null);
  const game = safe(() => currentSession(d.db, w), null);
  const mics = safe(() => one<any>(d.db, 'SELECT COUNT(*) AS n FROM audio_mics WHERE world_id = ?', w)?.n ?? 0, 0);
  const lines: PanelLine[] = [
    { label: 'Recording', value: rec ? `on · ${ago(rec.started_at)}` : 'off' },
    { label: 'Session', value: game ? clip(game.title, 30) : 'not running' },
  ];
  if (gm) lines.push({ label: 'Table mics', value: String(mics) });
  return { id: 'record', title: rec ? '● Recording' : 'Recording', lines, buttons: [{ id: 'open:recordings', label: rec ? 'Open' : 'Record' }] };
}

function inventory(d: Deps, w: string, self: string, gm: boolean, s: WorldSettings): Panel {
  const owner = gm ? 'party' : self;
  const lines: PanelLine[] = [];
  if (!gm || s.partyPurse) lines.push({ label: gm ? 'Party pouch' : 'Coin', value: safe(() => money(balance(d.db, w, owner)), '0') });
  for (const it of all<any>(d.db, `SELECT name, qty FROM items WHERE world_id = ? AND owner = ? AND status = 'approved' ORDER BY updated_at DESC LIMIT 4`, w, owner)) {
    lines.push({ label: clip(it.name, 40), value: it.qty !== 1 ? `×${it.qty}` : '' });
  }
  if (lines.length < 2) lines.push({ label: 'Nothing in the pack', value: '' });
  return { id: 'inventory', title: gm ? 'Party inventory' : 'Inventory', lines, buttons: [{ id: gm ? 'open:items' : 'open:inventory', label: 'Open' }] };
}

function transcript(d: Deps, w: string, gm: boolean): Panel {
  const s = safe(() => one<any>(d.db, 'SELECT id, name, stopped_at FROM audio_sessions WHERE world_id = ? ORDER BY started_at DESC LIMIT 1', w), null);
  const p: Panel = { id: 'transcript', title: 'Transcript', lines: [], buttons: [{ id: 'open:recordings', label: 'Open' }] };
  if (!s) { p.lines.push({ label: 'No recording yet', value: '' }); return p; }
  p.title = s.stopped_at ? `Transcript · ${clip(s.name, 24)}` : 'Transcript · live';
  // Players read only the lines the GM (or the auto rule) left for players, as on the Recordings page.
  const rows = all<any>(d.db, `SELECT speaker_account, speaker_label, text FROM audio_lines WHERE session_id = ? ${gm ? '' : "AND audience = 'players'"} ORDER BY start_ms DESC, id DESC LIMIT 4`, s.id).reverse();
  for (const l of rows) p.lines.push({ label: (l.speaker_account ? nameOf(d, w, l.speaker_account) : l.speaker_label) || 'Someone', value: clip(l.text, 100) });
  if (!p.lines.length) p.lines.push({ label: 'Nothing transcribed yet', value: '' });
  return p;
}

/** Every built-in panel this viewer gets. */
export function builtInPanels(d: Deps, w: string, self: string, gm: boolean): Panel[] {
  const s = settingsOf(d, w);
  const v: Viewer = { accountId: self, role: gm ? 'gm' : 'player' } as Viewer;
  const out: (Panel | null)[] = [
    safe(() => turnOrder(d, w, self, gm, s), null),
    gm ? safe(() => partyHp(d, w), null) : null,
    safe(() => quick(d, w, self, gm), null),
    gm ? null : safe(() => mana(d, w, self, s), null),
    safe(() => gameNight(d, w, self, s), null),
    safe(() => chat(d, w, v), null),
    safe(() => record(d, w, gm), null),
    safe(() => inventory(d, w, self, gm, s), null),
    // Guests have no recordings page either.
    roleOf(d, w, self) === 'guest' ? null : safe(() => transcript(d, w, gm), null),
  ];
  return out.filter((p): p is Panel => !!p).map((p) => ({ place: 'own', ...p }));
}

// ---- presses ----------------------------------------------------------------------------------

const roleOf = (d: Deps, w: string, aid: string) => one<any>(d.db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', w, aid)?.role as string | undefined;

function pressTurn(d: Deps, w: string, aid: string, button: string): PressResult {
  if (roleOf(d, w, aid) !== 'gm') return { ok: false, text: 'Only the GM moves the turn on' };
  if (button !== 'next' && button !== 'back') return { ok: false, text: 'No such button' };
  const st = one<any>(d.db, 'SELECT active FROM combat WHERE world_id = ?', w);
  if (!st?.active) return { ok: false, text: 'No fight right now' };
  const r = moveTurn(d.db, w, aid, button === 'back');
  const s = settingsOf(d, w);
  d.hub.emitPer(w, 'combat', (v) => combatViewFor(d.db, w, v, s));
  const cv = one<any>(d.db, 'SELECT round, turn FROM combat WHERE world_id = ?', w);
  const order = all<any>(d.db, `SELECT name FROM combatants WHERE world_id = ? ORDER BY ${COMBAT_ORDER}`, w);
  const up = order.length ? order[cv.turn % order.length].name : '?';
  return { ok: true, text: `Round ${cv.round}: ${up}${r.deathSaveDue ? ` (death save due)` : ''}` };
}

function pressQuick(d: Deps, w: string, aid: string, button: string): PressResult {
  const role = roleOf(d, w, aid);
  if (role !== 'player' && role !== 'gm') return { ok: false, text: 'Guests can only read' };
  const m = /^(roll):([A-Za-z0-9_-]+)$|^choice:([A-Za-z0-9_-]+):(\d)$/.exec(button);
  if (!m) return { ok: false, text: 'No such button' };
  try {
    const ev = answerQuick(d, w, aid, m[2] ?? m[3], m[1] ? {} : { choice: Number(m[4]) });
    const mine = one<any>(d.db, 'SELECT roll, total FROM quick_responses WHERE event_id = ? AND account_id = ?', ev.id, aid);
    return { ok: true, text: m[1] ? `Rolled ${mine?.total ?? mine?.roll ?? ''}. Your GM sees it.` : 'Answered.' };
  } catch (e: any) { return { ok: false, text: e?.status === 409 ? 'Too late: this one is closed' : e?.message ?? 'Could not answer' }; }
}

function pressMana(d: Deps, w: string, aid: string, button: string): PressResult {
  if (roleOf(d, w, aid) !== 'player') return { ok: false, text: 'Only a player changes their own mana here' };
  if (button !== 'up' && button !== 'down') return { ok: false, text: 'No such button' };
  const s = settingsOf(d, w);
  const r = manaRules(s);
  if (!r.on) return { ok: false, text: 'Mana is off in this world' };
  if (featureSetting<boolean>(s, 'spellManaPlayerEdit') === false) return { ok: false, text: 'The GM changes mana in this world' };
  const out = tx(d.db, () => {
    const c = character(d.db, w, aid);
    const max = poolMax(c, r);
    if (max === null) return null;
    const cur = poolNow(c, max) ?? max;
    const next = Math.max(0, Math.min(max, cur + (button === 'up' ? 1 : -1)));
    if (next !== cur) {
      saveCharacter(d.db, w, aid, { mana: next });
      logEntry(d.db, w, aid, 'adjust', aid, { amount: next - cur, manaAfter: next, note: 'Changed on the home-screen widget' });
    }
    return { cur, next, max };
  });
  if (!out) return { ok: false, text: 'Set your character level first' };
  if (out.next !== out.cur) {
    run(d.db, 'INSERT INTO audit (world_id, account_id, action, detail, at) VALUES (?, ?, ?, ?, ?)', w, aid, 'spells.mana.player', `${out.cur} -> ${out.next} (widget)`, now());
    d.hub.emit(w, 'spells-char', { accountId: aid }, gmAnd(aid));
    d.hub.emit(w, 'sheet', { accountId: aid }, gmAnd(aid));
  }
  return { ok: true, text: `Mana ${out.next} / ${out.max}` };
}

function pressRsvp(d: Deps, w: string, aid: string, button: string): PressResult {
  const role = roleOf(d, w, aid);
  if (role !== 'player' && role !== 'gm') return { ok: false, text: 'Guests can only read' };
  if (button !== 'yes' && button !== 'no') return { ok: false, text: 'No such button' };
  if (settingsOf(d, w).calendar === 'off') return { ok: false, text: 'The calendar is off in this world' };
  const n = one<any>(d.db, `SELECT id FROM cal_sessions WHERE world_id = ? AND status = 'scheduled' AND ends_at > ? ORDER BY starts_at LIMIT 1`, w, now());
  if (!n) return { ok: false, text: 'Nothing scheduled' };
  run(d.db, `INSERT INTO cal_rsvps (session_id, account_id, answer, at) VALUES (?, ?, ?, ?)
    ON CONFLICT (session_id, account_id) DO UPDATE SET answer = excluded.answer, at = excluded.at`, n.id, aid, button, now());
  d.hub.emit(w, 'rsvp', { sessionId: n.id, accountId: aid, answer: button }, everyone);
  return { ok: true, text: button === 'yes' ? 'You are going' : 'Marked as not going' };
}

let registered = false;
/** Register the built-in panels (once; features/glance calls this when it loads). */
export function registerBuiltInPanels() {
  if (registered) return;
  registered = true;
  addPanelSource((d, w, aid, gm) => builtInPanels(d, w, aid, gm));
  addPanelPress('turn-order', (d, w, aid, _p, b) => pressTurn(d, w, aid, b));
  addPanelPress('quick', (d, w, aid, _p, b) => pressQuick(d, w, aid, b));
  addPanelPress('mana', (d, w, aid, _p, b) => pressMana(d, w, aid, b));
  addPanelPress('game-night', (d, w, aid, _p, b) => pressRsvp(d, w, aid, b));
}
