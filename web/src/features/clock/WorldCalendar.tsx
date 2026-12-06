// The world calendar page, for the GM and players: one month of the in-world
// calendar with each day's moons and the events this person may see. Anyone
// but a guest adds their own events: private (only them, plus whoever they
// share it with), or for the whole party. A GM can also make GM-only events.
// The server decides who sees what; this page only shows what it is sent.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ErrorBox, Field, Loading, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { KINDS, type WEvent } from './shared.tsx';
import './calendar.css';

interface MoonNow { name: string; phase: string; fraction: number }
interface MonthDay { day: number; weekday: string | null; season: string | null; today: boolean; past: boolean; moons: MoonNow[] }
interface MonthView {
  calendarName: string; year: number; yearLabel: string; month: number; monthName: string; intercalary: boolean; startMinutes: number;
  weekdays: string[]; firstWeekday: number | null; days: MonthDay[]; events: WEvent[];
  prev: { year: number; month: number }; next: { year: number; month: number }; today: { year: number; month: number; day: number };
}
interface MoonsAhead { now: MoonNow[]; next: { moon: string; phase: string; label: string; daysAway: number }[] }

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

const visLabel = (e: WEvent, isGM: boolean) => (e.visibility === 'party' ? 'Party' : e.visibility === 'gm' ? 'GM only' : e.mine ? (e.sharedWith.length ? 'Shared' : 'Only me') : `From ${e.createdByName ?? 'someone'}`);

