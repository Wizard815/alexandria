// The Game Master's side of players gaining spells: bestow a free spell (learn instantly or start learning), the
// per-player "Can edit freely" switch and bonus picks (on each character card), and the players' imports,
// edits and picks waiting for approval (the Requests tab). Server: librarian/src/features/spells/changes.ts.
import { useState } from 'react';
import { Empty, ErrorBox, Field, Modal, Switch, useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { levelText } from './shared.tsx';
import { SOURCE_NAMES, type ChangeView, type Gain } from './GainTab.tsx';

/** On a character card: free spells to give, what they have open, free edit, bonus picks, studies at once. */
export function PlayerGain({ accountId, name }: { accountId: string; name: string }) {
  const { w, info } = useWorld();
  const s: any = info.settings;
  const gain = useLoad<Gain>(() => w.call('GET', `/spells/gain?accountId=${encodeURIComponent(accountId)}&options=0`), [w, accountId], ['spells-change', 'spells-study', 'settings']);
  const act = useAction();
  const [give, setGive] = useState(false);
  const g = gain.data;
  if (!g) return null;
  const rights = (patch: Record<string, unknown>) => act.run(async () => { await w.call('PUT', `/spells/characters/${accountId}/rights`, patch); await gain.reload(); });
  const revoke = (gid: string) => act.run(async () => { await w.call('DELETE', `/spells/characters/${accountId}/grants/${gid}`); await gain.reload(); });
  const editsOn = (s.spellPlayerEdits ?? 'approve') !== 'free';
  return (
    <div className="stack" style={{ gap: 6 }} aria-label={`New spells for ${name}`}>
      <ErrorBox error={act.error} />
      <div className="row between">
        <span className="tiny">
          {g.grants.length ? `${g.grants.length} free spell${g.grants.length === 1 ? '' : 's'} waiting (${g.grants.map((x) => (x.type === 'unlock' ? 'cast' : 'learn')).join(', ')})` : 'No free spells waiting'}
          {g.studies.limit !== null ? ` · studying ${g.studies.open} of ${g.studies.limit}` : ''}
        </span>
        <button type="button" className="btn small" onClick={() => setGive(true)} aria-label={`Give ${name} a free spell`}>Give a free spell</button>
      </div>
      {g.grants.map((x) => (
        <div key={x.id} className="row between tiny">
          <span>{x.type === 'unlock' ? 'Learn instantly' : 'Start learning'} · up to {levelText(x.cap)}{x.from === 'tree' ? ' · from the tree' : ''}{x.note ? ` · “${x.note}”` : ''}</span>
          <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void revoke(x.id)} aria-label={`Take back a free spell from ${name}`}>✕</button>
        </div>
      ))}
      {editsOn && (
        <div className="row between">
          <span className="stack tight"><span className="tiny">Can edit their spells freely</span><span className="tiny muted">Their imports and edits skip your approval.</span></span>
          <Switch checked={g.rights.freeEdit} label={`${name} can edit their spells freely`} onChange={(v) => void rights({ freeEdit: v })} />
        </div>
      )}
      {g.picks.on && (
        <div className="row" style={{ gap: 6 }}>
          <span className="tiny">Bonus picks</span>
          <input type="number" min={-50} max={50} aria-label={`Bonus spell picks for ${name}`} defaultValue={g.rights.bonusPicks} onBlur={(e) => Number(e.target.value) !== g.rights.bonusPicks && void rights({ bonusPicks: Number(e.target.value) })} style={{ width: 64 }} />
          <span className="tiny">cantrips</span>
          <input type="number" min={-50} max={50} aria-label={`Bonus cantrip picks for ${name}`} defaultValue={g.rights.bonusCantrips} onBlur={(e) => Number(e.target.value) !== g.rights.bonusCantrips && void rights({ bonusCantrips: Number(e.target.value) })} style={{ width: 64 }} />
        </div>
      )}
      {give && <GiveModal accountId={accountId} name={name} studyOn={!!s.spellRulesOn} onClose={() => setGive(false)} onDone={() => void gain.reload()} />}
    </div>
  );
}

