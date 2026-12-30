// The Game Master's set-up for the Lantern Deep game view (code-mods/delve-game): who is diving and how they look,
// companions (NPCs who fight with the party), the dungeon plan (which room opens off which, room kinds) and the Foes
// list quick fights use. Everything here is the mod's own routes (/codemods/delve-game/...); the Delve addon's rooms
// and runs are not changed.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, Loading, Modal, useAction } from '../../ui/index.tsx';
import { FromPage } from './fromPage.tsx';
import { GmIdeas } from './ideas.tsx';

const MOD = '/codemods/delve-game';

interface Attack { name: string; hit: number; damage: string; from: string }
interface Hero {
  id: string; kind: 'pc' | 'npc'; name: string; look: number; diving: boolean; mine: boolean;
  level?: number; hp?: number; maxHp?: number; ac?: number; attack?: Attack; heal?: { name: string; dice: string; uses: number } | null;
  potions?: { itemId: string; name: string; qty: number; dice: string }[]; personId?: string | null; sheet?: boolean;
}
interface Party { heroes: Hero[]; stash: { id: string; name: string; qty: number }[]; stashPotions: { qty: number }[] }
interface Npc { id?: string; name: string; look: number; hp: number; maxHp: number; ac: number; hit: number; damage: string; personId?: string | null; diving?: boolean }
interface Foe { id: string; name: string; look: number; hp: number; ac: number; hit: number; damage: string; words: string; own: boolean }
interface PlanRoom { from: string; kind: string; lock?: number; open?: boolean; door?: string; links?: string[]; content?: string; foes?: string }
interface State { rooms: Record<string, PlanRoom> }

/** How the way into a room works (templates.mjs DOORS). */
export const DOOR_LABEL: Record<string, string> = { open: 'Open way', door: 'Door', stuck: 'Stuck door', locked: 'Locked door', secret: 'Secret door' };
/** What a room holds (templates.mjs CONTENTS). */
export const CONTENT_LABEL: Record<string, string> = { empty: 'Empty', foes: 'Foes', boss: 'Big fight', trap: 'Trap', treasure: 'Treasure', puzzle: 'Puzzle or talk', hazard: 'Hazard' };
interface RoomLite { id: string; name: string }

const KIND_LABEL: Record<string, string> = {
  room: 'Room', hall: 'Hall', stairs: 'Stairs down', shrine: 'Shrine', treasure: 'Treasure', lair: 'Lair', exit: 'Way out', water: 'Water', secret: 'Secret',
};

/** One look from looks.png or foes.png (16 px, 10 to a row), drawn big and crisp. */
export function Sprite({ base, sheet, i, size = 32, custom }: { base: string; sheet: 'looks' | 'foes'; i: number; size?: number; custom?: Record<number, string> }) {
  // 100 and up: a picture a player gave (base64 PNG)
  if (i >= 100 && custom?.[i]) return <img alt="" src={`data:image/png;base64,${custom[i]}`} width={size} height={size} style={{ imageRendering: 'pixelated', flex: 'none' }} />;
  if (i >= 100) i = i % (sheet === 'looks' ? 30 : 20);
  const k = size / 16;
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block', width: size, height: size, flex: 'none', imageRendering: 'pixelated',
        backgroundImage: `url(${base}${sheet}.png)`, backgroundSize: `${160 * k}px ${(sheet === 'looks' ? 48 : 32) * k}px`,
        backgroundPosition: `${-(i % 10) * size}px ${-Math.floor(i / 10) * size}px`,
      }}
    />
  );
}

/** Keep this delve, as it is now, as one of the world's templates to start new ones from. */
function KeepTemplate({ runId }: { runId: string }) {
  const { w } = useWorld();
  const act = useAction();
  const [name, setName] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const keep = () => act.run(async () => {
    if (!name?.trim()) return;
    await w.call('POST', `${MOD}/templates`, { runId, name: name.trim() });
    setDone(name.trim());
    setName(null);
  });
  return (
    <span className="row small wrap">
      {done && <span className="muted">Kept as "{done}".</span>}
      {name === null
        ? <button type="button" className="btn small" title="Rooms, doors, what is in them, traps and the encounter table, to start other delves from" onClick={() => setName('')}>Keep as a template</button>
        : (
          <form className="row small" onSubmit={(e) => { e.preventDefault(); void keep(); }}>
            <input className="input" aria-label="Template name" placeholder="Name the template" maxLength={80} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn small primary" disabled={act.busy || !name.trim()}>Keep</button>
            <button type="button" className="btn small ghost" onClick={() => setName(null)}>Cancel</button>
          </form>
        )}
      <ErrorBox error={act.error} />
    </span>
  );
}

