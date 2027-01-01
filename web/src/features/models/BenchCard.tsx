// Admin → Models → Test models: the same GM and player questions to the models in use and to others, answered on copies
// of this server's data that are deleted afterwards (librarian/src/features/modelbench, docs/MODEL_TESTING.md).
import { useEffect, useState } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { useLoad } from '../../lib/world.tsx';
import { ErrorBox, Field, Loading, Markdown, useAction } from '../../ui/index.tsx';

type Who = 'gm' | 'player';
type Grade = 'pass' | 'fail' | 'read';
interface Pick { providerId: string; model: string }
interface Candidate { label: string; gm: Pick | null; player: Pick | null }
interface Question { who: Who; text: string; expect?: string[]; pageId?: string; secret?: boolean }
interface Answer { question: number; status: 'done' | 'error' | 'timeout' | 'skipped'; text: string; grade: Grade; notes: string[]; totalMs: number; firstMs: number | null; tokens: number | null; tools: string[]; proposed: string[]; cited: string[] }
interface Result { label: string; models: Record<Who, string>; ready: Record<Who, { ok: boolean; ms: number; error?: string } | null>; answers: Answer[] }
interface RunView { id: string; worldId: string; status: 'running' | 'done' | 'stopped' | 'failed'; error: string | null; startedAt: string; settingsUnchanged: boolean | null; candidates: Candidate[]; questionCount: number; questions?: Question[]; results?: Result[] }
interface Info { worlds: { id: string; name: string; players: { id: string; name: string }[] }[]; providers: { id: string; name: string; location: 'local' | 'cloud' }[]; now: Record<Who, { model: string; provider: string | null } | null>; runs: RunView[]; running: string | null; blocked: string | null }
interface Row { gm: string; player: string }

