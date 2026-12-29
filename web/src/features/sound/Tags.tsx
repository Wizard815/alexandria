// Sound → Tags: the music tagger's tags (step 2) and picking music by vibe (step 3).
//
// Tags: Bard's guesses for each heard track, least sure first. Tap ✓ or ✗ on a tag to fix it (the tag learns from
// fixes once it has five of each), add a tag a track is missing, hear what sounds like a track. The tag list itself
// (names, the words Bard compares the music with) and tag packs are below.
// Genres from the web (step 4): the lookup switch, the GM's Discogs token and the genres under each track.
// Music by mood: the picker's mode (Auto, Half, Manual), the signals that ask for music, and "What fits?".
import { useEffect, useState } from 'react';
import { ErrorBox, Empty, Loading, Switch, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';

type Group = 'category' | 'subcategory' | 'type' | 'mood' | 'setting' | 'extra';
interface Tag { id: string; group: Group; name: string; prompt: string; parent: string | null; shipped: boolean; on: boolean }
interface HeadInfo { id: string; name: string; group: Group; yes: number; no: number; learned: boolean; accuracy: number | null; needs: { yes: number; no: number } }
interface TagsView { model: string | null; taggedAt: string | null; stale: boolean; groups: Group[]; vocab: Tag[]; heads: HeadInfo[]; thresholds: { apply: number; maybe: number; learnAt: { yes: number; no: number } } }
interface TrackTag { id: string; name: string; group: Group; p: number; src: 'gm' | 'learned' | 'heard'; state: 'on' | 'maybe' | 'off' }
interface WebSource { source: 'file' | 'wikidata' | 'discogs'; genres: string[]; url: string | null; error: string | null }
interface WebInfo { artist: string | null; title: string | null; album: string | null; from: 'tags' | 'name' | 'none'; sources: WebSource[] }
interface TrackRow { id: string; path: string; title: string; area: string; tags: TrackTag[]; spot: { x: number; y: number } | null; likeness?: number; web?: WebInfo | null }
interface LookupRun { state: 'running' | 'finished' | 'stopped' | 'failed'; error: string | null; total: number; done: number; found: number; failed: number; skipped: number }
interface LookupView { on: boolean; discogs: boolean; discogsNotice: string; counts: { library: number; known: number; read: number; withGenres: number; failed: number; bySource: Record<string, number> }; running: LookupRun | null }
interface Review { model: string | null; taggedAt: string | null; stale: boolean; untagged?: number; total: number; tracks: TrackRow[] }
interface PickRow { id: string; title: string; path: string; area: string; score?: number; fit?: number; why?: string[] }
interface Signal { on: boolean; vibe: string; mood: string | null; label: string }
interface Picker { mode: 'auto' | 'half' | 'manual'; signals: Record<string, Signal>; suggestion: { id: string; why: string; picks: PickRow[] } | null }

const GROUP_NAMES: Record<Group, string> = { category: 'Category', subcategory: 'Subcategory', type: 'Type', mood: 'Mood', setting: 'Setting', extra: 'Extras' };
const MODES: [Picker['mode'], string, string][] = [
  ['auto', 'Auto', 'Plays the best pick by itself (at most one change every 90 seconds, a fight starting changes at once).'],
  ['half', 'Half', 'Shows you a card with the pick: Play or Skip.'],
  ['manual', 'Manual', 'Shows you the top five; you choose.'],
];
const pct = (p: number) => `${Math.round(p * 100)}%`;
const SOURCE_NAMES: Record<WebSource['source'], string> = { file: 'File', wikidata: 'Wikidata', discogs: 'Discogs' };

/** Who the track is and the genres each source gave. Discogs genres carry their link and notice (Discogs' terms). */
function WebGenres({ web }: { web: WebInfo }) {
  const said = web.sources.filter((s) => s.genres.length);
  if (!web.artist && !said.length) return null;
  return (
    <div className="tiny muted" style={{ marginTop: 4 }}>
      {web.artist && <span>{web.artist}{web.title ? ` · ${web.title}` : ''}{web.from === 'name' ? ' (from the file name)' : ''}. </span>}
      {said.map((s) => (
        <span key={s.source} style={{ marginRight: 8 }}>
          {SOURCE_NAMES[s.source]}: {s.genres.join(', ')}
          {s.url && <> (<a href={s.url} target="_blank" rel="noreferrer">{s.source === 'discogs' ? 'Data provided by Discogs.' : 'source'}</a>)</>}
        </span>
      ))}
    </div>
  );
}

/** Step 4: genres from the file's tags and the web, as hints next to Bard. */
function WebLookup({ onDone }: { onDone: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const lv = useLoad(() => w.call<LookupView>('GET', '/vibetag/lookup'), [w]);
  const [token, setToken] = useState('');
  const v = lv.data;
  const running = v?.running?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => lv.reload(), 2000);
    return () => clearInterval(t);
  }, [running]);
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => { if (wasRunning && !running) onDone(); setWasRunning(running); }, [running]);
  const save = (b: Record<string, unknown>) => act.run(async () => { await w.call('PUT', '/vibetag/lookup', b); setToken(''); lv.reload(); });
  if (!v) return <ErrorBox error={lv.error} />;
  const r = v.running;
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="card-head"><h4 style={{ margin: 0 }}>Genres from the web</h4><span className="tiny muted">Artist and song come from the file's tags, else its name ("Artist - Song") or folders (Artist/Album/Song). The genres nudge the tags; what Bard hears counts most.</span></div>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Switch checked={v.on} label="Use genres from the web" disabled={act.busy} onChange={(on) => save({ on })} />
        <span>{v.on ? 'On' : 'Off'}</span>
        <button type="button" className="btn small primary" disabled={act.busy || running || !v.on} onClick={() => act.run(async () => { await w.call('POST', '/vibetag/lookup/run', {}); lv.reload(); })}>Look up genres</button>
        <button type="button" className="btn small ghost" disabled={act.busy || running || !v.on} onClick={() => act.run(async () => { await w.call('POST', '/vibetag/lookup/run', { force: true }); lv.reload(); })} title="Read every file and ask every source again">Look up all again</button>
        {running && <button type="button" className="btn small" onClick={() => act.run(async () => { await w.call('POST', '/vibetag/lookup/stop', {}); lv.reload(); })}>Stop</button>}
      </div>
      <p className="tiny muted" style={{ margin: '6px 0' }}>
        {r && (r.state === 'running' ? `Looking up ${r.done} of ${r.total}…` : `Last lookup ${r.state}: ${r.done} of ${r.total} files, ${r.found} with genres${r.failed ? `, ${r.failed} could not be asked` : ''}.`)}
        {' '}{v.counts.known} of {v.counts.library} files have an artist and song; {v.counts.withGenres} have genres (Wikidata {v.counts.bySource.wikidata ?? 0}, Discogs {v.counts.bySource.discogs ?? 0}).
      </p>
      {r?.error && <p className="tiny" style={{ color: 'var(--danger, #c33)' }}>{r.error}</p>}
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="tiny">Discogs</strong>
        {v.discogs ? <><span className="tiny">Your token is saved.</span><button type="button" className="btn small ghost" disabled={act.busy} onClick={() => save({ discogsToken: null })}>Remove</button></>
          : <><input type="password" autoComplete="off" placeholder="Personal access token" aria-label="Discogs personal access token" value={token} onChange={(e) => setToken(e.target.value)} />
            <button type="button" className="btn small" disabled={act.busy || !token.trim()} onClick={() => save({ discogsToken: token })}>Save</button>
            <span className="tiny muted">Optional. Make one at discogs.com → Settings → Developers.</span></>}
      </div>
      <p className="tiny muted" style={{ margin: '6px 0 0' }}>Wikidata needs no account. {v.discogsNotice}</p>
      <ErrorBox error={act.error} />
    </div>
  );
}