function LookPicker({ base, sheet, count, value, onPick, label, custom = {} }: { base: string; sheet: 'looks' | 'foes'; count: number; value: number; onPick: (i: number) => void; label: string; custom?: Record<number, string> }) {
  const own = Object.keys(custom).map(Number);
  return (
    <div role="radiogroup" aria-label={label} style={{ display: 'grid', gridTemplateColumns: 'repeat(10, 36px)', gap: 4 }}>
      {[...Array.from({ length: count }, (_, i) => i), ...own].map((i) => (
        <button key={i} type="button" role="radio" aria-checked={i === value} aria-label={`Look ${i + 1}`} className={`btn small ghost${i === value ? ' on' : ''}`} style={{ padding: 1 }} onClick={() => onPick(i)}>
          <Sprite base={base} sheet={sheet} i={i} custom={custom} />
        </button>
      ))}
    </div>
  );
}

export function GameSetup({ runId, rooms, base, looks, foeLooks, kinds }: { runId: string; rooms: RoomLite[]; base: string; looks: number; foeLooks: number; kinds: string[] }) {
  const { w } = useWorld();
  const party = useLoad<Party>(() => w.call('GET', `${MOD}/party/${runId}`), [w, runId], ['delve']);
  const state = useLoad<State>(() => w.call('GET', `${MOD}/state/${runId}`), [w, runId], ['delve']);
  const foes = useLoad<{ foes: Foe[] }>(() => w.call('GET', `${MOD}/foes`), [w], ['delve']);
  const sprites = useLoad<{ sprites: { look: number; kind: 'hero' | 'foe'; png: string }[] }>(() => w.call('GET', `${MOD}/sprites`), [w], ['delve']);
  const source = useLoad<{ pageId: string | null; title?: string }>(() => w.call('GET', `${MOD}/source/${runId}`), [w, runId]);
  const [refreshing, setRefreshing] = useState(false);
  const act = useAction();
  const [lookFor, setLookFor] = useState<Hero | null>(null);
  const [npc, setNpc] = useState<{ at: number; v: Npc } | null>(null);
  const [foe, setFoe] = useState<Foe | null>(null);
  if (party.error) return <ErrorBox error={party.error} />;
  if (!party.data || !state.data) return <Loading />;
  const heroes = party.data.heroes;
  const npcs: Npc[] = heroes.filter((h) => h.kind === 'npc').map((h) => ({ id: h.id, name: h.name, look: h.look, hp: h.hp ?? 1, maxHp: h.maxHp ?? 1, ac: h.ac ?? 12, hit: h.attack?.hit ?? 3, damage: h.attack?.damage ?? '1d6', personId: h.personId ?? null, diving: h.diving }));
  const out = heroes.filter((h) => h.kind === 'pc' && !h.diving).map((h) => h.id);
  const saveParty = (body: object) => act.run(async () => { await w.call('PUT', `${MOD}/party/${runId}`, body); party.reload(); });
  const plan = state.data.rooms;
  const setRoom = (id: string, v: Partial<PlanRoom>) => act.run(async () => { await w.call('PUT', `${MOD}/map/${runId}`, { rooms: { [id]: { from: plan[id]?.from ?? '', kind: plan[id]?.kind ?? 'room', ...v } } }); state.reload(); });
  const potions = party.data.stashPotions.reduce((n, p) => n + p.qty, 0);
  const pics = (kind: 'hero' | 'foe') => Object.fromEntries((sprites.data?.sprites ?? []).filter((x) => x.kind === kind).map((x) => [x.look, x.png]));
  const heroPics = pics('hero');
  const foePics = pics('foe');

  return (
    <div className="stack">
      {source.data?.pageId && (
        <div className="row between wrap card">
          <span className="small muted">Made from the page <b>{source.data.title}</b>. When the page or its sessions change, refresh: new rooms, traps and foes are added, room notes updated, nothing removed.</span>
          <button type="button" className="btn small" onClick={() => setRefreshing(true)}>Refresh from the page</button>
        </div>
      )}
      <GmIdeas players={heroes.filter((h) => h.kind === 'pc').map((h) => ({ id: h.id, name: h.name }))} />
      <div className="card stack">
        <h3>Who is diving</h3>
        <p className="small muted">Quick fights use each sheet's hit points, AC, attacks, damage cantrips and healing spells, and the healing potions in their pack. Players pick their own look in the game.</p>
        {heroes.filter((h) => h.kind === 'pc').map((h) => (
          <div key={h.id} className="row wrap" style={{ alignItems: 'center' }}>
            <button type="button" className="btn small ghost" style={{ padding: 1 }} aria-label={`Change ${h.name}'s look`} onClick={() => setLookFor(h)}><Sprite base={base} sheet="looks" i={h.look} custom={heroPics} /></button>
            <b style={{ minWidth: 120 }}>{h.name}</b>
            <span className="small muted grow">
              {h.hp ?? '?'}/{h.maxHp ?? '?'} HP · AC {h.ac} · {h.attack?.name} +{h.attack?.hit} ({h.attack?.damage}){h.attack?.from === 'pack' ? ', from the pack' : ''}
              {h.heal ? ` · ${h.heal.name} ×${h.heal.uses}` : ''}{h.potions?.length ? ` · ${h.potions.reduce((n, p) => n + p.qty, 0)} healing potion(s)` : ''}{h.sheet === false ? ' · guessed: no Character module on their sheet yet' : ''}
            </span>
            <label className="row small"><input type="checkbox" checked={h.diving} disabled={act.busy} onChange={(e) => void saveParty({ out: e.target.checked ? out.filter((x) => x !== h.id) : [...out, h.id] })} /> Diving</label>
          </div>
        ))}
        {!heroes.some((h) => h.kind === 'pc') && <span className="muted small">No players in this world yet.</span>}
        <span className="small muted">Party stash: {party.data.stash.length ? party.data.stash.map((x) => `${x.name}${x.qty > 1 ? ` ×${x.qty}` : ''}`).join(', ') : 'empty'}{potions ? ` (anyone diving can drink the ${potions} healing potion${potions > 1 ? 's' : ''})` : ''}. Loot found in the game goes here.</span>
      </div>

      <div className="card stack">
        <div className="row between wrap"><h3>Companions</h3><button type="button" className="btn small" disabled={npcs.length >= 8} onClick={() => setNpc({ at: -1, v: { name: '', look: 14, hp: 11, maxHp: 11, ac: 12, hit: 3, damage: '1d6+1' } })}>Add a companion</button></div>
        <p className="small muted">Hirelings, guides, pets: they walk with the party and fight in quick fights. Their hit points are kept here.</p>
        {npcs.map((n, i) => (
          <div key={n.id} className="row wrap" style={{ alignItems: 'center' }}>
            <Sprite base={base} sheet="looks" i={n.look} custom={heroPics} />
            <b style={{ minWidth: 120 }}>{n.name}</b>
            <span className="small muted grow">{n.hp}/{n.maxHp} HP · AC {n.ac} · +{n.hit} ({n.damage})</span>
            <label className="row small"><input type="checkbox" checked={n.diving !== false} disabled={act.busy} onChange={(e) => void saveParty({ npcs: npcs.map((x, k) => (k === i ? { ...x, diving: e.target.checked } : x)) })} /> Diving</label>
            <button type="button" className="btn small ghost" onClick={() => setNpc({ at: i, v: n })}>Edit</button>
            <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void saveParty({ npcs: npcs.filter((_, k) => k !== i) })}>Remove</button>
          </div>
        ))}
        {!npcs.length && <span className="muted small">None yet.</span>}
      </div>

      <div className="card stack">
        <div className="row between wrap"><h3>The dungeon</h3><KeepTemplate runId={runId} /></div>
        <p className="small muted">Which room opens off which, the door into it, what kind of room it is and what is in it. The game lays the map out from this; rooms left on "next to the last rooms" are placed on their own. Players only ever see the doors leading out of rooms they have been in, and never a secret door until it is found. The DC is for a locked or stuck door (pick or break it) and a secret one (search). Foes here start a fight when the party walks in.</p>
        {rooms.map((rm) => (
          <div key={rm.id} className="row wrap" style={{ alignItems: 'center' }}>
            <b style={{ minWidth: 160 }}>{rm.name}</b>
            <label className="row small">Opens off
              <select className="input" value={plan[rm.id]?.from ?? ''} disabled={act.busy} onChange={(e) => void setRoom(rm.id, { from: e.target.value })}>
                <option value="">next to the last rooms</option>
                {rooms.filter((x) => x.id !== rm.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            </label>
            <label className="row small">Kind
              <select className="input" value={plan[rm.id]?.kind ?? 'room'} disabled={act.busy} onChange={(e) => void setRoom(rm.id, { kind: e.target.value })}>
                {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k] ?? k}</option>)}
              </select>
            </label>
            <label className="row small" title="A locked door into this room: the party picks it (Sleight of Hand), breaks it (Athletics) or opens it with a spell">Locked, DC
              <input className="input" type="number" min={0} max={30} style={{ width: 64 }} value={plan[rm.id]?.lock ?? 0} disabled={act.busy}
                onChange={(e) => void setRoom(rm.id, { lock: Math.max(0, Math.min(30, Number(e.target.value) || 0)), open: false })} />
            </label>
            <label className="row small">Door
              <select className="input" value={plan[rm.id]?.door ?? (plan[rm.id]?.lock ? 'locked' : 'open')} disabled={act.busy}
                onChange={(e) => void setRoom(rm.id, { door: e.target.value, ...(['locked', 'stuck', 'secret'].includes(e.target.value) && !plan[rm.id]?.lock ? { lock: 12 } : {}), ...(['open', 'door'].includes(e.target.value) ? { lock: 0 } : {}), open: false })}>
                {Object.entries(DOOR_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {!!plan[rm.id]?.lock && <span className="small muted">{plan[rm.id]?.open ? (plan[rm.id]?.door === 'secret' ? 'found' : 'open now') : (plan[rm.id]?.door === 'secret' ? 'hidden' : 'shut')}</span>}
            <label className="row small">Holds
              <select className="input" value={plan[rm.id]?.content ?? 'empty'} disabled={act.busy} onChange={(e) => void setRoom(rm.id, { content: e.target.value })}>
                {Object.entries(CONTENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <input className="input" aria-label={`Foes in ${rm.name}`} placeholder="Foes here, like 3 goblins" style={{ flex: '1 1 160px' }} maxLength={200} defaultValue={plan[rm.id]?.foes ?? ''} disabled={act.busy}
              onBlur={(e) => { if (e.target.value !== (plan[rm.id]?.foes ?? '')) void setRoom(rm.id, { foes: e.target.value.trim() }); }} />
          </div>
        ))}
        {!rooms.length && <span className="muted small">Add rooms in the Lists view first.</span>}
      </div>

      <div className="card stack">
        <div className="row between wrap"><h3>Foes</h3><button type="button" className="btn small" onClick={() => setFoe({ id: '', name: '', look: 0, hp: 10, ac: 12, hit: 3, damage: '1d6+1', words: '', own: true })}>Add a foe</button></div>
        <p className="small muted">When something comes, the encounter text picks the foe by its name or words ("2d4 giant rats" is Giant rat). Your own come first; one with the same name as a default replaces it. Default numbers follow the 5e free rules (SRD 5.1), worth a check.</p>
        {foes.error && <ErrorBox error={foes.error} />}
        {(foes.data?.foes ?? []).map((f) => (
          <div key={f.id} className="row wrap" style={{ alignItems: 'center' }}>
            <Sprite base={base} sheet="foes" i={f.look} custom={foePics} />
            <b style={{ minWidth: 120 }}>{f.name}</b>
            <span className="small muted grow">{f.hp} HP · AC {f.ac} · +{f.hit} ({f.damage}){f.words ? ` · ${f.words}` : ''}{f.own ? '' : ' · default'}</span>
            <button type="button" className="btn small ghost" onClick={() => setFoe(f.own ? f : { ...f, id: '', own: true })}>{f.own ? 'Edit' : 'Change'}</button>
            {f.own && <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void act.run(async () => { await w.call('DELETE', `${MOD}/foes/${f.id}`); foes.reload(); })}>Delete</button>}
          </div>
        ))}
      </div>
      <ErrorBox error={act.error} />

      {lookFor && (
        <Modal title={`${lookFor.name}'s look`} onClose={() => setLookFor(null)}>
          <LookPicker base={base} sheet="looks" count={looks} value={lookFor.look} label="Looks" custom={heroPics} onPick={(i) => void act.run(async () => { await w.call('PUT', `${MOD}/looks/${lookFor.id}`, { look: i }); setLookFor(null); party.reload(); })} />
        </Modal>
      )}
      {refreshing && source.data?.pageId && <FromPage base={base} refresh={{ runId, pageId: source.data.pageId, title: source.data.title ?? '' }} onClose={() => setRefreshing(false)} onSaved={() => { setRefreshing(false); state.reload(); foes.reload(); }} />}
      {npc && <NpcForm base={base} looks={looks} start={npc.v} onClose={() => setNpc(null)} onSave={(v) => act.run(async () => { await w.call('PUT', `${MOD}/party/${runId}`, { npcs: npc.at < 0 ? [...npcs, v] : npcs.map((x, k) => (k === npc.at ? { ...x, ...v } : x)) }); setNpc(null); party.reload(); })} />}
      {foe && <FoeForm base={base} looks={foeLooks} start={foe} onClose={() => setFoe(null)} onSave={(v) => act.run(async () => { await w.call(foe.id ? 'PUT' : 'POST', foe.id ? `${MOD}/foes/${foe.id}` : `${MOD}/foes`, v); setFoe(null); foes.reload(); })} />}
    </div>
  );
}

const num = (s: string) => (s === '' ? 0 : Number(s));

function NpcForm({ base, looks, start, onClose, onSave }: { base: string; looks: number; start: Npc; onClose: () => void; onSave: (v: Npc) => void }) {
  const { w } = useWorld();
  const [v, setV] = useState<Npc>(start);
  const people = useLoad<{ id: string; name: string; role: string; kind: string }[]>(() => w.call('GET', '/people'), [w]);
  const set = (k: keyof Npc, x: unknown) => setV((o) => ({ ...o, [k]: x }));
  return (
    <Modal title={start.id ? `Edit ${start.name}` : 'Add a companion'} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); onSave({ ...v, hp: Math.min(v.hp, v.maxHp) }); }}>
        {!start.id && !!people.data?.length && (
          <Field label="From People (optional)">
            <select className="input" value={v.personId ?? ''} onChange={(e) => { const p = people.data!.find((x) => x.id === e.target.value); setV((o) => ({ ...o, personId: p?.id ?? null, name: p?.name ?? o.name })); }}>
              <option value="">Someone new</option>
              {people.data.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${p.role})` : ''}</option>)}
            </select>
          </Field>
        )}
        <Field label="Name"><input className="input" required maxLength={60} value={v.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <div className="row wrap">
          <Field label="Hit points"><input className="input" type="number" min={0} max={999} value={v.hp} onChange={(e) => set('hp', num(e.target.value))} /></Field>
          <Field label="Max"><input className="input" type="number" min={1} max={999} value={v.maxHp} onChange={(e) => set('maxHp', num(e.target.value))} /></Field>
          <Field label="AC"><input className="input" type="number" min={1} max={40} value={v.ac} onChange={(e) => set('ac', num(e.target.value))} /></Field>
          <Field label="To hit"><input className="input" type="number" min={-5} max={30} value={v.hit} onChange={(e) => set('hit', num(e.target.value))} /></Field>
          <Field label="Damage"><input className="input" required maxLength={30} value={v.damage} placeholder="1d6+1" onChange={(e) => set('damage', e.target.value)} /></Field>
        </div>
        <Field label="Look"><LookPicker base={base} sheet="looks" count={looks} value={v.look} label="Looks" onPick={(i) => set('look', i)} /></Field>
        <div className="row"><button type="submit" className="btn primary">Save</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function FoeForm({ base, looks, start, onClose, onSave }: { base: string; looks: number; start: Foe; onClose: () => void; onSave: (v: Omit<Foe, 'id' | 'own'>) => void }) {
  const [v, setV] = useState(start);
  const set = (k: keyof Foe, x: unknown) => setV((o) => ({ ...o, [k]: x }));
  return (
    <Modal title={start.id ? `Edit ${start.name}` : start.name ? `Your own ${start.name}` : 'Add a foe'} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); const { id: _i, own: _o, ...rest } = v; onSave(rest); }}>
        <Field label="Name"><input className="input" required maxLength={60} value={v.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Other words in encounter texts that mean this foe" help="Separated by spaces, like: skeleton bones undead">
          <input className="input" maxLength={200} value={v.words} onChange={(e) => set('words', e.target.value)} />
        </Field>
        <div className="row wrap">
          <Field label="Hit points"><input className="input" type="number" min={1} max={999} value={v.hp} onChange={(e) => set('hp', num(e.target.value))} /></Field>
          <Field label="AC"><input className="input" type="number" min={1} max={40} value={v.ac} onChange={(e) => set('ac', num(e.target.value))} /></Field>
          <Field label="To hit"><input className="input" type="number" min={-5} max={30} value={v.hit} onChange={(e) => set('hit', num(e.target.value))} /></Field>
          <Field label="Damage"><input className="input" required maxLength={30} value={v.damage} placeholder="1d6+1" onChange={(e) => set('damage', e.target.value)} /></Field>
        </div>
        <Field label="Look"><LookPicker base={base} sheet="foes" count={looks} value={v.look} label="Foe looks" onPick={(i) => set('look', i)} /></Field>
        <div className="row"><button type="submit" className="btn primary">Save</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}