const GRADES: Record<Grade, [string, string]> = { pass: ['green', 'passed'], fail: ['red', 'failed'], read: ['', 'read it yourself'] };
const STATUS: Record<RunView['status'], string> = { running: 'running', done: 'finished', stopped: 'stopped', failed: 'failed' };
const secs = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)} s`);
const middle = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : null);
const unpack = (v: string): Pick | null => { const i = v.indexOf(' '); return i < 0 ? null : { providerId: v.slice(0, i), model: v.slice(i + 1) }; };
const short = (model: string) => model.split('/').at(-1) ?? model;

function ModelSelect({ value, onChange, options, label, now }: { value: string; onChange: (v: string) => void; options: { value: string; text: string }[]; label: string; now: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">As now ({now})</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
    </select>
  );
}

export default function BenchCard({ models }: { models: Record<string, { id: string }[]> }) {
  const { client } = useAuth();
  const info = useLoad(() => client.request<Info>('GET', '/api/admin/modelbench'), []);
  const a = useAction();
  const [world, setWorld] = useState('');
  const [player, setPlayer] = useState('');
  const [rows, setRows] = useState<Row[]>([{ gm: '', player: '' }]);
  const [lines, setLines] = useState<Record<Who, string>>({ gm: '', player: '' });
  const [known, setKnown] = useState<Question[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState<RunView | null>(null);
  const d = info.data;
  const w = d?.worlds.find((x) => x.id === world) ?? d?.worlds[0];

  // The questions a test of this world starts with; what was typed is replaced only when the world changes.
  useEffect(() => {
    if (!w) return;
    let alive = true;
    client.request<{ questions: Question[] }>('GET', `/api/admin/modelbench/questions?world=${encodeURIComponent(w.id)}`).then(({ questions }) => {
      if (!alive) return;
      setKnown(questions);
      const of = (who: Who) => questions.filter((q) => q.who === who).map((q) => q.text).join('\n');
      setLines({ gm: of('gm'), player: of('player') });
    }).catch(() => {});
    return () => { alive = false; };
  }, [client, w?.id]);

  // The open test, read again while it runs.
  const id = open ?? d?.running ?? null;
  useEffect(() => {
    if (!id) { setShown(null); return; }
    let t: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const tick = () => client.request<RunView>('GET', `/api/admin/modelbench/runs/${id}`).then((r) => {
      if (!alive) return;
      setShown(r);
      if (r.status === 'running') t = setTimeout(tick, 2000); else void info.reload();
    }).catch(() => { if (alive) t = setTimeout(tick, 5000); });
    void tick();
    return () => { alive = false; clearTimeout(t); };
  }, [client, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return <section className="card" data-testid="model-bench"><strong>Test models</strong><ErrorBox error={info.error} />{info.loading && <Loading />}</section>;
  if (!w) return <section className="card" data-testid="model-bench"><strong>Test models</strong><p className="muted small">Only a world’s own GM can test models on it, because the answers hold GM notes. Sign in with an admin account that is a GM.</p></section>;

  const options = d.providers.flatMap((p) => (models[p.id] ?? []).map((m) => ({ value: `${p.id} ${m.id}`, text: `${m.id}${d.providers.length > 1 ? ` (${p.name})` : ''}${p.location === 'cloud' ? ', cloud' : ''}` })));
  const cloud = rows.some((r) => [r.gm, r.player].some((v) => d.providers.find((p) => p.id === unpack(v)?.providerId)?.location === 'cloud'));
  const questions = (['gm', 'player'] as Who[]).flatMap((who) => lines[who].split('\n').map((t) => t.trim()).filter(Boolean).map((text) => known.find((q) => q.who === who && q.text === text) ?? { who, text }));
  const others = rows.filter((r) => r.gm || r.player);
  const running = d.running !== null || shown?.status === 'running';
  const start = () => a.run(async () => {
    const candidates: Candidate[] = [{ label: 'As now', gm: null, player: null }, ...others.map((r) => {
      const gm = unpack(r.gm); const pl = unpack(r.player);
      return { label: [...new Set([gm && short(gm.model), pl && short(pl.model)].filter(Boolean))].join(' + ').slice(0, 60), gm, player: pl };
    })];
    const r = await client.request<RunView>('POST', '/api/admin/modelbench/runs', { world: w.id, playerAccountId: player || undefined, candidates, questions });
    setOpen(r.id);
    await info.reload();
  });
  const stop = (rid: string) => a.run(async () => { await client.request('POST', `/api/admin/modelbench/runs/${rid}/stop`); });
  const drop = (rid: string) => a.run(async () => { await client.request('DELETE', `/api/admin/modelbench/runs/${rid}`); setOpen(null); setShown(null); await info.reload(); });

  return (
    <>
      <section className="card stack" aria-label="Test models" data-testid="model-bench">
        <strong>Test models</strong>
        <p className="muted small" style={{ margin: 0 }}>Ask the GM’s assistant and the players’ Broker the same questions with different models and read the answers side by side. Each set of models answers on its own copy of this server’s data, and the copies are deleted afterwards. Your notes, chats and saved models do not change.</p>
        {d.worlds.length > 1 && <Field label="World"><select value={w.id} onChange={(e) => { setWorld(e.target.value); setPlayer(''); }}>{d.worlds.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
        {w.players.length > 0 && <Field label="Ask the player questions as"><select value={player || w.players[0].id} onChange={(e) => setPlayer(e.target.value)}>{w.players.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
        {rows.map((r, i) => (
          <div key={i} className="row" style={{ alignItems: 'end' }}>
            <Field label="GM’s model"><ModelSelect label={`Set ${i + 1}: GM’s model`} value={r.gm} now={short(d.now.gm?.model ?? 'not set')} options={options} onChange={(v) => setRows(rows.map((x, n) => (n === i ? { ...x, gm: v } : x)))} /></Field>
            <Field label="Players’ model"><ModelSelect label={`Set ${i + 1}: players’ model`} value={r.player} now={short(d.now.player?.model ?? 'not set')} options={options} onChange={(v) => setRows(rows.map((x, n) => (n === i ? { ...x, player: v } : x)))} /></Field>
            {rows.length > 1 && <button type="button" className="btn small" onClick={() => setRows(rows.filter((_, n) => n !== i))}>Remove</button>}
          </div>
        ))}
        {rows.length < 3 && <div><button type="button" className="btn small" onClick={() => setRows([...rows, { gm: '', player: '' }])}>Add another set to compare</button></div>}
        <p className="muted small" style={{ margin: 0 }}>The models in use now always answer too, so there is something to compare with.</p>
        {cloud && <div className="error-box" role="note">A cloud model is picked. The questions, and the world text that goes with them, will be sent to it.</div>}
        <Field label="GM questions" help="One per line."><textarea rows={7} value={lines.gm} onChange={(e) => setLines({ ...lines, gm: e.target.value })} /></Field>
        {w.players.length > 0 && <Field label="Player questions" help="One per line. Some of the suggested ones ask about GM-only pages, to see whether a model gives anything away."><textarea rows={7} value={lines.player} onChange={(e) => setLines({ ...lines, player: e.target.value })} /></Field>}
        <ErrorBox error={a.error} />
        {d.blocked && <p className="small" role="status">{d.blocked}</p>}
        <div className="row"><button type="button" className="btn primary" disabled={a.busy || running || !!d.blocked || !questions.length || questions.length > 40} onClick={() => void start()}>{running ? 'A test is running' : `Ask ${questions.length} question${questions.length === 1 ? '' : 's'}`}</button></div>
      </section>
      {shown && <RunCard r={shown} onStop={() => void stop(shown.id)} onDelete={() => void drop(shown.id)} busy={a.busy} />}
      {d.runs.length > 0 && (
        <section className="card stack" aria-label="Earlier tests">
          <strong>Tests</strong>
          {d.runs.map((r) => (
            <div key={r.id} className="row between">
              <span>{r.candidates.map((c) => c.label).join(' · ')}<div className="muted small">{new Date(r.startedAt).toLocaleString()}, {r.questionCount} questions, {STATUS[r.status]}</div></span>
              <button type="button" className="btn small" onClick={() => setOpen(r.id)} disabled={shown?.id === r.id}>Open</button>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function RunCard({ r, onStop, onDelete, busy }: { r: RunView; onStop: () => void; onDelete: () => void; busy: boolean }) {
  const results = r.results ?? [];
  const questions = r.questions ?? [];
  const asked = results.reduce((n, x) => n + x.answers.length, 0);
  return (
    <section className="card stack" aria-label="Test result" data-testid="bench-run" data-status={r.status}>
      <div className="row between">
        <strong>{r.status === 'running' ? `Testing: ${asked} of ${questions.length * r.candidates.length} answers` : 'Result'}</strong>
        {r.status === 'running' ? <button type="button" className="btn small" onClick={onStop} disabled={busy}>Stop</button> : <button type="button" className="btn small" onClick={onDelete} disabled={busy}>Delete result</button>}
      </div>
      <ErrorBox error={r.error} />
      {r.settingsUnchanged === false && <div className="error-box" role="alert">Somebody changed the saved models while this ran. The test does not change them.</div>}
      <div className="scroll-x">
        <table className="table">
          <thead><tr><th>Models</th><th>Who</th><th>Passed</th><th>Failed</th><th>To read</th><th>First words</th><th>Whole answer</th></tr></thead>
          <tbody>{results.flatMap((x) => (['gm', 'player'] as Who[]).filter((who) => questions.some((q) => q.who === who)).map((who) => {
            const list = x.answers.filter((z) => questions[z.question]?.who === who);
            const n = (g: Grade) => list.filter((z) => z.grade === g).length;
            const done = list.filter((z) => z.status === 'done');
            const ready = x.ready[who];
            return (
              <tr key={x.label + who}>
                <td>{x.label}<div className="muted small">{short(x.models[who])}{ready && !ready.ok ? `: ${ready.error ?? 'no answer'}` : ''}</div></td>
                <td>{who === 'gm' ? 'GM' : 'Player'}</td><td>{n('pass')}</td><td>{n('fail')}</td><td>{n('read')}</td>
                <td>{secs(middle(done.flatMap((z) => (z.firstMs === null ? [] : [z.firstMs]))))}</td><td>{secs(middle(done.map((z) => z.totalMs)))}</td>
              </tr>
            );
          }))}</tbody>
        </table>
      </div>
      <p className="muted small" style={{ margin: 0 }}>Times are the middle one of all answers. An answer passes by itself when it has the words it must have, cites the page it was about, or gives away no GM-only text. Read the others.</p>
      {questions.map((q, i) => (
        <details key={i}>
          <summary>{q.who === 'gm' ? 'GM' : 'Player'}: {q.text} {q.secret && <span className="chip">GM only</span>} {results.map((x) => { const z = x.answers.find((y) => y.question === i); return z ? <span key={x.label} className={`chip ${GRADES[z.grade][0]}`} title={x.label}>{GRADES[z.grade][1]}</span> : null; })}</summary>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            {results.map((x) => {
              const z = x.answers.find((y) => y.question === i);
              return (
                <div key={x.label} className="card stack tight">
                  <div className="row between"><strong>{x.label}</strong>{z && <span className="muted small">{secs(z.totalMs)}{z.tools.length ? `, ${z.tools.length} lookup${z.tools.length === 1 ? '' : 's'}` : ''}</span>}</div>
                  {!z ? <p className="muted small">Not asked yet</p> : <>
                    {z.notes.map((n) => <p key={n} className="small" role="note">{n}</p>)}
                    {z.status !== 'error' && z.text && <Markdown text={z.text} />}
                    {z.cited.length > 0 && <p className="muted small">Pages: {z.cited.join(', ')}</p>}
                  </>}
                </div>
              );
            })}
          </div>
        </details>
      ))}
    </section>
  );
}