function Chip({ t, onFix, busy }: { t: TrackTag; onFix: (yes: boolean | null) => void; busy: boolean }) {
  const gm = t.src === 'gm';
  const style = t.state === 'on' ? { borderColor: 'var(--accent)', color: 'var(--accent-strong)' } : t.state === 'maybe' ? { borderStyle: 'dashed' as const } : { textDecoration: 'line-through', opacity: 0.7 };
  const title = gm ? 'You set this' : `${t.src === 'learned' ? 'Learned from your fixes' : 'Heard by Bard'}: ${pct(t.p)} sure`;
  return (
    <span className="chip" style={style} title={title}>
      {gm && '✓ '}{t.name}{!gm && t.state === 'maybe' ? ' ?' : ''}
      {gm
        ? <button type="button" className="btn small ghost" disabled={busy} onClick={() => onFix(null)} aria-label={`Undo your fix of ${t.name}`} title="Undo your fix">↺</button>
        : <>
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => onFix(true)} aria-label={`Yes, ${t.name}`} title="Yes, it is">✓</button>
            <button type="button" className="btn small ghost" disabled={busy} onClick={() => onFix(false)} aria-label={`No, not ${t.name}`} title="No, it is not">✗</button>
          </>}
    </span>
  );
}

function TrackLine({ t, vocab, fix, busy, onLike, like }: { t: TrackRow; vocab: Tag[]; fix: (trackId: string, tagId: string, yes: boolean | null) => void; busy: boolean; onLike?: () => void; like?: TrackRow[] | null }) {
  const [adding, setAdding] = useState('');
  const [allMaybes, setAllMaybes] = useState(false);
  const shown = new Set(t.tags.map((x) => x.id));
  // Sure tags and your own fixes always; the six likeliest maybes unless asked for all.
  const maybes = t.tags.filter((x) => x.state === 'maybe' && x.src !== 'gm');
  const visible = allMaybes ? t.tags : t.tags.filter((x) => x.state !== 'maybe' || x.src === 'gm' || maybes.indexOf(x) < 6);
  const hidden = t.tags.length - visible.length;
  const { w } = useWorld();
  const act = useAction();
  return (
    <div className="card" style={{ marginTop: 6, padding: '6px 10px' }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>{t.title}</strong>
        <span className="tiny muted">{t.path}{t.likeness !== undefined ? ` · ${pct(t.likeness)} alike` : ''}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => act.run(() => w.call('POST', '/sound/music/play', { trackId: t.id }))} title="Play it at the table">Play</button>
        {onLike && <button type="button" className="btn small ghost" onClick={onLike} title="The ten tracks that sound nearest to this one">{like ? 'Hide' : 'Sounds like this'}</button>}
      </div>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
        {t.tags.length === 0 && <span className="tiny muted">No tags yet.</span>}
        {visible.map((x) => <Chip key={x.id} t={x} busy={busy} onFix={(yes) => fix(t.id, x.id, yes)} />)}
        {hidden > 0 && <button type="button" className="btn small ghost" onClick={() => setAllMaybes(true)}>{hidden} more maybes</button>}
        <select value={adding} aria-label={`Add a tag to ${t.title}`} disabled={busy} onChange={(e) => { const v = e.target.value; setAdding(''); if (v) fix(t.id, v, true); }}>
          <option value="">+ tag</option>
          {vocab.filter((v) => v.on && !shown.has(v.id)).map((v) => <option key={v.id} value={v.id}>{GROUP_NAMES[v.group]}: {v.name}</option>)}
        </select>
      </div>
      {t.web && <WebGenres web={t.web} />}
      <ErrorBox error={act.error} />
      {like && (
        <div style={{ marginLeft: 16 }}>
          {like.length === 0 && <span className="tiny muted">Nothing else heard yet.</span>}
          {like.map((l) => <TrackLine key={l.id} t={l} vocab={vocab} fix={fix} busy={busy} />)}
        </div>
      )}
    </div>
  );
}

