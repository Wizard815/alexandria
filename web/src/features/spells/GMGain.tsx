// The Game Master's side of players gaining spells: bestow a free spell (learn instantly or start learning), the
// per-player "Can edit freely" switch and bonus picks (on each character card), and the players' imports,
// edits and picks waiting for approval (the Requests tab). Server: librarian/src/features/spells/changes.ts.
import { useState } from 'react';
import { Empty, ErrorBox, Field, Modal, Switch, useAction } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { levelText, loose } from './shared.tsx';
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
  const editsOn = (s.spellPlayerEdits ?? 'trial') !== 'free';
  return (
    <div className="stack" style={{ gap: 6 }} aria-label={`New spells for ${name}`}>
      <ErrorBox error={act.error} />
      <div className="row between">
        <span className="tiny">
          {g.grants.length ? `${g.grants.length} free spell${g.grants.length === 1 ? '' : 's'} waiting (${g.grants.map((x) => (x.type === 'unlock' ? 'cast' : 'learn')).join(', ')})` : 'No free spells waiting'}
          {g.studies.limit !== null ? ` · studying ${g.studies.open} of ${g.studies.limit}` : ''}
        </span>
        <button type="button" className="btn small" onClick={() => setGive(true)} aria-label={`Gift spells to ${name}`}>Gift spells</button>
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
      {give && <GiftModal preselect={[accountId]} onClose={() => setGive(false)} onDone={() => void gain.reload()} />}
    </div>
  );
}

type GiftRow = { key: number; type: 'unlock' | 'study'; what: 'spell' | 'choose'; spell: string; cap: string; from: 'any' | 'tree'; count: number; skip: string[] };
let rowKey = 0;
const newRow = (type: GiftRow['type'] = 'unlock'): GiftRow => ({ key: ++rowKey, type, what: 'spell', spell: '', cap: '', from: 'any', count: 1, skip: [] });

/**
 * Gift spells, all in one menu: tick the players, then add gifts. Each gift is a named spell (given now) or a free
 * choice (they pick later, up to a level, from anything or their tree), and each is Learn instantly or Start learning.
 */
