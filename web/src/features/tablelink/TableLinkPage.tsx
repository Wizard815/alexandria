// GM → Setup → Table Link: Arkenforge and real minis on the battle board. A companion app runs on the GM's PC beside
// Arkenforge (Node 22, one file): it reads the Material Plane sensor over the home network, and takes a picture of the
// TV screen when asked so the vision model can read where Arkenforge's tokens stand. Here the GM makes the key, sets the
// TV's grid, names each mini's base, and asks for a look.
import { useState } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { CopyButton } from '../../lib/copy.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Field, Loading, PageHead, useAction } from '../../ui/index.tsx';

interface Grid { cols: number; rows: number; left: number; top: number; feet: number }
interface Status {
  key: { prefix: string; createdAt: string } | null;
  online: boolean; lastSeenAt: string | null; version: string | null; latestVersion: string;
  sensor: string | null; screen: string | null; grid: Grid;
  bases: { id: string; name: string; x: number; y: number; at: string }[];
  names: Record<string, string>;
  look: { wanted: boolean; note: string | null; at: string | null; tokens: { name: string; x: number; y: number }[] } | null;
  download: string;
}

export default function TableLinkPage() {
  const { w } = useWorld();
  const { client } = useAuth();
  const st = useLoad<Status>(() => w.call('GET', '/tablelink'), [w], ['tablelink', 'battlemap', 'settings']);
  const act = useAction();
  const [key, setKey] = useState<string | null>(null);
  const [grid, setGrid] = useState<Grid | null>(null);
  const [names, setNames] = useState<Record<string, string> | null>(null);
  if (!st.data) return <div className="stack loose"><PageHead title="Table Link" /><ErrorBox error={st.error} />{!st.error && <Loading />}</div>;
  const s = st.data;
  const origin = (/^https?:\/\//.test(client.baseUrl) ? client.baseUrl : window.location.origin).replace(/\/+$/, '');
  const g = grid ?? s.grid;
  const n = names ?? s.names;
  const makeKey = () => act.run(async () => {
    if (s.key && !window.confirm('A new key stops the companion that uses the old one (start it again with the new key). Make a new one?')) return;
    setKey((await w.call<{ key: string }>('POST', '/tablelink/key', {})).key);
    await st.reload();
  });
  const unlink = () => act.run(async () => { if (!window.confirm('Unlink Table Link? The companion stops and its board goes.')) return; await w.call('DELETE', '/tablelink/key'); setKey(null); await st.reload(); });
  const save = () => act.run(async () => {
    const clean = Object.fromEntries(Object.entries(n).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
    await w.call('PATCH', '/settings', { tablelinkGrid: { cols: Number(g.cols), rows: Number(g.rows), left: Number(g.left), top: Number(g.top), feet: Number(g.feet) }, tablelinkBases: clean });
    await w.call('POST', '/tablelink/redraw', {});
    setGrid(null); setNames(null);
    await st.reload();
  });
  const look = () => act.run(async () => { await w.call('POST', '/tablelink/look', {}); await st.reload(); });
  const cmd = `node tablelink.mjs --alexandria ${origin} --key ${key ?? '<your key>'} --sensor ws://<sensor address> --screen 2`;
  const num = (k: keyof Grid) => (e: React.ChangeEvent<HTMLInputElement>) => setGrid({ ...g, [k]: e.target.value as any });
  return (
    <div className="stack loose" data-testid="tablelink-page">
      <PageHead title="Table Link" lead="Arkenforge and real minis on the battle board. A small companion app on your PC, beside Arkenforge, tells Alexandria where every mini and token stands, so Minerva plays creature turns from real distances." />
      <ErrorBox error={act.error} />
      <div className="card stack">
        <div className="row between">
          <strong>{s.online ? 'The companion is running' : s.key ? 'The companion is not running' : 'Not set up'}</strong>
          {s.online && <span className="small muted">{s.version ? `version ${s.version}` : ''}{s.version && s.version !== s.latestVersion ? ` (${s.latestVersion} is ready: download it again)` : ''}</span>}
        </div>
        {s.online && <p className="small muted" style={{ margin: 0 }}>Material Plane: {s.sensor || 'not set'} · Screen looks: {s.screen || 'off'}</p>}
      </div>
      <div className="card stack">
        <strong>1. Start the companion on the PC that runs Arkenforge</strong>
        <ol className="small" style={{ margin: 0, paddingLeft: '1.2rem' }}>
          <li>Install Node.js 22 or newer (nodejs.org) if the PC does not have it.</li>
          <li><a href={`${origin}${s.download}`} download>Download tablelink.mjs</a> into a folder.</li>
          <li>Make a key below, then run this in that folder (leave out <code>--sensor</code> without Material Plane; <code>--screen</code> is the screen the Arkenforge player view is on, usually the TV):</li>
        </ol>
        <pre className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{cmd}</pre>
        <div className="row wrap">
          {key && <CopyButton text={cmd} label="Copy the command" />}
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void makeKey()}>{s.key ? 'Make a new key' : 'Make a key'}</button>
          {s.key && <button type="button" className="btn small danger" disabled={act.busy} onClick={() => void unlink()}>Unlink</button>}
        </div>
        {key && <p className="small">The key is shown once: <code>{key}</code> <CopyButton text={key} /></p>}
        <p className="tiny muted" style={{ margin: 0 }}>The companion talks only to this server. The Material Plane sensor stays on your home network; screen pictures are read by your Oracle (Map vision) model and not kept.</p>
      </div>
      <div className="card stack">
        <strong>2. The TV's grid</strong>
        <p className="small muted" style={{ margin: 0 }}>How many map squares the TV shows across and down (down 0: worked out from a 16:9 TV), and which map square is in its top left corner. Keep Arkenforge's player view still while you play.</p>
        <div className="row wrap">
          <Field label="Across"><input type="number" min={1} max={200} value={g.cols} onChange={num('cols')} style={{ width: 80 }} /></Field>
          <Field label="Down"><input type="number" min={0} max={200} value={g.rows} onChange={num('rows')} style={{ width: 80 }} /></Field>
          <Field label="Left square"><input type="number" value={g.left} onChange={num('left')} style={{ width: 80 }} /></Field>
          <Field label="Top square"><input type="number" value={g.top} onChange={num('top')} style={{ width: 80 }} /></Field>
          <Field label="Feet per square"><input type="number" min={1} max={100} value={g.feet} onChange={num('feet')} style={{ width: 80 }} /></Field>
        </div>
      </div>
      <div className="card stack">
        <strong>3. Whose mini is on each base (Material Plane)</strong>
        {!s.bases.length ? <Empty>No base seen yet. Start the companion with --sensor, then pick up and put down each mini once.</Empty> : s.bases.map((b) => (
          <Field key={b.id} label={`Base ${b.id}`} help={`Now at square (${b.x}, ${b.y})`}>
            <input value={n[b.id] ?? ''} placeholder="A character or creature name, as on the combat tracker" onChange={(e) => setNames({ ...n, [b.id]: e.target.value })} />
          </Field>
        ))}
        <div className="row"><button type="button" className="btn primary small" disabled={act.busy || (!grid && !names)} onClick={() => void save()}>Save grid and names</button></div>
      </div>
      <div className="card stack">
        <strong>4. Screen look (tokens moved in Arkenforge)</strong>
        <p className="small muted" style={{ margin: 0 }}>Arkenforge does not report its tokens to other apps, so the companion takes a picture of the TV and your vision model reads where each token stands. Ask before a creature's turn, or Minerva asks with the look_at_table tool. Minis on Material Plane bases need no look.</p>
        <div className="row wrap"><button type="button" className="btn small" disabled={act.busy || !s.key} onClick={() => void look()}>Look at the table now</button>{s.look?.note && <span className="small muted">{s.look.note}{s.look.at ? ` · ${new Date(s.look.at).toLocaleTimeString()}` : ''}</span>}</div>
        {!!s.look?.tokens.length && <p className="small" style={{ margin: 0 }}>Seen: {s.look.tokens.map((t) => t.name).join(', ')}</p>}
      </div>
    </div>
  );
}
