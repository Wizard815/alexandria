// The session log: players read published entries; the GM drafts, reviews,
// checks for leaks and publishes.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHead, ErrorBox, Empty, Loading, Field, Markdown, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { EndingNotice } from './closing.tsx';
import { ShareAsk } from './wrapup.tsx';

/** "Session 3: Title", unless the title already names the session. */
const entryLabel = (n: number, title: string) => (/^session\b/i.test(title.trim()) ? title : `Session ${n}: ${title}`);

interface Entry { id: string; number: number; title: string; summary: string; sessionAt: string; worldFrom: string; worldTo: string; published: boolean; publishedAt: string; draftId?: string }
interface Proposal { minutes: number; reason: string; travel?: { from: string; to: string; days: number; route: string }; rests?: { kind: string; minutesIn?: number }[] }
/** What the model is doing to a draft right now. */
interface Writing { step: 'summary' | 'date' | 'revise'; since: string }
interface Draft {
  id: string; title: string; version: number; markdown: string; gmNotes: string; usedModel: boolean; writing: Writing | null; modelError: string | null; proposal: Proposal | null;
  dateStatus: 'none' | 'pending' | 'accepted' | 'declined'; entryId: string | null; approvedAt: string | null; createdAt: string;
  timeline: Line[]; worldStart: number;
  versions: { n: number; note: string; createdAt: string; size: number }[];
}
/** One line of the day-by-day log: world clock minutes, what kind, the text, who (null: the party). */
interface Line { id?: string; minutes: number; kind: 'went' | 'did' | 'met' | 'rest'; text: string; who: string | null; label?: string }
const KIND_LABEL: Record<Line['kind'], string> = { went: 'Went', did: 'Did', met: 'Met', rest: 'Rested' };
interface Overlap { text: string; source: string; aside: boolean; kind?: 'phrase' | 'terms' | 'model' | 'arbiter'; terms?: string[]; why?: string; score?: number }
interface DraftRow { id: string; title: string; version: number; entryId: string | null; createdAt: string; dateStatus: string; approvedAt: string | null; writing: Writing | null; from: string; to: string }

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const span = (e: Entry) => (e.worldFrom === e.worldTo ? e.worldFrom : `${e.worldFrom} to ${e.worldTo}`);

// ---- players ----

export function SessionLogPlayer() {
  const { w } = useWorld();
  const list = useLoad<Entry[]>(() => w.call('GET', '/sessionlog'), [w], ['sessionlog']);
  const [params] = useSearchParams(); // global search links here with ?entry=<id>
  const [sel, setSel] = useState<string | null>(() => params.get('entry'));
  useEffect(() => { const e = params.get('entry'); if (e) setSel(e); }, [params]);
  const cur = list.data?.find((e) => e.id === sel) ?? null;
  return (
    <div className="page">
      <PageHead title="Recaps" lead="What happened, session by session." />
      <ErrorBox error={list.error} />
      {cur ? (
        <article className="card stack">
          <button className="btn small" onClick={() => setSel(null)}>All sessions</button>
          <h2 style={{ margin: 0 }}>{entryLabel(cur.number, cur.title)}</h2>
          <div className="small muted">{day(cur.sessionAt)} · in the world: {span(cur)}</div>
          <Markdown text={cur.summary} />
        </article>
      ) : !list.data ? <Loading /> : list.data.length ? (
        <div className="card flush list">
          {list.data.map((e) => (
            <button key={e.id} type="button" className="list-item" onClick={() => setSel(e.id)}>
              <span className="stack tight grow"><strong>{entryLabel(e.number, e.title)}</strong><span className="tiny muted">{day(e.sessionAt)} · {span(e)}</span></span>
            </button>
          ))}
        </div>
      ) : <Empty>No sessions have been written up yet.</Empty>}
    </div>
  );
}

// ---- GM ----