export default function WorldCalendar({ embedded }: { embedded?: boolean } = {}) {
  const { w, isGM } = useWorld();
  const [at, setAt] = useState<{ year: number; month: number } | null>(null);
  const month = useLoad<MonthView>(() => w.call('GET', '/clock/month', undefined, at ? { year: String(at.year), month: String(at.month) } : undefined), [w, at?.year, at?.month], ['clock', 'world-event']);
  const moons = useLoad<MoonsAhead>(() => w.call('GET', '/clock/moons'), [w], ['clock']);
  const [day, setDay] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const m = month.data;
  useEffect(() => { setDraft(null); setDay(m && m.year === m.today.year && m.month === m.today.month ? m.today.day : null); }, [m?.year, m?.month]); // eslint-disable-line react-hooks/exhaustive-deps

  // Which days of this month each event covers: a multi-day event shows on every day it lasts.
  const byDay = useMemo(() => {
    const out = new Map<number, WEvent[]>();
    if (!m) return out;
    for (const e of m.events) {
      const s = e.occursAt ?? e.start;
      const end = e.occursEnd ?? e.end ?? s;
      const first = Math.floor((s - m.startMinutes) / 1440) + 1;
      const last = Math.floor((Math.max(s, end - 1) - m.startMinutes) / 1440) + 1;
      for (let dd = Math.max(1, first); dd <= Math.min(m.days.length, last); dd++) out.set(dd, [...(out.get(dd) ?? []), e]);
    }
    return out;
  }, [m]);

  const page = embedded ? 'world-cal' : 'page wide world-cal';
  if (!m) return <div className={page}><ErrorBox error={month.error} /><Loading /></div>;
  const cols = m.intercalary || m.firstWeekday === null ? 0 : m.weekdays.length;
  const sel = day ? m.days[day - 1] : null;
  const go = (to: { year: number; month: number } | null) => setAt(to);
  return (
    <div className={page}>
      <div className="row between wcal-head">
        <div>
          {embedded ? <h2 style={{ margin: 0 }}>{m.monthName} {m.yearLabel}</h2> : <h1 style={{ margin: 0 }}>{m.monthName} {m.yearLabel}</h1>}
          <div className="small muted">{m.calendarName}{m.intercalary ? ' · festival days (outside the week)' : ''}</div>
        </div>
        <div className="row">
          <button className="btn" onClick={() => go(m.prev)} aria-label="Previous month">‹</button>
          <button className="btn" onClick={() => go(null)}>Today</button>
          <button className="btn" onClick={() => go(m.next)} aria-label="Next month">›</button>
        </div>
      </div>
      <ErrorBox error={month.error} />
      <div className="wcal-layout">
        <section className="wcal-main" aria-label={`${m.monthName} ${m.yearLabel}`}>
          {cols > 0 && cols <= 10 ? (
            <div className="wcal-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} role="grid">
              {m.weekdays.map((wd) => <div key={wd} className="wcal-wd" role="columnheader" title={wd}>{wd.length > 4 ? wd.slice(0, 3) : wd}</div>)}
              {Array.from({ length: m.firstWeekday ?? 0 }, (_, i) => <div key={`pad${i}`} className="wcal-pad" />)}
              {m.days.map((d) => <DayCell key={d.day} d={d} events={byDay.get(d.day) ?? []} on={day === d.day} pick={() => { setDay(d.day); setDraft(null); }} />)}
            </div>
          ) : (
            <div className="wcal-list">
              {m.days.map((d) => <DayCell key={d.day} d={d} events={byDay.get(d.day) ?? []} on={day === d.day} pick={() => { setDay(d.day); setDraft(null); }} wide />)}
            </div>
          )}
          <div className="row tiny muted wcal-legend">
            <span><i className="wcal-dot party" /> Party</span>
            {isGM && <span><i className="wcal-dot gm" /> GM only</span>}
            <span><i className="wcal-dot private" /> Private or shared</span>
          </div>
        </section>
        <aside className="wcal-side stack">
          {sel && (
            <section className="card stack" aria-label="Selected day">
              <div className="row between">
                <h2 style={{ margin: 0 }}>{sel.day} {m.monthName}</h2>
                <span className="small muted">{[sel.weekday, sel.season].filter(Boolean).join(' · ')}</span>
              </div>
              {sel.moons.length > 0 && (
                <div className="stack tight">
                  {sel.moons.map((mo) => <div key={mo.name} className="row small"><MoonIcon fraction={mo.fraction} size={20} title={`${mo.name}: ${mo.phase}`} /> {mo.name}: {mo.phase}</div>)}
                </div>
              )}
              {(byDay.get(sel.day) ?? []).length ? (
                <ul className="stack tight wcal-events">
                  {(byDay.get(sel.day) ?? []).map((e, i) => <EventRow key={`${e.id}-${i}`} e={e} edit={() => setDraft(draftFrom(m, sel.day, e))} />)}
                </ul>
              ) : <p className="small muted" style={{ margin: 0 }}>Nothing on this day.</p>}
              {draft ? <EventForm draft={draft} setDraft={setDraft} m={m} done={() => { setDraft(null); void month.reload(); }} />
                : <button className="btn primary" onClick={() => setDraft(draftFrom(m, sel.day))}>Add an event on this day</button>}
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

  function EventRow({ e, edit }: { e: WEvent; edit: () => void }) {
    const act = useAction();
    const remove = () => act.run(async () => { await w.call('DELETE', `/clock/events/${e.id}`); await month.reload(); });
    return (
      <li className={`wcal-event ${e.visibility}`}>
        <div className="row between">
          <div style={{ flex: '1 1 160px' }}>
            <strong style={{ fontWeight: 500 }}>{e.title}</strong> <span className="chip">{e.kind}</span> <span className="chip">{visLabel(e, isGM)}</span>{e.repeat && <span className="chip">yearly</span>}
            <div className="tiny muted">{e.occursLabel ?? e.startLabel}{!e.mine && e.createdByName && e.visibility === 'party' ? ` · by ${e.createdByName}` : ''}</div>
            {e.description && <div className="small muted">{e.description}</div>}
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
}

function DayCell({ d, events, on, pick, wide }: { d: MonthDay; events: WEvent[]; on: boolean; pick: () => void; wide?: boolean }) {
  const shown = events.slice(0, wide ? 6 : 3);
  return (
    <button type="button" role="gridcell" aria-selected={on} className={`wcal-day${d.today ? ' today' : ''}${d.past ? ' past' : ''}${on ? ' on' : ''}${wide ? ' wide' : ''}`} onClick={pick}
      aria-label={`${d.day}${d.weekday ? `, ${d.weekday}` : ''}${d.today ? ', today' : ''}${events.length ? `, ${events.length} event${events.length > 1 ? 's' : ''}` : ''}`}>
      <span className="row between wcal-daytop">
        <span className="wcal-num">{d.day}{wide && d.weekday ? <span className="tiny muted"> {d.weekday}</span> : null}</span>
        <span className="wcal-moons">{d.moons.map((mo) => <MoonIcon key={mo.name} fraction={mo.fraction} size={14} title={`${mo.name}: ${mo.phase}`} />)}</span>
      </span>
      {shown.map((e, i) => <span key={`${e.id}-${i}`} className={`wcal-chip ${e.visibility}`}>{e.title}</span>)}
      {events.length > shown.length && <span className="tiny muted">+{events.length - shown.length} more</span>}
    </button>
  );
}

// ---- Adding and editing ----

interface Draft {
  id?: string; title: string; description: string; day: number; hour: number; minute: number;
  lasts: string; unit: 'hours' | 'days'; who: 'gm' | 'party' | 'private'; share: string[]; repeat: boolean; kind: string;
}
function draftFrom(m: MonthView, day: number, e?: WEvent): Draft {
  const s = e?.startDate;
  const dur = e?.end != null ? e.end - e.start : 0;
  const days = dur > 0 && dur % 1440 === 0;
  return {
    id: e?.id, title: e?.title ?? '', description: e?.description ?? '', day: s && s.year === m.year && s.month === m.month ? s.day : day,
    hour: s?.hour ?? 12, minute: s?.minute ?? 0, lasts: dur > 0 ? String(days ? dur / 1440 : dur / 60) : '', unit: days || dur === 0 ? 'days' : 'hours',
    who: e?.visibility ?? 'private', share: e?.sharedWith ?? [], repeat: e?.repeat === 'yearly', kind: e?.kind ?? 'custom',
  };
}

function EventForm({ draft, setDraft, m, done }: { draft: Draft; setDraft: (d: Draft | null) => void; m: MonthView; done: () => void }) {
  const { w, isGM, members, me } = useWorld();
  const act = useAction();
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });
  const others = (members ?? []).filter((p) => p.id !== me && p.role !== 'guest' && p.role !== 'gm');
  const toggle = (id: string) => set('share', draft.share.includes(id) ? draft.share.filter((x) => x !== id) : [...draft.share, id]);
  const save = (e: FormEvent) => act.run(async () => {
    e.preventDefault();
    const mult = draft.unit === 'days' ? 1440 : 60;
    const body: Record<string, unknown> = {
      title: draft.title, description: draft.description, start: { year: m.year, month: m.month, day: draft.day, hour: draft.hour, minute: draft.minute },
      visibility: draft.who, sharedWith: draft.who === 'private' ? draft.share : [], kind: draft.kind, repeat: draft.repeat ? 'yearly' : null,
      durationMinutes: draft.lasts.trim() ? Math.round(Number(draft.lasts) * mult) : null,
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
        <Field label="Day"><input type="number" min={1} max={m.days.length} value={draft.day} onChange={(e) => set('day', Number(e.target.value))} style={{ width: 70 }} /></Field>
        <Field label="Hour"><input type="number" min={0} max={23} value={draft.hour} onChange={(e) => set('hour', Number(e.target.value))} style={{ width: 70 }} /></Field>
        <Field label="Kind"><select value={draft.kind} onChange={(e) => set('kind', e.target.value)}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></Field>
      </div>
      <div className="row">
        <Field label="Lasts (blank: a moment)"><input type="number" min={0} step="any" value={draft.lasts} onChange={(e) => set('lasts', e.target.value)} style={{ width: 110 }} /></Field>
        <Field label="Unit"><select value={draft.unit} onChange={(e) => set('unit', e.target.value as Draft['unit'])}><option value="hours">hours</option><option value="days">days</option></select></Field>
      </div>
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
