// Sound → Tagger: the music tagger's first step. Bard (the music listener) hears the music library and keeps what
// it heard; a timing run shows how long the whole library takes on this server.
import { useEffect } from 'react';
import { ErrorBox, Empty, Loading, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { when } from '../../lib/format.ts';

interface Run {
  id: string; kind: 'listen' | 'time'; model: string; state: string; startedAt: string; finishedAt: string | null;
  total: number; done: number; cached: number; failed: number; clips: number; warmMs: number;
  perTrackMs: number | null; perClipMs: number | null; libraryTracks: number; wholeLibraryMs: number | null;
  errors: { path: string; error: string }[];
}
interface Status {
  bard: { set: boolean; model: string | null; heardAs: string | null; note: string | null };
  library: { tracks: number; listened: number };
  running: Run | null;
  last: { time: Run | null; listen: Run | null };
}

const secs = (ms: number | null) => (ms === null ? '?' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const span = (ms: number | null) => {
  if (ms === null) return '?';
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'under a minute';
  if (m < 90) return `about ${m} minute${m === 1 ? '' : 's'}`;
  return `about ${(m / 60).toFixed(1)} hours`;
};

function RunLine({ r, title }: { r: Run; title: string }) {
  return (
    <div className="card" style={{ marginTop: 8 }}>
      <div className="card-head"><h4 style={{ margin: 0 }}>{title}</h4><span className="tiny muted">{when(r.finishedAt ?? r.startedAt)} · {r.state}</span></div>
      <p style={{ margin: '4px 0' }}>
        {r.done} heard{r.cached ? `, ${r.cached} already heard` : ''}{r.failed ? `, ${r.failed} failed` : ''} of {r.total}.
        {r.perTrackMs !== null && <> {secs(r.perTrackMs)} a track ({secs(r.perClipMs)} a clip for the model).</>}
      </p>
      {r.kind === 'time' && r.wholeLibraryMs !== null && (
        <p style={{ margin: '4px 0' }}><strong>The whole library ({r.libraryTracks} tracks) would take {span(r.wholeLibraryMs)}.</strong></p>
      )}
      <p className="tiny muted" style={{ margin: 0 }}>Model {r.model || 'not reached'}{r.warmMs ? `, loaded in ${secs(r.warmMs)}` : ''}.</p>
      {r.errors.length > 0 && <ul className="tiny">{r.errors.map((e, i) => <li key={i}>{e.path ? `${e.path}: ` : ''}{e.error}</li>)}</ul>}
    </div>
  );
}

export function TaggerTab() {
  const { w } = useWorld();
  const act = useAction();
  const st = useLoad(() => w.call<Status>('GET', '/vibetag/status'), [w]);
  const s = st.data;
  const running = !!s?.running;

  // While Bard is listening, check every two seconds.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => st.reload(), 2000);
    return () => clearInterval(t);
  }, [running]);

  const go = (path: string, body: unknown = {}) => act.run(async () => { await w.call('POST', path, body); st.reload(); });

  if (st.loading && !s) return <Loading what="the music tagger" />;
  return (
    <div className="card">
      <div className="card-head"><h3 style={{ margin: 0 }}>Music tagger</h3><span className="tiny muted">Bard listens to your music so it can be tagged by how it sounds. Then open Tags.</span></div>
      <ErrorBox error={st.error ?? act.error} />
      {s && !s.bard.set && <Empty>{s.bard.note}</Empty>}
      {s && (
        <>
          <p style={{ margin: '4px 0' }}>{s.library.listened} of {s.library.tracks} tracks heard{s.bard.heardAs ? ` by ${s.bard.heardAs}` : ''}.</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button className="btn" disabled={act.busy || running || !s.bard.set || !s.library.tracks} onClick={() => go('/vibetag/time', { count: 50 })} title="Listens to 50 tracks spread over the library (again, even if heard) and says how long the whole library would take">Time 50 tracks</button>
            <button className="btn primary" disabled={act.busy || running || !s.bard.set || !s.library.tracks} onClick={() => go('/vibetag/listen')}>Listen to the library</button>
            {running && <button className="btn" disabled={act.busy} onClick={() => go('/vibetag/stop')}>Stop</button>}
          </div>
          {s.running && (
            <p className="tiny" style={{ marginTop: 8 }}>
              {s.running.state === 'warming' ? 'Loading the model (the first time it also downloads it)…' : `Listening: ${s.running.done + s.running.cached + s.running.failed} of ${s.running.total}…`}
            </p>
          )}
          {!s.running && s.last.time && <RunLine r={s.last.time} title="Last timing run" />}
          {!s.running && s.last.listen && <RunLine r={s.last.listen} title="Last listen" />}
        </>
      )}
    </div>
  );
}