export function SessionLogGM() {
  const { w } = useWorld();
  const act = useAction();
  const drafts = useLoad<DraftRow[]>(() => w.call('GET', '/sessionlog/drafts'), [w], ['sessionlog']);
  const entries = useLoad<Entry[]>(() => w.call('GET', '/sessionlog'), [w], ['sessionlog']);
  const [params] = useSearchParams(); // global search links here with ?entry=<id>: open that entry's draft
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => {
    const e = params.get('entry');
    const d = params.get('draft') ?? (e ? entries.data?.find((x) => x.id === e)?.draftId : null);
    if (d) setSel(d);
  }, [params, entries.data]);
  const [audioId, setAudioId] = useState('');
  const sessions = useLoad<{ id: string; name: string; startedAt: string; stoppedAt?: string | null }[]>(() => w.call<any>('GET', '/audio/sessions').then((r) => (Array.isArray(r) ? r : r?.sessions ?? [])).catch(() => []), [w]);

  // A draft of the same session that nobody approved yet: say so before making one more.
  const [already, setAlready] = useState<DraftRow | null>(null);
  const sameSession = () => {
    const s = (sessions.data ?? []).find((x) => x.id === audioId);
    const last = (entries.data ?? []).reduce((a, e) => (e.publishedAt > a ? e.publishedAt : a), '');
    const from = s?.startedAt ?? last; const to = s ? s.stoppedAt ?? new Date().toISOString() : new Date().toISOString();
    return (drafts.data ?? []).find((d) => !d.approvedAt && !d.entryId && d.to > from && d.from < to) ?? null;
  };
  const create = (anyway = false) => act.run(async () => {
    const there = anyway ? null : sameSession();
    setAlready(there);
    if (there) return;
    // The draft opens at once; the model's text comes into it when it is ready.
    const d = await w.call<Draft>('POST', '/sessionlog/drafts', { background: true, ...(audioId ? { audioSessionId: audioId } : {}) });
    await drafts.reload();
    setSel(d.id);
  });
  const unpublish = (id: string) => act.run(async () => { await w.call('POST', `/sessionlog/${id}/unpublish`); await entries.reload(); });

  return (
    <div className="page wide">
      <PageHead title="Recaps" lead="Draft a summary, review it, publish it to the players." />
      <ErrorBox error={drafts.error ?? entries.error ?? act.error} />
      <EndingNotice inRecaps onOpen={setSel} />
      <div className="cols">
        <aside className="col-1 stack" style={{ maxWidth: 420 }}>
          <div className="card">
            <h3 style={{ margin: 0 }}>New draft</h3>
            <Field label="From which recording" help="Leave empty to use everything since the last published session.">
              <select value={audioId} onChange={(e) => setAudioId(e.target.value)}>
                <option value="">Everything since the last entry</option>
                {(sessions.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name} · {day(s.startedAt)}</option>)}
              </select>
            </Field>
            <button className="btn primary" disabled={act.busy} onClick={() => void create()}>Draft a summary</button>
            {already && (
              <div className="stack tight" role="status" data-testid="draft-exists">
                <span className="small">You already have a draft of this session that isn't approved yet: <strong>{already.title}</strong>, {day(already.createdAt)}.</span>
                <div className="row">
                  <button type="button" className="btn primary small" onClick={() => { setSel(already.id); setAlready(null); }}>Open it</button>
                  <button type="button" className="btn small" disabled={act.busy} onClick={() => void create(true)}>Make another</button>
                </div>
              </div>
            )}
          </div>
          <div className="card flush list">
            <h3 style={{ margin: 0, padding: '12px 14px' }}>Drafts</h3>
            {(drafts.data ?? []).length ? drafts.data!.map((d) => (
              <button key={d.id} type="button" className={`list-item${sel === d.id ? ' active' : ''}`} aria-current={(sel === d.id) || undefined} onClick={() => setSel(d.id)}>
                <span className="stack tight grow"><strong>{d.title}</strong><span className="tiny muted">{day(d.createdAt)} · v{d.version}{d.writing ? ' · the model is working' : ''}{d.entryId ? ' · published' : ''}</span></span>
              </button>
            )) : <div style={{ padding: '0 14px 12px' }} className="muted small">No drafts yet.</div>}
          </div>
          <div className="card flush list">
            <h3 style={{ margin: 0, padding: '12px 14px' }}>Published</h3>
            {(entries.data ?? []).length ? entries.data!.map((e) => (
              <div key={e.id} className="list-item">
                <span className="stack tight grow"><strong>{entryLabel(e.number, e.title)}</strong><span className="tiny muted">{span(e)}{e.published ? '' : ' · unpublished'}</span></span>
                {e.published && e.draftId && <button className="btn small" onClick={() => setSel(e.draftId!)}>Edit</button>}
                {e.published && <button className="btn small" disabled={act.busy} onClick={() => void unpublish(e.id)}>Unpublish</button>}
                {!e.published && e.draftId && <button className="btn small" onClick={() => setSel(e.draftId!)}>Open draft</button>}
              </div>
            )) : <div style={{ padding: '0 14px 12px' }} className="muted small">Nothing published yet.</div>}
          </div>
        </aside>
        <section className="col-2">
          {sel ? <Review key={sel} id={sel} onGone={() => { setSel(null); void drafts.reload(); }} onChange={() => { void drafts.reload(); void entries.reload(); }} /> : <Empty>Pick a draft, or make a new one.</Empty>}
        </section>
      </div>
    </div>
  );
}

