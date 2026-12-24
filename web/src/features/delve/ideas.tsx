// Player ideas for the Lantern Deep game (code-mods/delve-game): a foe, an item or a 16 x 16 picture of their own. The
// Game Master takes or leaves each one; taken foes join the Foes list, items go to the party stash (or a player's pack),
// pictures become looks.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, Loading, useAction } from '../../ui/index.tsx';

const MOD = '/codemods/delve-game';

interface Idea {
  id: string; by: string; byId: string; kind: 'foe' | 'item' | 'look'; name: string; note: string; sprite: string | null;
  hp?: number; ac?: number; hit?: number; damage?: string; words?: string; status: 'pending' | 'approved' | 'rejected'; answer: string;
}
const KIND: Record<Idea['kind'], string> = { foe: 'A foe', item: 'An item', look: 'A look for my hero' };

const Pic = ({ png }: { png: string }) => <img alt="" src={`data:image/png;base64,${png}`} width={32} height={32} style={{ imageRendering: 'pixelated', flex: 'none' }} />;

/** A 16 x 16 PNG from a file, as base64; refuses anything else. */
async function readSprite(file: File): Promise<string> {
  if (file.type !== 'image/png') throw new Error('The picture must be a PNG');
  if (file.size > 4096) throw new Error('The picture is too big: a 16 x 16 PNG is a few hundred bytes');
  const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('Could not read the file')); r.readAsDataURL(file); });
  const img = new Image();
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('That is not a picture')); img.src = url; });
  if (img.naturalWidth !== 16 || img.naturalHeight !== 16) throw new Error(`The picture must be 16 x 16 pixels (this one is ${img.naturalWidth} x ${img.naturalHeight})`);
  return url.replace(/^data:image\/png;base64,/, '');
}

export function PlayerIdeas() {
  const { w } = useWorld();
  const ideas = useLoad<{ ideas: Idea[] }>(() => w.call('GET', `${MOD}/ideas`), [w], ['delve']);
  const act = useAction();
  const blank = { kind: 'foe' as Idea['kind'], name: '', note: '', hp: 10, ac: 12, hit: 3, damage: '1d6+1', words: '' };
  const [v, setV] = useState(blank);
  const [sprite, setSprite] = useState<string | null>(null);
  const [picErr, setPicErr] = useState<string | null>(null);
  const submit = () => act.run(async () => {
    await w.call('POST', `${MOD}/ideas`, { ...v, ...(sprite ? { sprite } : {}) });
    setV(blank);
    setSprite(null);
    ideas.reload();
  });
  return (
    <div className="stack">
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h3>Suggest something for the dungeon</h3>
        <p className="small muted">A monster, an item, or your own 16 x 16 picture for your hero. The Game Master sees it and decides.</p>
        <div className="row wrap">
          {(Object.keys(KIND) as Idea['kind'][]).map((k) => <label key={k} className="row small"><input type="radio" name="idea-kind" checked={v.kind === k} onChange={() => setV({ ...v, kind: k })} /> {KIND[k]}</label>)}
        </div>
        <Field label="Name"><input className="input" required maxLength={80} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label={v.kind === 'item' ? 'What it does' : 'Anything the GM should know'}><textarea className="input" rows={2} maxLength={500} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
        {v.kind === 'foe' && (
          <div className="row wrap">
            <Field label="Hit points"><input className="input" type="number" min={1} max={999} value={v.hp} onChange={(e) => setV({ ...v, hp: Number(e.target.value) })} /></Field>
            <Field label="AC"><input className="input" type="number" min={1} max={40} value={v.ac} onChange={(e) => setV({ ...v, ac: Number(e.target.value) })} /></Field>
            <Field label="To hit"><input className="input" type="number" min={-5} max={30} value={v.hit} onChange={(e) => setV({ ...v, hit: Number(e.target.value) })} /></Field>
            <Field label="Damage"><input className="input" maxLength={30} value={v.damage} onChange={(e) => setV({ ...v, damage: e.target.value })} /></Field>
          </div>
        )}
        {v.kind !== 'item' && (
          <Field label={v.kind === 'look' ? 'Your picture (16 x 16 PNG)' : 'A picture (16 x 16 PNG, optional)'}>
            <div className="row">
              <input type="file" accept="image/png" onChange={(e) => { const f = e.target.files?.[0]; setPicErr(null); if (f) readSprite(f).then(setSprite, (x) => { setSprite(null); setPicErr(x.message); }); }} />
              {sprite && <Pic png={sprite} />}
            </div>
          </Field>
        )}
        <ErrorBox error={picErr ?? act.error} />
        <div className="row"><button type="submit" className="btn primary" disabled={act.busy || (v.kind === 'look' && !sprite)}>Send to the GM</button></div>
      </form>
      <div className="card stack">
        <h3>Your ideas</h3>
        {!ideas.data ? <Loading /> : !ideas.data.ideas.length ? <span className="muted small">None yet.</span> : ideas.data.ideas.map((x) => (
          <div key={x.id} className="row wrap" style={{ alignItems: 'center' }}>
            {x.sprite && <Pic png={x.sprite} />}
            <b>{x.name}</b><span className="small muted grow">{KIND[x.kind]}</span>
            <span className="small">{x.status === 'pending' ? 'Waiting' : x.status === 'approved' ? 'Taken' : 'Not this time'}{x.answer ? `: ${x.answer}` : ''}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function GmIdeas({ players }: { players: { id: string; name: string }[] }) {
  const { w } = useWorld();
  const ideas = useLoad<{ ideas: Idea[] }>(() => w.call('GET', `${MOD}/ideas`), [w], ['delve']);
  const act = useAction();
  const [owner, setOwner] = useState<Record<string, string>>({});
  const decide = (x: Idea, verdict: 'approve' | 'reject') => act.run(async () => {
    await w.call('POST', `${MOD}/ideas/${x.id}/${verdict}`, { owner: owner[x.id] ?? 'party' });
    ideas.reload();
  });
  const waiting = ideas.data?.ideas.filter((x) => x.status === 'pending') ?? [];
  return (
    <div className="card stack">
      <h3>Ideas from players</h3>
      {!ideas.data ? <Loading /> : !waiting.length ? <span className="muted small">Nothing waiting.</span> : waiting.map((x) => (
        <div key={x.id} className="row wrap" style={{ alignItems: 'center' }}>
          {x.sprite && <Pic png={x.sprite} />}
          <b>{x.name}</b>
          <span className="small muted grow">
            {KIND[x.kind].replace(' for my hero', '')} from {x.by}{x.kind === 'foe' ? ` · ${x.hp} HP · AC ${x.ac} · +${x.hit} (${x.damage})` : ''}{x.note ? ` · ${x.note}` : ''}
          </span>
          {x.kind === 'item' && (
            <select className="input" aria-label="Give it to" value={owner[x.id] ?? 'party'} onChange={(e) => setOwner({ ...owner, [x.id]: e.target.value })}>
              <option value="party">Party stash</option>
              {players.map((p) => <option key={p.id} value={p.id}>{p.name}'s pack</option>)}
            </select>
          )}
          <button type="button" className="btn small" disabled={act.busy} onClick={() => void decide(x, 'approve')}>Take it</button>
          <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void decide(x, 'reject')}>Not this time</button>
        </div>
      ))}
      <ErrorBox error={act.error} />
    </div>
  );
}