export function GiftModal({ preselect, onClose, onDone }: { preselect?: string[]; onClose: () => void; onDone?: () => void }) {
  const { w, info } = useWorld();
  const studyOn = !!(info.settings as any)?.spellRulesOn;
  const act = useAction();
  const chars = useLoad<{ characters: { accountId: string; name: string }[] }>(() => w.call('GET', '/spells/characters'), [w], []);
  const names = useLoad<{ spells: { id: string; name: string; level: number }[] }>(() => w.call('GET', '/spells/changes/names'), [w], []);
  const [who, setWho] = useState<Set<string>>(new Set(preselect ?? []));
  const [rows, setRows] = useState<GiftRow[]>([newRow()]);
  const [note, setNote] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const people = chars.data?.characters ?? [];
  const byId = new Map((names.data?.spells ?? []).map((x) => [x.id, x]));
  const set = (k: number, patch: Partial<GiftRow>) => setRows(rows.map((r) => (r.key === k ? { ...r, ...patch } : r)));
  const ready = rows.filter((r) => (r.what === 'choose' ? true : byId.has(r.spell)));
  const give = () => act.run(async () => {
    const gift = (r: GiftRow) => (r.what === 'spell' ? { type: r.type, spellId: r.spell } : { type: r.type, cap: r.cap === '' ? null : Number(r.cap), from: r.from, count: r.count });
    // Who gets what: each gift goes to the ticked players minus the ones unticked on that gift, one call per group.
    const groups = new Map<string, { ids: string[]; gifts: any[] }>();
    for (const r of ready) {
      const ids = [...who].filter((x) => !r.skip.includes(x));
      if (!ids.length) continue;
      const k = ids.sort().join(',');
      if (!groups.has(k)) groups.set(k, { ids, gifts: [] });
      groups.get(k)!.gifts.push(gift(r));
    }
    const given: any[] = [];
    for (const g of groups.values()) given.push(...(await w.call('POST', '/spells/gifts', { accountIds: g.ids, gifts: g.gifts, note })).given);
    const merged = new Map<string, any>();
    for (const g of given) { const m = merged.get(g.accountId) ?? { accountId: g.accountId, spells: [], skipped: [], choices: 0 }; m.spells.push(...g.spells); m.skipped.push(...g.skipped); m.choices += g.choices; merged.set(g.accountId, m); }
    const out = { given: [...merged.values()] };
    const nameOf = (id: string) => people.find((p) => p.accountId === id)?.name ?? 'Player';
    setDone(out.given.map((g: any) => `${nameOf(g.accountId)}: ${[...g.spells, ...(g.choices ? [`${g.choices} to choose`] : [])].join(', ') || 'nothing new'}${g.skipped.length ? ` (already had ${g.skipped.join(', ')})` : ''}`).join(' · '));
    onDone?.();
  });
  return (
    <Modal title="Gift spells" onClose={onClose}>
      <div className="stack">
        <ErrorBox error={act.error ?? chars.error} />
        <div className="stack tight">
          <span className="label">Who</span>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Players to gift">
            <button type="button" className="btn small ghost" onClick={() => setWho(who.size === people.length ? new Set() : new Set(people.map((p) => p.accountId)))}>{who.size === people.length && people.length ? 'Nobody' : 'Everyone'}</button>
            {people.map((p) => (
              <label key={p.accountId} className={`chip${who.has(p.accountId) ? ' gold' : ''}`} style={{ cursor: 'pointer' }}>
                <input type="checkbox" checked={who.has(p.accountId)} onChange={(e) => { const n = new Set(who); if (e.target.checked) n.add(p.accountId); else n.delete(p.accountId); setWho(n); }} aria-label={`Gift ${p.name}`} /> {p.name}
              </label>
            ))}
          </div>
        </div>
        {rows.map((r, i) => (
          <div key={r.key} className="card stack tight" aria-label={`Gift ${i + 1}`}>
            <div className="row between">
              <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label={`Gift ${i + 1}: kind`}>
                <button type="button" role="radio" aria-checked={r.type === 'unlock'} className={`btn small${r.type === 'unlock' ? ' primary' : ' ghost'}`} onClick={() => set(r.key, { type: 'unlock' })}>Learn instantly</button>
                <button type="button" role="radio" aria-checked={r.type === 'study'} disabled={!studyOn} className={`btn small${r.type === 'study' ? ' primary' : ' ghost'}`} onClick={() => set(r.key, { type: 'study' })}>Start learning</button>
              </div>
              {rows.length > 1 && <button type="button" className="btn small ghost" aria-label={`Drop gift ${i + 1}`} onClick={() => setRows(rows.filter((x) => x.key !== r.key))}>✕</button>}
            </div>
            <div className="row" style={{ gap: 6 }} role="radiogroup" aria-label={`Gift ${i + 1}: what`}>
              <button type="button" role="radio" aria-checked={r.what === 'spell'} className={`btn small${r.what === 'spell' ? ' primary' : ' ghost'}`} onClick={() => set(r.key, { what: 'spell' })}>A spell I pick</button>
              <button type="button" role="radio" aria-checked={r.what === 'choose'} className={`btn small${r.what === 'choose' ? ' primary' : ' ghost'}`} onClick={() => set(r.key, { what: 'choose' })}>They choose</button>
            </div>
            {r.what === 'spell' ? (
              <SpellPick label={`Gift ${i + 1}: spell`} spells={names.data?.spells ?? []} value={r.spell} onChange={(id) => set(r.key, { spell: id })} />
            ) : (
              <div className="row" style={{ gap: 8 }}>
                <Field label="Up to"><select value={r.cap} onChange={(e) => set(r.key, { cap: e.target.value })}><option value="">What they can cast</option>{Array.from({ length: 10 }, (_, j) => <option key={j} value={j}>{levelText(j)}</option>)}</select></Field>
                <Field label="From"><select value={r.from} onChange={(e) => set(r.key, { from: e.target.value as GiftRow['from'] })}><option value="any">Any spell</option><option value="tree">Open on their tree</option></select></Field>
                <Field label="How many"><input type="number" min={1} max={20} value={r.count} onChange={(e) => set(r.key, { count: Number(e.target.value) || 1 })} style={{ width: 64 }} /></Field>
              </div>
            )}
            {who.size > 1 && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} role="group" aria-label={`Gift ${i + 1}: for`}>
                <span className="tiny">For</span>
                {people.filter((p) => who.has(p.accountId)).map((p) => (
                  <label key={p.accountId} className={`chip${r.skip.includes(p.accountId) ? '' : ' gold'}`} style={{ cursor: 'pointer' }}>
                    <input type="checkbox" checked={!r.skip.includes(p.accountId)} aria-label={`Gift ${i + 1} for ${p.name}`} onChange={(e) => set(r.key, { skip: e.target.checked ? r.skip.filter((x) => x !== p.accountId) : [...r.skip, p.accountId] })} /> {p.name}
                  </label>
                ))}
              </div>
            )}
            <span className="tiny muted">{r.type === 'unlock' ? 'Learned right away: no study days, no final check.' : 'They get the recipe and start studying now (no requirements, no materials); they can cast it once they master it.'}</span>
          </div>
        ))}
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn small" onClick={() => setRows([...rows, newRow(rows[rows.length - 1]?.type)])}>Add another gift</button>
        </div>
        <Field label="Why (they see this)"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="For saving the archmage's tower" /></Field>
        {done && <p className="tiny" role="status">Given. {done}</p>}
        <div className="row end" style={{ gap: 6 }}>
          {done ? <button type="button" className="btn primary" onClick={onClose}>Done</button>
            : <button type="button" className="btn primary" disabled={act.busy || !who.size || !ready.length} onClick={() => void give()}>Give {ready.length} gift{ready.length === 1 ? '' : 's'} to {who.size} player{who.size === 1 ? '' : 's'}</button>}
        </div>
      </div>
    </Modal>
  );
}