function TagList({ view, reload }: { view: TagsView; reload: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [nu, setNu] = useState<{ group: Group; name: string; prompt: string; parent: string }>({ group: 'category', name: '', prompt: '', parent: '' });
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);
  const heads = new Map(view.heads.map((h) => [h.id, h]));
  const go = (fn: () => Promise<any>) => act.run(async () => { const r = await fn(); setNote(r?.note ?? null); reload(); });
  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="card-head"><h4 style={{ margin: 0 }}>Tag list</h4><span className="tiny muted">The words are what Bard compares the music with: say how it sounds.</span></div>
      <ErrorBox error={act.error} />
      {note && <p className="tiny">{note}</p>}
      {view.groups.map((g) => (
        <div key={g} style={{ marginTop: 8 }}>
          <strong>{GROUP_NAMES[g]}</strong>
          {view.vocab.filter((t) => t.group === g).map((t) => {
            const h = heads.get(t.id);
            return (
              <div key={t.id} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', opacity: t.on ? 1 : 0.6 }}>
                <Switch checked={t.on} label={`Use ${t.name}`} disabled={act.busy} onChange={(on) => go(() => w.call('PUT', `/vibetag/vocab/${t.id}`, { on }))} />
                <span style={{ minWidth: 120 }}>{t.name}{t.parent ? <span className="tiny muted"> (in {view.vocab.find((p) => p.id === t.parent)?.name ?? t.parent})</span> : null}</span>
                <input style={{ flex: 1, minWidth: 200 }} aria-label={`Words for ${t.name}`} value={edit[t.id] ?? t.prompt} onChange={(e) => setEdit({ ...edit, [t.id]: e.target.value })} />
                {edit[t.id] !== undefined && edit[t.id] !== t.prompt && <button type="button" className="btn small" disabled={act.busy} onClick={() => go(async () => { const r = await w.call('PUT', `/vibetag/vocab/${t.id}`, { prompt: edit[t.id] }); setEdit((e) => { const n = { ...e }; delete n[t.id]; return n; }); return r; })}>Save</button>}
                {h && <span className="tiny muted" title="Your fixes for this tag">{h.learned ? `learned from ${h.yes}✓ ${h.no}✗` : h.yes || h.no ? `${h.yes}✓ ${h.no}✗, learns at ${view.thresholds.learnAt.yes} and ${view.thresholds.learnAt.no}` : ''}</span>}
                {!t.shipped && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => go(() => w.call('DELETE', `/vibetag/vocab/${t.id}`))} aria-label={`Delete ${t.name}`}>Delete</button>}
              </div>
            );
          })}
        </div>
      ))}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 10, alignItems: 'center' }}>
        <select aria-label="Group" value={nu.group} onChange={(e) => setNu({ ...nu, group: e.target.value as Group })}>{view.groups.map((g) => <option key={g} value={g}>{GROUP_NAMES[g]}</option>)}</select>
        {nu.group === 'subcategory' && <select aria-label="Kind of" value={nu.parent} onChange={(e) => setNu({ ...nu, parent: e.target.value })}><option value="">Kind of…</option>{view.vocab.filter((t) => t.group === 'category').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}
        <input placeholder="Name, e.g. Pirates" aria-label="New tag name" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} />
        <input style={{ flex: 1, minWidth: 200 }} placeholder="How it sounds, e.g. rowdy sea shanty with accordion" aria-label="New tag words" value={nu.prompt} onChange={(e) => setNu({ ...nu, prompt: e.target.value })} />
        <button type="button" className="btn" disabled={act.busy || !nu.name.trim() || (nu.group === 'subcategory' && !nu.parent)} onClick={() => go(async () => { const r = await w.call('POST', '/vibetag/vocab', { group: nu.group, name: nu.name, ...(nu.prompt.trim() ? { prompt: nu.prompt } : {}), ...(nu.parent && nu.group === 'subcategory' ? { parent: nu.parent } : {}) }); setNu({ ...nu, name: '', prompt: '' }); return r; })}>Add tag</button>
      </div>
      <PackRow reload={reload} />
    </div>
  );
}