function GiveModal({ accountId, name, studyOn, onClose, onDone }: { accountId: string; name: string; studyOn: boolean; onClose: () => void; onDone: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [f, setF] = useState({ type: 'unlock', cap: '', from: 'any', note: '', count: 1 });
  const save = () => act.run(async () => {
    await w.call('POST', `/spells/characters/${accountId}/grants`, { type: f.type, cap: f.cap === '' ? null : Number(f.cap), from: f.from, note: f.note, count: f.count });
    onDone();
    onClose();
  });
  return (
    <Modal title={`A free spell for ${name}`} onClose={onClose}>
      <div className="stack">
        <ErrorBox error={act.error} />
        <p className="tiny muted">{name} chooses the spell. You decide what kind of gift it is.</p>
        <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label="Kind of free spell">
          <button type="button" role="radio" aria-checked={f.type === 'unlock'} className={`btn small${f.type === 'unlock' ? ' primary' : ' ghost'}`} onClick={() => setF({ ...f, type: 'unlock' })}>Learn instantly</button>
          <button type="button" role="radio" aria-checked={f.type === 'study'} disabled={!studyOn} className={`btn small${f.type === 'study' ? ' primary' : ' ghost'}`} onClick={() => setF({ ...f, type: 'study' })}>Start learning</button>
        </div>
        <p className="tiny">{f.type === 'unlock' ? 'They learn the spell they choose right away: no study days, no final check.' : 'They get the recipe and start studying it right away: no requirements to meet and no materials to buy. They can cast it once they master it: the study days and the final check.'}{!studyOn ? ' (Start learning needs studying on: World settings → Spells.)' : ''}</p>
        <div className="row" style={{ gap: 10 }}>
          <Field label="Up to"><select value={f.cap} onChange={(e) => setF({ ...f, cap: e.target.value })}><option value="">What they can cast</option>{Array.from({ length: 10 }, (_, i) => <option key={i} value={i}>{levelText(i)}</option>)}</select></Field>
          <Field label="From"><select value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })}><option value="any">Any spell</option><option value="tree">What is open on their tree</option></select></Field>
          <Field label="How many"><input type="number" min={1} max={20} value={f.count} onChange={(e) => setF({ ...f, count: Number(e.target.value) || 1 })} style={{ width: 70 }} /></Field>
        </div>
        <Field label="Why (they see this)"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="For saving the archmage's tower" /></Field>
        <div className="row end"><button type="button" className="btn primary" disabled={act.busy} onClick={() => void save()}>Give</button></div>
      </div>
    </Modal>
  );
}

/** The players' imports, edits and picks: approve all or some of the spells, or deny with a reason. */
export function ChangeRequests() {
  const { w, nameOf } = useWorld();
  const list = useLoad<{ changes: ChangeView[] }>(() => w.call('GET', '/spells/changes'), [w], ['spells-change']);
  const act = useAction();
  const [skip, setSkip] = useState<Record<string, Set<string>>>({});
  const rows = (list.data?.changes ?? []).filter((x) => x.status === 'pending' || x.kind !== 'pick');
  const decide = (x: ChangeView, what: 'approve' | 'reject') => act.run(async () => {
    const body: any = {};
    if (what === 'approve' && skip[x.id]?.size) body.spellIds = x.spells.filter((s) => !skip[x.id].has(s.id)).map((s) => s.id);
    if (what === 'reject') body.reason = prompt('Why not? (the player sees this)') ?? '';
    await w.call('POST', `/spells/changes/${x.id}/${what}`, body);
    await list.reload();
  });
  if (!rows.length) return <Empty>No spell imports or edits from players yet.</Empty>;
  return (
    <div className="stack">
      <ErrorBox error={list.error ?? act.error} />
      {rows.slice(0, 50).map((x) => {
        const sk = skip[x.id] ?? new Set<string>();
        return (
          <div key={x.id} className="card stack tight" aria-label={`Spell request from ${nameOf(x.accountId)}`}>
            <div className="row between">
              <strong>{nameOf(x.accountId)}: {x.kind === 'import' ? 'import' : x.kind === 'pick' ? 'spell pick' : 'edit'} ({SOURCE_NAMES[x.source] ?? x.source})</strong>
              <span className="tiny muted">{new Date(x.at).toLocaleString()} · {x.status}{x.reason ? ` · ${x.reason}` : ''}</span>
            </div>
            <ul className="spl-picks">
              {x.spells.map((s) => (
                <li key={s.id} className="row" style={{ gap: 6 }}>
                  {x.status === 'pending' && <input type="checkbox" checked={!sk.has(s.id)} aria-label={`Approve ${s.name}`} onChange={(e) => { const n = new Set(sk); if (e.target.checked) n.delete(s.id); else n.add(s.id); setSkip({ ...skip, [x.id]: n }); }} />}
                  <span>{s.op === 'remove' ? 'Remove ' : ''}{s.name} <span className="tiny muted">{levelText(s.level)}{x.status === 'approved' && s.done === false ? ' · left out' : ''}</span></span>
                </li>
              ))}
            </ul>
            {x.unmatched.length > 0 && <span className="tiny">Not in your spells: {x.unmatched.join(', ')}. Add them as homebrew on the Spells tab if you want them in.</span>}
            {x.note && <span className="tiny muted">“{x.note}”</span>}
            {x.status === 'pending' && (
              <div className="row end" style={{ gap: 6 }}>
                <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void decide(x, 'approve')}>{sk.size ? `Approve ${x.spells.length - sk.size}` : 'Approve'}</button>
                <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void decide(x, 'reject')}>Deny</button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