/** Pick one spell from the list: search (capitals, spaces and apostrophes don't matter), then tap it. No exact typing. */
function SpellPick({ label, spells, value, onChange }: { label: string; spells: { id: string; name: string; level: number }[]; value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState('');
  const picked = spells.find((x) => x.id === value);
  if (picked) return (
    <div className="row" style={{ gap: 8 }} aria-label={label}>
      <span className="chip gold">{picked.name} · {levelText(picked.level)}</span>
      <button type="button" className="btn small ghost" onClick={() => onChange('')}>Change</button>
    </div>
  );
  const hits = q ? spells.filter((x) => loose(x.name).includes(loose(q))).slice(0, 8) : [];
  return (
    <div className="stack tight">
      <input className="input" aria-label={label} placeholder="Search spells: fire, cure, misty…" value={q} onChange={(e) => setQ(e.target.value)} />
      {q && (hits.length === 0 ? <span className="tiny muted">No spell matches.</span> : (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} role="listbox" aria-label={`${label}: matches`}>
          {hits.map((x) => <button key={x.id} type="button" role="option" aria-selected={false} className="btn small ghost" onClick={() => { onChange(x.id); setQ(''); }}>{x.name} <span className="tiny muted">{levelText(x.level)}</span></button>)}
        </div>
      ))}
    </div>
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
              <span className="tiny muted">{x.applied && x.status === 'pending' ? 'In use now · ' : ''}{new Date(x.at).toLocaleString()} · {x.status}{x.reason ? ` · ${x.reason}` : ''}</span>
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
                <button type="button" className="btn small primary" disabled={act.busy} onClick={() => void decide(x, 'approve')}>{x.applied ? (sk.size ? `Keep ${x.spells.length - sk.size}` : 'Keep') : sk.size ? `Approve ${x.spells.length - sk.size}` : 'Approve'}</button>
                <button type="button" className="btn small ghost" disabled={act.busy} onClick={() => void decide(x, 'reject')}>{x.applied ? 'Deny and take back' : 'Deny'}</button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