function PackRow({ reload }: { reload: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [fixes, setFixes] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const save = () => act.run(async () => {
    const p = await w.call('GET', `/vibetag/pack${fixes ? '?labels=1' : ''}`);
    const url = URL.createObjectURL(new Blob([JSON.stringify(p, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'music-tags.alxtags.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  });
  const load = (f: File) => act.run(async () => {
    const r = await w.call<any>('POST', '/vibetag/pack', JSON.parse(await f.text()));
    setNote(`${r.tags} tags and ${r.heads} learned tags came in${r.labels ? `, with ${r.labels} fixes` : ''}.${r.note ? ` ${r.note}` : ''}`);
    reload();
  });
  return (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
      <strong>Tag pack</strong>
      <label className="tiny"><input type="checkbox" checked={fixes} onChange={(e) => setFixes(e.target.checked)} /> with my fixes</label>
      <button type="button" className="btn small" disabled={act.busy} onClick={save}>Export</button>
      <label className="btn small">Import<input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void load(f); }} /></label>
      <span className="tiny muted">A pack's learned tags only fit the Bard model that trained them.</span>
      {note && <span className="tiny">{note}</span>}
      <ErrorBox error={act.error} />
    </div>
  );
}

export function TagsTab() {
  const { w } = useWorld();
  const act = useAction();
  const [filter, setFilter] = useState<{ tag: string; state: string; q: string }>({ tag: '', state: '', q: '' });
  const [limit, setLimit] = useState(30);
  const [like, setLike] = useState<Record<string, TrackRow[]>>({});
  const tv = useLoad(() => w.call<TagsView>('GET', '/vibetag/tags'), [w]);
  const qs = new URLSearchParams({ limit: String(limit), ...(filter.tag ? { tag: filter.tag } : {}), ...(filter.tag && filter.state ? { state: filter.state } : {}), ...(filter.q ? { q: filter.q } : {}) });
  const rv = useLoad(() => w.call<Review>('GET', `/vibetag/review?${qs}`), [w, qs.toString()]);
  const [rows, setRows] = useState<TrackRow[]>([]);
  useEffect(() => { if (rv.data) setRows(rv.data.tracks); }, [rv.data]);
  const v = tv.data;
  const fix = (trackId: string, tagId: string, yes: boolean | null) => act.run(async () => {
    const r = await w.call<{ track: TrackRow | null }>('PUT', `/vibetag/review/${trackId}/${tagId}`, { yes });
    if (r.track) setRows((l) => l.map((x) => (x.id === trackId ? { ...r.track!, web: x.web } : x)));
    setLike((m) => Object.fromEntries(Object.entries(m).map(([k, l]) => [k, l.map((x) => (x.id === trackId && r.track ? { ...r.track, likeness: x.likeness } : x))])));
    tv.reload();
  });
  const toggleLike = (id: string) => {
    if (like[id]) { setLike((m) => { const n = { ...m }; delete n[id]; return n; }); return; }
    void act.run(async () => { const l = await w.call<TrackRow[]>('GET', `/vibetag/review/${id}/like`); setLike((m) => ({ ...m, [id]: l })); });
  };
  const tagAll = () => act.run(async () => { await w.call('POST', '/vibetag/tags/run'); tv.reload(); rv.reload(); });

  if (tv.loading && !v) return <Loading what="the tags" />;
  return (
    <div>
      <MoodPicker />
      <div className="card" style={{ marginTop: 12 }}>
        <div className="card-head"><h3 style={{ margin: 0 }}>Tags</h3><span className="tiny muted">Least sure first. ✓ and ✗ teach the tag; dashed tags are maybes.</span></div>
        <ErrorBox error={tv.error ?? rv.error ?? act.error} />
        {v && !v.model && <Empty>Bard has not heard the library yet. On the Tagger tab, press "Listen to the library" first.</Empty>}
        {v?.model && (
          <>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="btn primary" disabled={act.busy} onClick={tagAll} title="Tags every heard track again (Bard learns any new tag words first)">Tag the library</button>
              <span className="tiny muted">{v.taggedAt ? `Tagged ${when(v.taggedAt)}${v.stale ? ', with another model: tag again' : ''}.` : 'Not tagged yet.'}{rv.data?.untagged ? ` ${rv.data.untagged} heard tracks have no tags yet.` : ''}</span>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
              <select aria-label="Only tracks with this tag" value={filter.tag} onChange={(e) => setFilter({ ...filter, tag: e.target.value })}>
                <option value="">All tracks</option>
                {v.vocab.filter((t) => t.on).map((t) => <option key={t.id} value={t.id}>{GROUP_NAMES[t.group]}: {t.name}</option>)}
              </select>
              {filter.tag && <select aria-label="How sure" value={filter.state} onChange={(e) => setFilter({ ...filter, state: e.target.value })}><option value="">on or maybe</option><option value="on">on</option><option value="maybe">maybe</option></select>}
              <input placeholder="Search file names" aria-label="Search file names" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
              <span className="tiny muted">{rv.data ? `${rv.data.total} tracks` : ''}</span>
            </div>
            {rows.map((t) => <TrackLine key={t.id} t={t} vocab={v.vocab} fix={fix} busy={act.busy} onLike={() => toggleLike(t.id)} like={like[t.id] ?? null} />)}
            {rv.data && rv.data.total > rows.length && <button type="button" className="btn small" style={{ marginTop: 8 }} onClick={() => setLimit(limit + 30)}>Show more</button>}
          </>
        )}
        <WebLookup onDone={() => { tv.reload(); rv.reload(); }} />
        {v && <TagList view={v} reload={() => { tv.reload(); rv.reload(); }} />}
      </div>
    </div>
  );
}

function MoodPicker() {
  const { w } = useWorld();
  const act = useAction();
  const pk = useLoad(() => w.call<Picker>('GET', '/vibetag/picker'), [w]);
  const [vibe, setVibe] = useState('');
  const [picks, setPicks] = useState<PickRow[] | null>(null);
  const p = pk.data;
  const save = (body: unknown) => act.run(async () => { await w.call('PUT', '/vibetag/picker', body); pk.reload(); });
  return (
    <div className="card">
      <div className="card-head"><h3 style={{ margin: 0 }}>Music by mood</h3><span className="tiny muted">Picks music by its tags when a fight starts or ends, the party reaches a town or leaves it, or Minerva plays a vibe.</span></div>
      <ErrorBox error={pk.error ?? act.error} />
      {p && (
        <>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} role="radiogroup" aria-label="Picker mode">
            {MODES.map(([m, label, help]) => <button key={m} type="button" role="radio" aria-checked={p.mode === m} className={`btn small${p.mode === m ? ' primary' : ''}`} disabled={act.busy} title={help} onClick={() => save({ mode: m })}>{label}</button>)}
            <span className="tiny muted">{MODES.find((x) => x[0] === p.mode)?.[2]}</span>
          </div>
          <div style={{ marginTop: 8 }}>
            {Object.entries(p.signals).map(([k, s]) => (
              <div key={k} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Switch checked={s.on} label={s.label} disabled={act.busy} onChange={(on) => save({ signals: { [k]: { on } } })} />
                <span style={{ minWidth: 200 }}>{s.label}</span>
                <SignalWords value={s.vibe} disabled={act.busy} onSave={(v2) => save({ signals: { [k]: { vibe: v2 } } })} />
                <select aria-label={`${s.label}: mood`} value={s.mood ?? ''} disabled={act.busy} onChange={(e) => save({ signals: { [k]: { mood: e.target.value || null } } })}>
                  <option value="">any mood</option>{['calm', 'tense', 'sneaky', 'combat'].map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
            ))}
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            <input style={{ flex: 1, minWidth: 220 }} placeholder="What fits? e.g. tense forest exploration" aria-label="Vibe" value={vibe} onChange={(e) => setVibe(e.target.value)} />
            <button type="button" className="btn" disabled={act.busy || !vibe.trim()} onClick={() => act.run(async () => setPicks((await w.call<{ picks: PickRow[] }>('POST', '/vibetag/pick', { vibe })).picks))}>What fits?</button>
          </div>
          {picks && picks.length === 0 && <p className="tiny muted">Nothing fits yet: tag the library, or give tracks a mood spot.</p>}
          {picks?.map((x) => (
            <div key={x.id} className="row" style={{ gap: 8, alignItems: 'center', marginTop: 4 }}>
              <button type="button" className="btn small" disabled={act.busy} onClick={() => act.run(() => w.call('POST', '/sound/music/play', { trackId: x.id }))}>Play</button>
              <span>{x.title}</span><span className="tiny muted">{x.path}{x.why?.length ? ` · ${x.why.join(', ')}` : ''}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

function SignalWords({ value, onSave, disabled }: { value: string; onSave: (v: string) => void; disabled: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <>
      <input aria-label="Vibe words" value={v} onChange={(e) => setV(e.target.value)} style={{ width: 180 }} />
      {v !== value && <button type="button" className="btn small" disabled={disabled} onClick={() => onSave(v)}>Save</button>}
    </>
  );
}
