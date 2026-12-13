// The world calendar page, for the GM and players: the in-world calendar by
// year, month, week or day, with each day's moons, the events this person may
// see, and what the party did (from session logs the GM published). Anyone but
// a guest adds their own events: private (only them, plus whoever they share
// it with), or for the whole party; a GM also makes GM-only events. Events
// carry tags, and the search box finds events and logged days by words or tag.
// The server decides who sees what; this page only shows what it is sent.
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { ErrorBox, Field, Loading, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { KINDS, type WEvent } from './shared.tsx';
import './calendar.css';

interface MoonNow { name: string; phase: string; fraction: number }
interface Day {
  day: number; month: number; year: number; monthName: string; start: number; intercalary: boolean;
  weekday: string | null; weekdayIndex: number | null; season: string | null; today: boolean; past: boolean; moons: MoonNow[];
}
interface LogLine { id: string; minutes: number; label: string; kind: string; text: string; who: string | null; whoName: string | null; entryId: string; session: number; sessionTitle: string }
interface MonthMeta { name: string; days: number; intercalary: boolean }
interface DaysView { calendarName: string; weekdays: string[]; months: MonthMeta[]; yearSuffix: string | null; from: number; to: number; days: Day[]; events: WEvent[]; log: LogLine[]; now: number }
interface MoonsAhead { now: MoonNow[]; next: { moon: string; phase: string; label: string; daysAway: number }[] }
interface Found { events: (WEvent & { daysAway: number })[]; log: LogLine[] }

type View = 'year' | 'month' | 'week' | 'day';
const VIEWS: [View, string][] = [['year', 'Year'], ['month', 'Month'], ['week', 'Week'], ['day', 'Day']];
const DAY = 1440;
const LOG_ICON: Record<string, string> = { went: 'fa-shoe-prints', did: 'fa-hand', met: 'fa-comments', rest: 'fa-bed' };

/** A moon drawn lit by its phase: 0 new, 0.5 full. Waxing is lit on the right. */
export function MoonIcon({ fraction, size = 16, title }: { fraction: number; size?: number; title?: string }) {
  const r = size / 2 - 1, c = size / 2;
  const k = Math.cos(2 * Math.PI * fraction);
  const waxing = fraction < 0.5;
  const outer = waxing ? 1 : 0;
  const inner = waxing ? (k > 0 ? 0 : 1) : (k > 0 ? 1 : 0);
  const lit = Math.abs(fraction - 0.5) < 0.02
    ? <circle cx={c} cy={c} r={r} className="moon-lit" />
    : <path className="moon-lit" d={`M ${c} ${c - r} A ${r} ${r} 0 0 ${outer} ${c} ${c + r} A ${Math.abs(k) * r} ${r} 0 0 ${inner} ${c} ${c - r} Z`} />;
  return (
    <svg className="moon-icon" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={title}>
      {title && <title>{title}</title>}
      <circle cx={c} cy={c} r={r} className="moon-dark" />
      {fraction > 0.02 && fraction < 0.98 && lit}
    </svg>
  );
}

const visLabel = (e: WEvent) => (e.visibility === 'party' ? 'Party' : e.visibility === 'gm' ? 'GM only' : e.mine ? (e.sharedWith.length ? 'Shared' : 'Only me') : `From ${e.createdByName ?? 'someone'}`);
const hhmm = (m: number) => { const x = ((m % DAY) + DAY) % DAY; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const KIND_NAME: Record<string, string> = { holiday: 'Holiday', deadline: 'Deadline', quest: 'Quest', travel: 'Travel', rest: 'Rest', session: 'Session', reminder: 'Reminder', custom: 'Other' };
const yearLabel = (y: number, suffix: string | null) => (suffix ? `${y} ${suffix}` : String(y));

/** Which of `days` each event and log line falls on (a multi-day event shows on every day it lasts). */
function spread(days: Day[], events: WEvent[], log: LogLine[]) {
  const ev = new Map<number, WEvent[]>(), lg = new Map<number, LogLine[]>();
  if (!days.length) return { ev, lg };
  const first = days[0].start, n = days.length;
  for (const e of events) {
    const s = e.occursAt ?? e.start;
    const end = e.occursEnd ?? e.end ?? s;
    const a = Math.floor((s - first) / DAY), b = Math.floor((Math.max(s, end - 1) - first) / DAY);
    for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) ev.set(i, [...(ev.get(i) ?? []), e]);
  }
  for (const l of log) { const i = Math.floor((l.minutes - first) / DAY); if (i >= 0 && i < n) lg.set(i, [...(lg.get(i) ?? []), l]); }
  return { ev, lg };
}

export default function WorldCalendar({ embedded }: { embedded?: boolean } = {}) {
  const { w, isGM } = useWorld();
  const [view, setView] = useState<View>('month');
  /** The chosen day: its start in world minutes, with its year and month. null: today. */
  const [anchor, setAnchor] = useState<{ start: number; year: number; month: number } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; r: Found } | null>(null);
  const searchAct = useAction();
  const moons = useLoad<MoonsAhead>(() => w.call('GET', '/clock/moons'), [w], ['clock']);
  const tags = useLoad<{ tag: string; count: number }[]>(() => w.call('GET', '/clock/tags'), [w], ['world-event']);
  const today = useLoad<DaysView>(() => w.call('GET', '/clock/days', undefined, { days: '1' }), [w], ['clock']);
  const t = today.data?.days[0];
  const a = anchor ?? (t ? { start: t.start, year: t.year, month: t.month } : null);
  const W = today.data?.weekdays.length || 7;

  // What to load for the view: one request for the days it shows.
  const params = useMemo((): Record<string, string> | null => {
    if (!a || !today.data) return null;
    if (view === 'year') return { year: String(a.year) };
    if (view === 'month') return { from: `${a.year}-${a.month}-1`, days: String(today.data.months[a.month - 1]?.days ?? 30) };
    if (view === 'week') return { from: String(a.start - (W - 1) * DAY), days: String(2 * W - 1) };
    return { from: String(a.start), days: '1' };
  }, [view, a?.start, a?.year, a?.month, today.data, W]); // eslint-disable-line react-hooks/exhaustive-deps
  const range = useLoad<DaysView | null>(() => (params ? w.call('GET', '/clock/days', undefined, params) : Promise.resolve(null)), [w, JSON.stringify(params)], ['clock', 'world-event', 'sessionlog']);
  // The last answer may be for the view before: wait for the one that fits this view.
  const want = params ? (params.year ? today.data!.months.reduce((n, m) => n + m.days, 0) : Number(params.days)) : 0;
  const raw = range.data && range.data.days.length === want && (!params?.year || range.data.days[0]?.year === Number(params.year)) ? range.data : null;

  // The week: the run of days that holds the chosen day, from the first weekday.
  const shown: Day[] = useMemo(() => {
    if (!raw || !a) return [];
    if (view !== 'week') return raw.days;
    const i = raw.days.findIndex((d) => d.start === a.start);
    const d = raw.days[i];
    if (!d) return raw.days.slice(0, W);
    const from = d.weekdayIndex === null ? i : i - d.weekdayIndex;
    return raw.days.slice(from, from + W);
  }, [raw, view, a?.start, W]); // eslint-disable-line react-hooks/exhaustive-deps
  const { ev, lg } = useMemo(() => spread(shown, raw?.events ?? [], raw?.log ?? []), [shown, raw]);

  useEffect(() => { setDraft(null); }, [view, a?.start]);
  const selIndex = shown.findIndex((d) => d.start === (selected ?? a?.start));
  const sel = selIndex >= 0 ? shown[selIndex] : null;

  const pick = (d: Day) => { setSelected(d.start); setDraft(null); setFound(null); };
  const open = (d: Day, v: View = 'day') => { setAnchor({ start: d.start, year: d.year, month: d.month }); setSelected(d.start); setView(v); setFound(null); };
  const goDay = (d: Day | undefined, v?: View) => { if (!d) return; setAnchor({ start: d.start, year: d.year, month: d.month }); setSelected(d.start); if (v) setView(v); };
  const jump = (minutes: number, v: View = 'day') => {
    void w.call<DaysView>('GET', '/clock/days', undefined, { from: String(Math.floor(minutes / DAY) * DAY), days: '1' }).then((r) => { goDay(r.days[0], v); setFound(null); });
  };
  const jumpTo = (year: number, month: number) => {
    void w.call<DaysView>('GET', '/clock/days', undefined, { from: `${year}-${month}-1`, days: '1' }).then((r) => goDay(r.days[0]));
  };
  const step = (dir: -1 | 1) => {
    if (!a || !today.data) return;
    const n = today.data.months.length;
    if (view === 'year') return jumpTo(a.year + dir, 1);
    if (view === 'month') {
      let y = a.year, m = a.month + dir;
      if (m < 1) { y--; m = n; } else if (m > n) { y++; m = 1; }
      return jumpTo(y, m);
    }
    jump(a.start + dir * (view === 'week' ? W : 1) * DAY, view);
  };
  const search = (q: string) => searchAct.run(async () => {
    const s = q.trim();
    if (!s) { setFound(null); return; }
    const tag = /^#\S+$/.test(s) ? s.slice(1) : null;
    const r = await w.call<Found>('GET', '/clock/search', undefined, tag ? { tag } : { q: s });
    setFound({ q: s, r });
  });
  const byTag = (tag: string) => { setQuery(`#${tag}`); void search(`#${tag}`); };

  const page = embedded ? 'world-cal' : 'page wide world-cal';
  if (!today.data || !a) return <div className={page}><ErrorBox error={today.error ?? range.error} /><Loading /></div>;
  const suffix = today.data.yearSuffix;
  const first = shown[0], last = shown[shown.length - 1];
  const title = view === 'year' ? yearLabel(a.year, suffix)
    : view === 'month' ? `${today.data.months[a.month - 1]?.name ?? ''} ${yearLabel(a.year, suffix)}`
    : view === 'week' ? (first && last ? `${first.day} ${first.monthName} to ${last.day} ${last.monthName} ${yearLabel(last.year, suffix)}` : '')
    : first ? `${first.weekday ? `${first.weekday}, ` : ''}${first.day} ${first.monthName} ${yearLabel(first.year, suffix)}` : '';
  const H = embedded ? 'h2' : 'h1';
  const dayLog = lg.get(selIndex) ?? [];
  const dayEvents = ev.get(selIndex) ?? [];

  const usedKinds = KINDS.filter((k) => [...ev.values()].some((es) => es.some((e) => e.kind === k)));
  return (
    <div className={page}>
      <div className="row between wcal-head">
        <div>
          <H style={{ margin: 0 }}>{title}</H>
          <div className="small muted">{today.data.calendarName}{t ? ` · today is ${t.day} ${t.monthName} ${yearLabel(t.year, suffix)}` : ''}</div>
        </div>
        <div className="row wcal-bar">
          <div className="tabs" role="tablist" aria-label="Calendar view">
            {VIEWS.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={view === v} className={`btn small${view === v ? ' on' : ''}`} onClick={() => setView(v)}>{l}</button>)}
          </div>
          <button className="btn" onClick={() => step(-1)} aria-label={`Previous ${view}`}>‹</button>
          <button className="btn" disabled={!anchor && !selected} onClick={() => { setAnchor(null); setSelected(null); }} aria-label="Today" title="Today"><i className="fa-solid fa-calendar-day" aria-hidden="true" /><span className="wcal-today-word"> Today</span></button>
          <button className="btn" onClick={() => step(1)} aria-label={`Next ${view}`}>›</button>
        </div>
      </div>
      <form className="row wcal-search" role="search" onSubmit={(e) => { e.preventDefault(); void search(query); }}>
        <input className="input" aria-label="Search events" placeholder="Find events or what happened (words, or #tag)" value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: '1 1 220px' }} />
        <button className="btn" type="submit" disabled={searchAct.busy}>Search</button>
        {(tags.data ?? []).slice(0, 12).map((x) => <button key={x.tag} type="button" className="chip wcal-tag" onClick={() => byTag(x.tag)}>#{x.tag} <span className="tiny muted">{x.count}</span></button>)}
      </form>
      <ErrorBox error={range.error ?? searchAct.error} />
      <div className="wcal-layout">
        <section className="wcal-main" aria-label={title}>
          {!raw ? <Loading /> : view === 'year' ? <YearGrid days={shown} months={today.data.months} weekdays={today.data.weekdays} ev={ev} lg={lg} openDay={(d) => open(d)} openMonth={(d) => open(d, 'month')} />
            : view === 'day' ? <DayHours d={first} events={ev.get(0) ?? []} log={lg.get(0) ?? []} addAt={(m) => first && setDraft(draftFrom(first, undefined, m))} />
            : <Grid days={shown} weekdays={today.data.weekdays} ev={ev} lg={lg} sel={selected ?? a.start} pick={pick} open={open} week={view === 'week'} />}
          <div className="row tiny muted wcal-legend" aria-label="Colours">
            {usedKinds.map((k) => <span key={k}><i className={`wcal-dot kind-${k}`} /> {KIND_NAME[k] ?? k}</span>)}
          </div>
          <div className="row tiny muted wcal-legend">
            <span><i className="wcal-edge party" /> Party</span>
            {isGM && <span><i className="wcal-edge gm" /> GM only</span>}
            <span><i className="wcal-edge private" /> Private or shared</span>
            <span><i className="fa-solid fa-shoe-prints" /> What the party did (from published session logs)</span>
          </div>
        </section>
        <aside className="wcal-side stack">
          {found ? (
            <section className="card stack" aria-label="Search results">
              <div className="row between"><h2 style={{ margin: 0 }}>Found</h2><button className="btn small" onClick={() => setFound(null)}>Close</button></div>
              <p className="small muted" style={{ margin: 0 }}>{found.r.events.length + found.r.log.length ? `For “${found.q}”` : `Nothing found for “${found.q}”.`}</p>
              <ul className="stack tight wcal-events">
                {found.r.events.map((e) => (
                  <li key={e.id} className={`wcal-event ${e.visibility}`}>
                    <button type="button" className="linkish" onClick={() => jump(e.start)}><strong style={{ fontWeight: 500 }}>{e.title}</strong></button>
                    <div className="tiny muted">{e.startLabel} · {e.daysAway === 0 ? 'today' : e.daysAway > 0 ? `in ${e.daysAway} days` : `${-e.daysAway} days ago`}</div>
                    {e.tags.length > 0 && <div className="row tight">{e.tags.map((g) => <button key={g} type="button" className="chip wcal-tag" onClick={() => byTag(g)}>#{g}</button>)}</div>}
                  </li>
                ))}
                {found.r.log.map((l) => (
                  <li key={`${l.entryId}-${l.id}`} className="wcal-logline">
                    <button type="button" className="linkish" onClick={() => jump(l.minutes)}><i className={`fa-solid ${LOG_ICON[l.kind] ?? 'fa-circle'}`} /> {l.text}</button>
                    <div className="tiny muted">{l.label} · session {l.session}</div>
                  </li>
                ))}
              </ul>
            </section>
          ) : sel && view !== 'year' && (
            <section className="card stack" aria-label="Selected day">
              <div className="row between">
                <h2 style={{ margin: 0 }}>{sel.day} {sel.monthName}</h2>
                <span className="small muted">{[sel.weekday, sel.season].filter(Boolean).join(' · ')}</span>
              </div>
              {sel.moons.length > 0 && (
                <div className="stack tight">
                  {sel.moons.map((mo) => <div key={mo.name} className="row small"><MoonIcon fraction={mo.fraction} size={20} title={`${mo.name}: ${mo.phase}`} /> {mo.name}: {mo.phase}</div>)}
                </div>
              )}
              {dayLog.length > 0 && (
                <div className="stack tight" aria-label="What happened">
                  <h3 style={{ margin: 0, fontSize: 14 }}>What happened</h3>
                  {dayLog.map((l) => <LogRow key={`${l.entryId}-${l.id}`} l={l} />)}
                </div>
              )}
              {dayEvents.length ? (
                <ul className="stack tight wcal-events">
                  {dayEvents.map((e, i) => <EventRow key={`${e.id}-${i}`} e={e} edit={() => setDraft(draftFrom(sel, e))} onTag={byTag} reload={range.reload} />)}
                </ul>
              ) : <p className="small muted" style={{ margin: 0 }}>No events on this day.</p>}
              {draft ? <EventForm draft={draft} setDraft={setDraft} months={today.data.months} done={() => { setDraft(null); void range.reload(); void tags.reload(); }} />
                : <div className="row"><button className="btn primary" onClick={() => setDraft(draftFrom(sel))}>Add an event on this day</button>{view !== 'day' && <button className="btn" onClick={() => open(sel)}>Open the day</button>}</div>}
            </section>
          )}
          <section className="card stack" aria-label="Moons">
            <h2 style={{ margin: 0 }}>Moons</h2>
            <ErrorBox error={moons.error} />
            {!moons.data ? <Loading /> : moons.data.now.length === 0 ? <p className="small muted" style={{ margin: 0 }}>This calendar has no moons.{isGM ? ' Add them on the Clock page, under Calendar setup.' : ''}</p> : (
              <>
                {moons.data.now.map((mo) => <div key={mo.name} className="row"><MoonIcon fraction={mo.fraction} size={24} title={mo.phase} /> <strong style={{ fontWeight: 500 }}>{mo.name}</strong> <span className="small muted">{mo.phase}</span></div>)}
                <h3 style={{ margin: '4px 0 0', fontSize: 14 }}>Coming up</h3>
                <ul className="stack tight" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {moons.data.next.map((p, i) => <li key={i} className="small"><strong style={{ fontWeight: 500 }}>{p.moon}</strong> {p.phase} <span className="muted">· {p.label} · {p.daysAway === 0 ? 'today' : p.daysAway === 1 ? 'tomorrow' : `in ${p.daysAway} days`}</span></li>)}
                </ul>
              </>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}

function LogRow({ l }: { l: LogLine }) {
  return (
    <div className="wcal-logline small">
      <i className={`fa-solid ${LOG_ICON[l.kind] ?? 'fa-circle'}`} aria-hidden /> {l.text}
      <div className="tiny muted">{hhmm(l.minutes)}{l.whoName ? ` · ${l.whoName}` : ''} · session {l.session}</div>
    </div>
  );
}

function EventRow({ e, edit, onTag, reload }: { e: WEvent; edit: () => void; onTag: (t: string) => void; reload: () => Promise<void> }) {
  const { w } = useWorld();
  const act = useAction();
  const remove = () => act.run(async () => { await w.call('DELETE', `/clock/events/${e.id}`); await reload(); });
  return (
    <li className={`wcal-event ${e.visibility}`}>
      <div className="row between">
        <div style={{ flex: '1 1 160px' }}>
          <strong style={{ fontWeight: 500 }}>{e.title}</strong> <span className="chip">{e.kind}</span> <span className="chip">{visLabel(e)}</span>{e.repeat && <span className="chip">yearly</span>}
          <div className="tiny muted">{e.occursLabel ?? e.startLabel}{!e.mine && e.createdByName && e.visibility === 'party' ? ` · by ${e.createdByName}` : ''}</div>
          {e.description && <div className="small muted">{e.description}</div>}
          {e.tags.length > 0 && <div className="row tight">{e.tags.map((g) => <button key={g} type="button" className="chip wcal-tag" onClick={() => onTag(g)}>#{g}</button>)}</div>}
        </div>
        <div className="row">
          {e.canEdit && <button className="btn small" onClick={edit}>Edit</button>}
          {e.canDelete && <button className="btn small danger" disabled={act.busy} onClick={() => void remove()}>Delete</button>}
        </div>
      </div>
      <ErrorBox error={act.error} />
    </li>
  );
}

/** Month and week: a grid by weekday (a festival day outside the week takes a full row; a list when there is no week). */
function Grid({ days, weekdays, ev, lg, sel, pick, open, week }: { days: Day[]; weekdays: string[]; ev: Map<number, WEvent[]>; lg: Map<number, LogLine[]>; sel: number; pick: (d: Day) => void; open: (d: Day) => void; week: boolean }) {
  const cols = weekdays.length;
  const grid = cols <= 10 && days.some((d) => d.weekdayIndex !== null);
  const cell = (d: Day, i: number, wide = false) => <DayCell key={d.start} d={d} events={ev.get(i) ?? []} log={lg.get(i) ?? []} on={sel === d.start} pick={() => pick(d)} open={() => open(d)} wide={wide} tall={week} />;
  if (!grid) return <div className="wcal-list">{days.map((d, i) => cell(d, i, true))}</div>;
  const out: ReactNode[] = weekdays.map((wd) => <div key={`h-${wd}`} className="wcal-wd" role="columnheader" title={wd}>{wd.length > 4 ? wd.slice(0, 3) : wd}</div>);
  days.forEach((d, i) => {
    if (d.weekdayIndex === null) { out.push(<div key={`f-${d.start}`} style={{ gridColumn: '1 / -1' }}>{cell(d, i, true)}</div>); return; }
    if (i === 0 || days[i - 1].weekdayIndex === null) for (let p = 0; p < d.weekdayIndex; p++) out.push(<div key={`p-${d.start}-${p}`} className="wcal-pad" />);
    out.push(cell(d, i));
  });
  return <div className="wcal-scroll"><div className={`wcal-grid${week ? ' week' : ''}`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(var(--wcal-min, 0px), 1fr))` }} role="grid">{out}</div></div>;
}

function DayCell({ d, events, log, on, pick, open, wide, tall }: { d: Day; events: WEvent[]; log: LogLine[]; on: boolean; pick: () => void; open: () => void; wide?: boolean; tall?: boolean }) {
  const shown = events.slice(0, wide || tall ? 8 : 3);
  return (
    <button type="button" role="gridcell" aria-selected={on} className={`wcal-day${d.today ? ' today' : ''}${d.past ? ' past' : ''}${on ? ' on' : ''}${wide ? ' wide' : ''}${tall ? ' tall' : ''}`} onClick={pick} onDoubleClick={open}
      aria-label={`${d.day}${d.weekday ? `, ${d.weekday}` : ''}${d.today ? ', today' : ''}${events.length ? `, ${events.length} event${events.length > 1 ? 's' : ''}` : ''}${log.length ? `, ${log.length} logged` : ''}`}>
      <span className="row between wcal-daytop">
        <span className="wcal-num">{d.day}{(wide || tall) && d.weekday ? <span className="tiny muted"> {d.weekday}</span> : null}{tall || wide ? <span className="tiny muted"> {d.monthName}</span> : null}</span>
        <span className="wcal-moons">{d.moons.map((mo) => <MoonIcon key={mo.name} fraction={mo.fraction} size={14} title={`${mo.name}: ${mo.phase}`} />)}</span>
      </span>
      {shown.map((e, i) => <span key={`${e.id}-${i}`} className={`wcal-chip ${e.visibility} kind-${e.kind}`}>{e.title}</span>)}
      {events.length > shown.length && <span className="tiny muted">+{events.length - shown.length} more</span>}
      {log.length > 0 && (tall ? log.slice(0, 6).map((l) => <span key={`${l.entryId}-${l.id}`} className="wcal-chip log"><i className={`fa-solid ${LOG_ICON[l.kind] ?? 'fa-circle'}`} /> {l.text}</span>)
        : <span className="wcal-logmark tiny" title={log.map((l) => l.text).join('\n')}><i className="fa-solid fa-shoe-prints" /> {log.length}</span>)}
    </button>
  );
}

/** One day by the hour: events and what happened, each in its hour. Tap an hour to add an event then. */
function DayHours({ d, events, log, addAt }: { d: Day | undefined; events: WEvent[]; log: LogLine[]; addAt: (minutes: number) => void }) {
  if (!d) return <Loading />;
  const allDay = events.filter((e) => { const s = e.occursAt ?? e.start; const end = e.occursEnd ?? e.end; return s < d.start || (end !== null && end !== undefined && end - s >= DAY); });
  const timed = events.filter((e) => !allDay.includes(e));
  const hourOf = (m: number) => Math.floor((m - d.start) / 60);
  return (
    <div className="wcal-dayview">
      <div className="row small muted" style={{ marginBottom: 6 }}>
        {d.moons.map((mo) => <span key={mo.name} className="row tight"><MoonIcon fraction={mo.fraction} size={18} title={mo.phase} /> {mo.name}: {mo.phase}</span>)}
        {d.season && <span>· {d.season}</span>}
      </div>
      {allDay.length > 0 && <div className="wcal-allday">{allDay.map((e) => <span key={e.id} className={`wcal-chip ${e.visibility} kind-${e.kind}`}>{e.title} <span className="tiny muted">(all day)</span></span>)}</div>}
      <ol className="wcal-hours" aria-label="Hours">
        {Array.from({ length: 24 }, (_, h) => {
          const es = timed.filter((e) => hourOf(e.occursAt ?? e.start) === h);
          const ls = log.filter((l) => hourOf(l.minutes) === h);
          return (
            <li key={h} className={`wcal-hour${es.length || ls.length ? ' busy' : ''}`}>
              <button type="button" className="wcal-hourlabel" onClick={() => addAt(d.start + h * 60)} aria-label={`Add an event at ${String(h).padStart(2, '0')}:00`}>{String(h).padStart(2, '0')}:00</button>
              <div className="wcal-hourbody">
                {es.map((e) => <span key={e.id} className={`wcal-chip ${e.visibility} kind-${e.kind}`}>{hhmm(e.occursAt ?? e.start)} {e.title}</span>)}
                {ls.map((l) => <span key={`${l.entryId}-${l.id}`} className="wcal-chip log"><i className={`fa-solid ${LOG_ICON[l.kind] ?? 'fa-circle'}`} /> {l.text}{l.whoName ? ` (${l.whoName})` : ''}</span>)}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A year: every month as a small grid; a dot marks days with events, a line days with logged play, a ring full moons. */
function YearGrid({ days, months, weekdays, ev, lg, openDay, openMonth }: { days: Day[]; months: MonthMeta[]; weekdays: string[]; ev: Map<number, WEvent[]>; lg: Map<number, LogLine[]>; openDay: (d: Day) => void; openMonth: (d: Day) => void }) {
  const byMonth = months.map((_, mi) => days.map((d, i) => ({ d, i })).filter((x) => x.d.month === mi + 1));
  const cols = Math.min(weekdays.length, 10);
  return (
    <div className="wcal-year">
      {byMonth.map((list, mi) => list.length > 0 && (
        <section key={mi} className="wcal-mini card" aria-label={months[mi].name}>
          <button type="button" className="linkish wcal-mini-head" onClick={() => openMonth(list[0].d)}>{months[mi].name}</button>
          <div className="wcal-mini-grid" style={{ gridTemplateColumns: `repeat(${months[mi].intercalary ? Math.min(list.length, 10) : cols}, 1fr)` }}>
            {!months[mi].intercalary && Array.from({ length: list[0].d.weekdayIndex ?? 0 }, (_, p) => <span key={`p${p}`} />)}
            {list.map(({ d, i }) => {
              const full = d.moons.some((m) => m.phase === 'full moon');
              const n = (ev.get(i) ?? []).length, l = (lg.get(i) ?? []).length;
              const kinds = [...new Set((ev.get(i) ?? []).map((e) => e.kind))].slice(0, 3);
              return (
                <button key={d.start} type="button" className={`wcal-mini-day${d.today ? ' today' : ''}${n ? ' has' : ''}${l ? ' logged' : ''}${full ? ' full' : ''}`} onClick={() => openDay(d)}
                  title={[`${d.day} ${d.monthName}`, full && 'full moon', n && `${n} event${n > 1 ? 's' : ''}`, l && `${l} logged`].filter(Boolean).join(' · ')} aria-label={`${d.day} ${d.monthName}${n ? `, ${n} events (${kinds.join(', ')})` : ''}${l ? `, ${l} logged` : ''}`}>
                  {d.day}
                  {kinds.length > 0 && <span className="wcal-kinds" aria-hidden="true">{kinds.map((k) => <i key={k} className={`kind-${k}`} />)}</span>}
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

// ---- Adding and editing ----

interface Draft {
  id?: string; title: string; description: string; year: number; month: number; day: number; hour: number; minute: number;
  lasts: string; unit: 'hours' | 'days'; who: 'gm' | 'party' | 'private'; share: string[]; repeat: boolean; kind: string; tags: string;
}
function draftFrom(d: Day, e?: WEvent, atMinutes?: number): Draft {
  const s = e?.startDate;
  const dur = e?.end != null ? e.end - e.start : 0;
  const days = dur > 0 && dur % DAY === 0;
  const at = atMinutes !== undefined ? atMinutes - d.start : null;
  return {
    id: e?.id, title: e?.title ?? '', description: e?.description ?? '', year: s?.year ?? d.year, month: s?.month ?? d.month, day: s?.day ?? d.day,
    hour: s?.hour ?? (at !== null ? Math.floor(at / 60) : 12), minute: s?.minute ?? 0, lasts: dur > 0 ? String(days ? dur / DAY : dur / 60) : '', unit: days || dur === 0 ? 'days' : 'hours',
    who: e?.visibility ?? 'private', share: e?.sharedWith ?? [], repeat: e?.repeat === 'yearly', kind: e?.kind ?? 'custom', tags: (e?.tags ?? []).join(', '),
  };
}

function EventForm({ draft, setDraft, months, done }: { draft: Draft; setDraft: (d: Draft | null) => void; months: MonthMeta[]; done: () => void }) {
  const { w, isGM, members, me } = useWorld();
  const act = useAction();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });
  const others = (members ?? []).filter((p) => p.id !== me && p.role !== 'guest' && p.role !== 'gm');
  const toggle = (id: string) => set('share', draft.share.includes(id) ? draft.share.filter((x) => x !== id) : [...draft.share, id]);
  const save = (e: FormEvent) => act.run(async () => {
    e.preventDefault();
    const mult = draft.unit === 'days' ? DAY : 60;
    const body: Record<string, unknown> = {
      title: draft.title, description: draft.description, start: { year: draft.year, month: draft.month, day: draft.day, hour: draft.hour, minute: draft.minute },
      visibility: draft.who, sharedWith: draft.who === 'private' ? draft.share : [], kind: draft.kind, repeat: draft.repeat ? 'yearly' : null,
      durationMinutes: draft.lasts.trim() ? Math.round(Number(draft.lasts) * mult) : null,
      tags: draft.tags.split(',').map((x) => x.trim()).filter(Boolean),
    };
    if (draft.id) await w.call('PATCH', `/clock/events/${draft.id}`, body);
    else await w.call('POST', '/clock/events', body);
    done();
  });
  const whoOptions: [Draft['who'], string][] = isGM ? [['gm', 'GMs only'], ['party', 'Everyone'], ['private', 'Pick people']] : [['private', 'Me (and who I pick)'], ['party', 'Everyone']];
  return (
    <form className="stack" onSubmit={save} aria-label="Event">
      <h3 style={{ margin: 0 }}>{draft.id ? 'Edit event' : 'New event'}</h3>
      <Field label="Title"><input value={draft.title} onChange={(e) => set('title', e.target.value)} maxLength={200} required /></Field>
      <Field label="Details"><textarea value={draft.description} onChange={(e) => set('description', e.target.value)} rows={2} /></Field>
      <div className="row">
        <Field label="Year"><input type="number" value={draft.year} onChange={(e) => set('year', Number(e.target.value))} style={{ width: 84 }} /></Field>
        <Field label="Month"><select value={draft.month} onChange={(e) => set('month', Number(e.target.value))}>{months.map((m, i) => <option key={i} value={i + 1}>{m.name}</option>)}</select></Field>
        <Field label="Day"><input type="number" min={1} max={months[draft.month - 1]?.days ?? 31} value={draft.day} onChange={(e) => set('day', Number(e.target.value))} style={{ width: 64 }} /></Field>
        <Field label="Hour"><input type="number" min={0} max={23} value={draft.hour} onChange={(e) => set('hour', Number(e.target.value))} style={{ width: 64 }} /></Field>
      </div>
      <div className="row">
        <Field label="Kind"><select value={draft.kind} onChange={(e) => set('kind', e.target.value)}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></Field>
        <Field label="Lasts (blank: a moment)"><input type="number" min={0} step="any" value={draft.lasts} onChange={(e) => set('lasts', e.target.value)} style={{ width: 100 }} /></Field>
        <Field label="Unit"><select value={draft.unit} onChange={(e) => set('unit', e.target.value as Draft['unit'])}><option value="hours">hours</option><option value="days">days</option></select></Field>
      </div>
      <Field label="Tags" help="Separate with commas, e.g. cult, harbour"><input value={draft.tags} onChange={(e) => set('tags', e.target.value)} maxLength={300} /></Field>
      <label className="row small"><input type="checkbox" checked={draft.repeat} onChange={(e) => set('repeat', e.target.checked)} /> Repeats every year</label>
      <Field label="Who sees it">
        <div className="tabs" role="radiogroup" aria-label="Who sees it">
          {whoOptions.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={draft.who === v} className={`btn small${draft.who === v ? ' on' : ''}`} onClick={() => set('who', v)}>{l}</button>)}
        </div>
      </Field>
      {draft.who === 'private' && (
        <fieldset className="stack tight wcal-share">
          <legend className="small muted">Share with</legend>
          {!isGM && <label className="row small"><input type="checkbox" checked={draft.share.includes('gm')} onChange={() => toggle('gm')} /> The GM</label>}
          {others.map((p) => <label key={p.id} className="row small"><input type="checkbox" checked={draft.share.includes(p.id)} onChange={() => toggle(p.id)} /> {p.display_name}{p.character_name ? ` (${p.character_name})` : ''}</label>)}
          {!others.length && isGM && <span className="tiny muted">No players yet.</span>}
          <span className="tiny muted">{draft.share.length ? '' : 'Only you see it until you pick someone.'}</span>
        </fieldset>
      )}
      <ErrorBox error={act.error} />
      <div className="row"><button className="btn primary" type="submit" disabled={act.busy}>Save</button><button className="btn" type="button" onClick={() => setDraft(null)}>Cancel</button></div>
    </form>
  );
}
