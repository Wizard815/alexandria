// "Start a delve from a template" (the Lantern Deep code mod, code-mods/delve-game/alexandria/templates.mjs): the GM
// picks a template (a shape like the five-room dungeon, filled in for the party's level and size), a premade dungeon,
// or one of the world's own templates. The result is a draft checked against the 5e XP budget, edited here the same
// way as a draft from a page, then saved as a new delve. After that, the game map and "Set up the game" change it.
import { useEffect, useState, type CSSProperties } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, Loading, Modal, useAction } from '../../ui/index.tsx';
import { DraftEditor, type Draft } from './fromPage.tsx';

const MOD = '/codemods/delve-game';

interface Tpl { id: string; name: string; blurb: string; rooms: number; level?: number }
interface List { templates: Tpl[]; premade: Tpl[]; own: Tpl[] }
interface Check { level: number; party: number; budget: { low: number; moderate: number; high: number }; rooms: { name: string; xp: number; rating: string; unknown?: string[] }[]; total: number }

const RATING: Record<string, string> = { trivial: 'Trivial', low: 'Low', moderate: 'Moderate', high: 'High', over: 'Over budget' };
const RATING_STYLE: Record<string, CSSProperties> = { trivial: { opacity: 0.6 }, high: { fontWeight: 600 }, over: { color: 'var(--danger)', fontWeight: 600 } };

export function FromTemplate({ base, onClose, onSaved }: { base: string; onClose: () => void; onSaved: (runId: string) => void }) {
  const { w } = useWorld();
  const act = useAction();
  const [list, setList] = useState<List | null>(null);
  const [pick, setPick] = useState<Tpl | null>(null);
  const [generated, setGenerated] = useState(false);
  const [size, setSize] = useState<'small' | 'medium' | 'large'>('small');
  const [level, setLevel] = useState(1);
  const [party, setParty] = useState(4);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [check, setCheck] = useState<Check | null>(null);

  useEffect(() => { w.call<List>('GET', `${MOD}/templates`).then(setList).catch(() => setList({ templates: [], premade: [], own: [] })); }, [w]);

  const make = (t: Tpl, seed?: string) => act.run(async () => {
    const out = await w.call<{ draft: Draft; check: Check }>('POST', `${MOD}/templates/draft`, { id: t.id, size, level, party, seed: seed ?? String(Date.now()) });
    setDraft(out.draft);
    setCheck(out.check);
  });
  const recheck = () => act.run(async () => { if (draft) setCheck(await w.call<Check>('POST', `${MOD}/templates/check`, { draft, level, party })); });
  const save = () => act.run(async () => {
    const out = await w.call<{ runId: string }>('POST', `${MOD}/draft/save`, { draft });
    onSaved(out.runId);
  });
  const choose = (t: Tpl, kind: 'templates' | 'premade' | 'own') => {
    setPick(t);
    setGenerated(kind === 'templates');
    if (t.level) setLevel(t.level);
  };

  const group = (title: string, kind: 'templates' | 'premade' | 'own', items: Tpl[], empty: string) => (
    <div className="stack">
      <h3>{title}</h3>
      {items.map((t) => (
        <button key={t.id} type="button" className={`btn ghost${pick?.id === t.id ? ' on' : ''}`} style={{ justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal' }} onClick={() => choose(t, kind)}>
          <span className="stack" style={{ gap: 2 }}>
            <b>{t.name}</b>
            <span className="small muted">{t.blurb || `${t.rooms} rooms`}{t.level ? ` (made for level ${t.level})` : ''}</span>
          </span>
        </button>
      ))}
      {!items.length && <span className="small muted">{empty}</span>}
    </div>
  );

  return (
    <Modal title="Start a delve from a template" onClose={onClose}>
      <div className="stack">
        {!draft && (
          <>
            <p className="small muted">Pick a shape to fill in, a premade dungeon, or one you kept. You get a draft to change before it becomes a delve, with each fight checked against the 5e XP budget for your party.</p>
            {!list ? <Loading /> : (
              <div className="stack" style={{ maxHeight: 360, overflow: 'auto' }}>
                {group('Templates', 'templates', list.templates, '')}
                {group('Premade dungeons', 'premade', list.premade, '')}
                {group('Your templates', 'own', list.own, 'None yet: "Keep as a template" in Set up the game keeps a delve here.')}
              </div>
            )}
            {pick && (
              <div className="card stack" style={{ padding: 8 }}>
                <div className="row wrap" style={{ alignItems: 'flex-end' }}>
                  {generated && (
                    <Field label="Size">
                      <select className="input" value={size} onChange={(e) => setSize(e.target.value as typeof size)}>
                        <option value="small">Small (as the template)</option><option value="medium">Medium (+2 rooms, a loop)</option><option value="large">Large (+5 rooms, a loop)</option>
                      </select>
                    </Field>
                  )}
                  <Field label="Party level"><input className="input" type="number" min={1} max={20} style={{ width: 70 }} value={level} onChange={(e) => setLevel(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} /></Field>
                  <Field label="Heroes"><input className="input" type="number" min={1} max={8} style={{ width: 70 }} value={party} onChange={(e) => setParty(Math.max(1, Math.min(8, Number(e.target.value) || 1)))} /></Field>
                  <button type="button" className="btn primary" disabled={act.busy} onClick={() => void make(pick)}>{generated ? 'Make the draft' : 'Use it'}</button>
                </div>
              </div>
            )}
          </>
        )}
        <ErrorBox error={act.error} />
        {draft && (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {check && <XpCheck check={check} />}
            <div className="row wrap">
              {generated && pick && <button type="button" className="btn small" disabled={act.busy} onClick={() => void make(pick)}>Roll again</button>}
              <button type="button" className="btn small" disabled={act.busy} onClick={() => void recheck()}>Check the fights again</button>
              <button type="button" className="btn small ghost" onClick={() => { setDraft(null); setCheck(null); }}>Pick another</button>
            </div>
            <DraftEditor base={base} draft={draft} setDraft={setDraft} />
            <div className="row">
              <button type="submit" className="btn primary" disabled={act.busy}>Make the delve</button>
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}

/** Each room's fight against the party's XP budget (5e free rules, SRD 5.2.1). */
function XpCheck({ check }: { check: Check }) {
  return (
    <div className="card stack" style={{ padding: 8 }} aria-label="Fight check">
      <span className="small"><b>Fights for {check.party} heroes of level {check.level}</b> (XP budget: low {check.budget.low}, moderate {check.budget.moderate}, high {check.budget.high})</span>
      {check.rooms.map((r) => (
        <span key={r.name} className="small row between">
          <span>{r.name}</span>
          <span style={RATING_STYLE[r.rating]}>{r.xp} XP, {RATING[r.rating] ?? r.rating}{r.unknown?.length ? ` (not known: ${r.unknown.join(', ')})` : ''}</span>
        </span>
      ))}
      {!check.rooms.length && <span className="small muted">No room has foes yet.</span>}
      {check.rooms.some((r) => r.rating === 'over') && <span className="small" style={{ color: 'var(--danger)' }}>A fight over the high budget can kill heroes: fewer foes, or warn the party.</span>}
    </div>
  );
}
