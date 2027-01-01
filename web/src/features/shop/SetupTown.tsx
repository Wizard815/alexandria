// "Set up a location": a town (new or already there), its size and the kinds of shop it has, and every shop is made in
// one press, stocked and with a keeper. The kinds a place of that size usually has are ticked to start with.
import { useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, Modal, useAction } from '../../ui/index.tsx';
import { kindIcon, type Shop, type ShopConfig, type Town } from './types.ts';

export default function SetupTown({ cfg, townId, onClose, onDone }: { cfg: ShopConfig; townId?: string; onClose: () => void; onDone: (msg: string, first: string) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const towns = useLoad<{ towns: Town[] }>(() => w.call('GET', '/shop/towns'), [w], ['shop-towns']);
  const list = useLoad<{ shops: Shop[] }>(() => w.call('GET', '/shop/shops'), [w], ['shop']);
  const [to, setTo] = useState(townId ?? '');
  const [name, setName] = useState('');
  const [size, setSize] = useState('town');
  const [picked, setPicked] = useState<string[] | null>(null);
  const [here, setHere] = useState(false);
  if (!towns.data || !list.data) return null;
  const town = towns.data.towns.find((t) => t.id === to) ?? null;
  const has = new Set(town ? list.data.shops.filter((s) => s.townId === town.id).map((s) => s.kind) : []);
  // Until the GM changes a tick: what a place of this size usually has, less what is already there.
  const kinds = picked ?? (cfg.starters?.[town?.size ?? size] ?? ['general']).filter((k) => !has.has(k));
  const toggle = (k: string) => setPicked(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k]);
  const go = () => act.run(async () => {
    const r = await w.call<{ town: Town; here: boolean; shops: { id: string; name: string }[] }>('POST', '/shop/setup', { ...(town ? { townId: town.id } : { name: name.trim(), size }), kinds, here });
    onDone(`${r.shops.length} shop${r.shops.length === 1 ? '' : 's'} in ${r.town.name}: ${r.here ? 'open to players now' : 'they open when the party arrives'}`, r.shops[0].id);
  });
  const ready = (!!town || !!name.trim()) && kinds.length > 0;
  return (
    <Modal title="Set up a location" onClose={onClose}>
      <form className="stack shop-page" data-testid="shop-setup" onSubmit={(e) => { e.preventDefault(); if (ready) void go(); }}>
        {towns.data.towns.length > 0 && <Field label="Where"><select value={to} data-testid="setup-town" onChange={(e) => { setTo(e.target.value); setPicked(null); }}><option value="">A new location</option>{towns.data.towns.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
        {!town && <div className="shop-grid">
          <Field label="Name"><input value={name} maxLength={120} autoFocus placeholder="Brindle" data-testid="setup-name" onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Size"><select value={size} data-testid="setup-size" onChange={(e) => { setSize(e.target.value); setPicked(null); }}>{cfg.sizes.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select></Field>
        </div>}
        <div className="stack tight">
          <span className="small"><strong>Shops</strong> <span className="muted">Bigger places stock more, and better, things.</span></span>
          <div className="shop-kinds" role="group" aria-label="Kinds of shop">
            {cfg.kinds.map((k) => (
              <button key={k.id} type="button" className={`shop-kind${kinds.includes(k.id) ? ' on' : ''}`} aria-pressed={kinds.includes(k.id)} data-testid="setup-kind" onClick={() => toggle(k.id)}>
                <i className={`fa-solid ${kindIcon(k.id)}`} aria-hidden="true" /> <span>{k.label}{has.has(k.id) && <span className="tiny faint"> (has one)</span>}</span>
              </button>
            ))}
          </div>
        </div>
        {!town?.here && <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={here} data-testid="setup-here" onChange={(e) => setHere(e.target.checked)} /> The party is here now: open them to players</label>}
        <span className="tiny muted">Each shop gets a name, a keeper, stock and prices, and you can change anything after.{here || town?.here ? '' : ' Players see nothing until the party arrives.'}</span>
        <ErrorBox error={act.error} />
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" data-testid="setup-go" disabled={act.busy || !ready}>{act.busy ? 'Stocking the shelves…' : `Make ${kinds.length} shop${kinds.length === 1 ? '' : 's'}`}</button>
        </div>
      </form>
    </Modal>
  );
}