/** How long ago, counting up. */
function Since({ iso }: { iso: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return <>{s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}</>;
}

function Review({ id, onGone, onChange }: { id: string; onGone: () => void; onChange: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const d = useLoad<Draft>(() => w.call('GET', `/sessionlog/drafts/${id}`), [w, id], ['sessionlog']);
  const asking = useAction(); // the model's work, apart from act: editing and approving never wait for it
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [instr, setInstr] = useState('');
  const [leaks, setLeaks] = useState<{ overlaps: Overlap[]; blocked: boolean; audited?: boolean; judges?: ('arbiter' | 'audit')[] } | null>(null);
  const [prop, setProp] = useState<{ minutes: number; reason: string; edit: boolean } | null>(null);
  const [done, setDone] = useState('');
  const [ask, setAsk] = useState(false);

  // What the boxes were last filled with: text the GM is typing is never replaced by the model's.
  const filled = useRef<{ text: string; title: string } | null>(null);
  useEffect(() => {
    if (!d.data) return;
    const f = filled.current;
    if (!f || text === f.text) setText(d.data.markdown);
    if (!f || title === f.title) setTitle(d.data.title);
    filled.current = { text: d.data.markdown, title: d.data.title };
    setLeaks(null);
  }, [d.data?.version, d.data?.id, d.data?.markdown, d.data?.title]); // eslint-disable-line react-hooks/exhaustive-deps
  const proposal = JSON.stringify(d.data?.proposal ?? null);
  useEffect(() => { const p = JSON.parse(proposal) as Proposal | null; setProp(p ? { minutes: p.minutes, reason: p.reason, edit: false } : null); }, [proposal]);

  const call = <T,>(method: string, path: string, body?: unknown) => w.call<T>(method, `/sessionlog/drafts/${id}${path}`, body);
  const reloadAll = async () => { await d.reload(); onChange(); };

  const save = () => act.run(async () => { await call('PUT', '', { markdown: text, title }); await reloadAll(); });
  const revise = () => asking.run(async () => { await call('POST', '/revise', { instruction: instr }); setInstr(''); await reloadAll(); });
  const restore = (n: number) => act.run(async () => { await call('POST', '/restore', { version: n }); filled.current = null; await reloadAll(); });
  const check = () => act.run(async () => setLeaks(await call('GET', '/leakcheck')));
  const date = (accept: boolean) => act.run(async () => { await call('POST', '/date', accept ? { accept: true, minutes: prop?.minutes, reason: prop?.reason } : { accept: false }); await reloadAll(); });
  const publish = (force: boolean) => act.run(async () => {
    if (text !== d.data?.markdown || title !== d.data?.title) await call('PUT', '', { markdown: text, title });
    try {
      const e = await call<Entry>('POST', '/publish', force ? { force: true } : {});
      setDone(`Published as session ${e.number}.${(e as any).sessionClosed ? ' The session is finished: the after-session work is running.' : ''}`); setLeaks(null);
      await reloadAll();
    } catch (err) {
      // Show what overlaps, so the GM can fix it or publish anyway.
      setLeaks(await call('GET', '/leakcheck'));
      throw err;
    }
  });
  const approve = () => act.run(async () => {
    if (text !== d.data?.markdown || title !== d.data?.title) await call('PUT', '', { markdown: text, title });
    const r = await call<{ sessionClosed: boolean }>('POST', '/approve');
    setDone(r.sessionClosed ? 'Recap approved. The session is finished: the after-session work is running.' : 'Recap approved.');
    setAsk(true);
    await reloadAll();
  });
  const stop = () => act.run(async () => { await call('POST', '/stop'); await reloadAll(); });
  const writeAgain = () => asking.run(async () => { await call('POST', '/write'); await reloadAll(); });
  const remove = () => act.run(async () => { await call('DELETE', ''); onGone(); });

  if (!d.data) return d.error ? <ErrorBox error={d.error} /> : <Loading />;
  const dr = d.data;
  const dirty = text !== dr.markdown || title !== dr.title;
  return (
    <div className="stack">
      <ErrorBox error={act.error ?? asking.error ?? d.error} />
      {dr.writing && (
        <div className="card row between" role="status" data-testid="model-writing">
          <span className="small"><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> {dr.writing.step === 'date' ? 'The summary is in. The model is working out how much time passed in the world' : dr.writing.step === 'revise' ? 'The model is revising this recap' : 'The model is writing this recap. Until then you see what was recorded'} (<Since iso={dr.writing.since} />). You can edit, approve or publish now; your own text is kept.</span>
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void stop()} data-testid="stop-model">Stop the model</button>
        </div>
      )}
      {!dr.writing && dr.modelError && (
        <div className="card stack tight" role="alert" data-testid="model-failed">
          <strong>The model didn't write this recap</strong>
          <span className="small">{dr.modelError} {dr.usedModel ? '' : 'Below is only what was recorded, mostly quotes from the table.'}</span>
          <div className="row"><button type="button" className="btn primary small" disabled={asking.busy || !!dr.entryId} onClick={() => void writeAgain()} data-testid="write-again">Ask the model again</button></div>
        </div>
      )}
      {done && <div className="card" role="status">{done}</div>}
      <div className="card stack">
        <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
        <Field label={`Summary (Markdown) · version ${dr.version}`} help={dr.usedModel ? 'Written by the model from the players’ transcript. Check it before publishing.' : 'Built from the recorded data (no model). Edit freely.'}>
          <textarea rows={16} value={text} onChange={(e) => setText(e.target.value)} style={{ width: '100%', fontFamily: 'inherit' }} />
        </Field>
        <div className="row">
          <button className="btn primary" disabled={act.busy || !dirty} onClick={() => void save()}>Save as new version</button>
          <button className="btn danger" disabled={act.busy} onClick={() => void remove()}>Delete draft</button>
        </div>
        <Field label="Ask the model to revise it"><input value={instr} onChange={(e) => setInstr(e.target.value)} placeholder="Make it shorter, and mention the lighthouse" maxLength={2000} /></Field>
        <button className="btn" disabled={asking.busy || !!dr.writing || !instr.trim() || dirty} onClick={() => void revise()}>Revise</button>
        {dirty && <p className="tiny muted">Save your edits before asking for a revision.</p>}
      </div>

      <div className="card stack">
        <h3 style={{ margin: 0 }}>Date change</h3>
        {dr.dateStatus === 'accepted' ? <p className="small">Applied: the world clock moved{dr.proposal?.travel ? ` (travel ${dr.proposal.travel.from} to ${dr.proposal.travel.to})` : ''}.</p>
          : dr.dateStatus === 'declined' ? <p className="small muted">Declined. The clock was not changed.</p>
          : prop ? (
            <>
              <p className="small">The model suggests that {Math.round(prop.minutes / 144) / 10} days passed{dr.proposal?.travel ? `, travelling from ${dr.proposal.travel.from} to ${dr.proposal.travel.to}` : ''}. Nothing moves until you accept.</p>
              {prop.edit && (
                <div className="row">
                  <Field label="Minutes"><input type="number" min={1} value={prop.minutes} onChange={(e) => setProp({ ...prop, minutes: Number(e.target.value) })} style={{ width: 120 }} /></Field>
                  <Field label="Reason (goes in the clock log)"><input value={prop.reason} onChange={(e) => setProp({ ...prop, reason: e.target.value })} maxLength={200} /></Field>
                </div>
              )}
              <div className="row">
                <button className="btn primary" disabled={act.busy} onClick={() => void date(true)}>Accept</button>
                <button className="btn" onClick={() => setProp({ ...prop, edit: !prop.edit })}>{prop.edit ? 'Done editing' : 'Edit'}</button>
                <button className="btn" disabled={act.busy} onClick={() => void date(false)}>Decline</button>
              </div>
            </>
          ) : <p className="small muted">No date change proposed. Use the Clock page to move time.</p>}
      </div>

      <DayByDay dr={dr} reload={reloadAll} />

      <div className="card stack">
        <h3 style={{ margin: 0 }}>Publish</h3>
        <p className="small muted">Publishing first checks the summary against GM-only pages, secrets and everything said off the record. Approving or publishing a recap finishes a session that is ending.</p>
        <div className="row">
          <button className="btn" disabled={act.busy} onClick={() => void approve()} data-testid="approve-recap">Approve without publishing</button>
          {dr.approvedAt && <span className="tiny muted">Approved {new Date(dr.approvedAt).toLocaleString()}</span>}
          <button className="btn" disabled={act.busy} onClick={() => void check()}>Check for leaks</button>
          <button className="btn primary" disabled={act.busy} onClick={() => void publish(false)}>{dr.entryId ? 'Publish this revision' : 'Publish'}</button>
          {leaks && leaks.overlaps.length > 0 && !leaks.blocked && <button className="btn danger" disabled={act.busy} onClick={() => void publish(true)}>Publish anyway</button>}
        </div>
        {ask && !dr.entryId && <ShareAsk draftId={id} publish={() => publish(false)} onLater={() => setAsk(false)} />}
        {leaks && (leaks.overlaps.length === 0 ? <p className="small" role="status">No overlap with GM-only text found{leaks.audited ? ` (${(leaks.judges ?? ['audit']).map((j) => (j === 'arbiter' ? 'Arbiter' : 'the audit model')).join(' and ')} looked too)` : ''}.</p> : (
          <div className="stack tight" role="alert">
            <strong>{leaks.blocked ? 'Remove the aside passages before publishing (they can never be published):' : 'These passages repeat or hint at GM-only text. Look at each one before you publish:'}</strong>
            {leaks.overlaps.map((o, i) => <div key={i} className="error-box"><div>“{o.text}”</div><div className="tiny">{o.kind === 'terms' ? `Uses words only GM-only text has (${(o.terms ?? []).join(', ')}). From: ${o.source}` : o.kind === 'model' ? `The audit model thinks this hints at a GM note${o.why ? `: ${o.why}` : ''}. From: ${o.source}` : o.kind === 'arbiter' ? `Arbiter scored this ${Math.round((o.score ?? 0) * 100)}% like a GM note${o.why ? `: “${o.why}”` : ''}. From: ${o.source}` : `From: ${o.source}`}{o.aside ? ' (never publishable)' : ''}</div></div>)}
          </div>
        ))}
      </div>

      <div className="card stack">
        <h3 style={{ margin: 0 }}>Versions</h3>
        {dr.versions.map((v) => (
          <div key={v.n} className="row between">
            <span className="small">v{v.n} · {new Date(v.createdAt).toLocaleString()} · {v.note}</span>
            {v.n !== dr.version && <button className="btn small" disabled={act.busy} onClick={() => void restore(v.n)}>Restore</button>}
          </div>
        ))}
      </div>

      <div className="card stack">
        <h3 style={{ margin: 0 }}>GM notes <span className="chip">never published</span></h3>
        {dr.gmNotes ? <Markdown text={dr.gmNotes} /> : <p className="small muted">No GM-only lines were recorded.</p>}
      </div>
    </div>
  );
}

/**
 * The day-by-day log on a draft: where the party went and what people did, one line each, on the in-world day. Built
 * from the clock log, accepted travel, encounters and downtime; the GM fixes it here and it reaches the world calendar
 * only when the session log is published.
 */
function DayByDay({ dr, reload }: { dr: Draft; reload: () => Promise<void> }) {
  const { w, members } = useWorld();
  const act = useAction();
  const [lines, setLines] = useState<Line[]>(dr.timeline);
  useEffect(() => setLines(dr.timeline), [dr.timeline]);
  const base = Math.floor(Math.min(dr.worldStart, ...dr.timeline.map((l) => l.minutes)) / 1440) * 1440;
  const dayOf = (m: number) => Math.floor((m - base) / 1440) + 1;
  const hourOf = (m: number) => Math.floor((((m % 1440) + 1440) % 1440) / 60);
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const at = (day: number, hour: number) => base + (Math.max(1, day) - 1) * 1440 + Math.min(23, Math.max(0, hour)) * 60;
  // Live editing: each change saves itself a moment after you stop typing (a line with no text waits until it has some).
  const plain = (ls: Line[]) => JSON.stringify(ls.map(({ label: _l, ...x }) => x));
  const [saved, setSaved] = useState(() => plain(dr.timeline));
  const [state, setState] = useState<'saved' | 'saving' | 'waiting' | 'error'>('saved');
  useEffect(() => setSaved(plain(dr.timeline)), [dr.timeline]);
  const current = plain(lines);
  useEffect(() => {
    if (current === saved) { setState('saved'); return; }
    if (lines.some((l) => !l.text.trim())) { setState('waiting'); return; }
    setState('saving');
    const t = setTimeout(() => {
      w.call('PUT', `/sessionlog/drafts/${dr.id}/timeline`, { items: JSON.parse(current) })
        .then(() => { setSaved(current); setState('saved'); })
        .catch(() => setState('error'));
    }, 700);
    return () => clearTimeout(t);
  }, [current, saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const rebuild = () => act.run(async () => { await w.call('POST', `/sessionlog/drafts/${dr.id}/timeline/rebuild`); await reload(); });
  const players = (members ?? []).filter((m) => m.role !== 'guest');
  return (
    <div className="card stack" aria-label="Day by day">
      <h3 style={{ margin: 0 }}>Day by day</h3>
      <p className="small muted" style={{ margin: 0 }}>Where the party went and what people did, on the world calendar. Built from the clock log, travel, encounters and downtime. {dr.entryId ? 'Published: your changes show on the calendar right away.' : 'Players see it on the calendar once you publish.'} Changes save as you type.</p>
      {lines.length === 0 && <p className="small muted" style={{ margin: 0 }}>Nothing recorded yet. Add a line, or move the clock with a reason (like "Travelled to Saltmarsh") and rebuild.</p>}
      {lines.map((l, i) => (
        <div key={l.id ?? i} className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Day"><input type="number" min={1} value={dayOf(l.minutes)} onChange={(e) => set(i, { minutes: at(Number(e.target.value), hourOf(l.minutes)), label: undefined })} style={{ width: 64 }} /></Field>
          <Field label="Hour"><input type="number" min={0} max={23} value={hourOf(l.minutes)} onChange={(e) => set(i, { minutes: at(dayOf(l.minutes), Number(e.target.value)), label: undefined })} style={{ width: 64 }} /></Field>
          <Field label="What"><select value={l.kind} onChange={(e) => set(i, { kind: e.target.value as Line['kind'] })}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Who"><select value={l.who ?? ''} onChange={(e) => set(i, { who: e.target.value || null })}><option value="">The party</option>{players.map((m) => <option key={m.id} value={m.id}>{m.character_name ?? m.display_name}</option>)}</select></Field>
          <Field label={l.label ?? 'Line'}><input value={l.text} onChange={(e) => set(i, { text: e.target.value })} maxLength={300} style={{ minWidth: 220 }} /></Field>
          <button className="btn small danger" type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div className="row">
        <button className="btn small" type="button" onClick={() => setLines([...lines, { id: `tl_man${Date.now().toString(36)}`, minutes: lines.length ? lines[lines.length - 1].minutes : base + 8 * 60, kind: 'did', text: '', who: null }])}>Add a line</button>
        <button className="btn small" disabled={act.busy || state === 'saving'} onClick={() => void rebuild()} title="Build the lines again from the records; lines you added by hand stay">Rebuild from records</button>
        <span className="small muted" role="status" aria-live="polite">{state === 'saving' ? 'Saving…' : state === 'waiting' ? 'A line needs some text before it saves' : state === 'error' ? "Couldn't save. Keep typing to try again" : 'All changes saved'}</span>
      </div>
      <ErrorBox error={act.error} />
    </div>
  );
}
