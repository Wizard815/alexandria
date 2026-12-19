// Squire, the quick helper: one-tap answers from a small second model (rules, my turn, my sheet, what next). It keeps no
// chat; every tap starts fresh from the player's sheet, recent events and a few rules and library passages. When a
// question needs more, it hands off: the text goes into the Squire's full chat box, or to the broker. A question the
// player's character does not know the answer to can go to the broker in the background: it is priced like any
// broker question, the player pays (or not), and the answer arrives on the Broker page as usual.
// Each player may name their Squire and give it a personality trait (PUT /helper/squire); a trait that would change
// what it may say is not used, and the card says so.
// The lookups (HP, pack, coin, slots, spells, stats) are answered by scripts from the sheet, with no model: instant.
// The same card sits in the dock on every player page (SquireDock.tsx) and on the Ask page.
// A recall answer ("what did the crane note say?") offers each moment's exact words for a History roll (RecallExact.tsx).
// On the player's turn in a fight it leads with their Squire's options for the turn (TurnHelp.tsx).
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Markdown } from '../../ui/index.tsx';
import { useWorld } from '../../lib/world.tsx';
import { coins } from '../../lib/format.ts';
import { RecallExact } from './RecallExact.tsx';
import TurnHelp from './TurnHelp.tsx';
import VoicePick from '../voice/VoicePick.tsx';
import type { VoiceList } from './aloud.tsx';
import { useAuth } from '../../lib/auth.tsx';

export type LookupTask = 'hp' | 'items' | 'coin' | 'slots' | 'spells' | 'stats';
export type QuickTask = 'ask' | 'rules' | 'turn' | 'sheet' | 'suggest' | 'recap' | LookupTask;
export interface QuickHandoff { to: 'broker' | 'helper'; reason: string; question: string }
interface Answer { task: QuickTask; answer: string; scripted?: boolean; offer?: { importSpells: number }; handoff: QuickHandoff | null; model: string | null; ms: number; brief: { chars: number; sections: string[] }; recall?: { id: string; title: string }[] }

/** Answered from the sheet by a script: no model, so instant and free. */
const LOOKUPS: { task: LookupTask; label: string; icon: string }[] = [
  { task: 'hp', label: 'HP', icon: 'fa-heart-pulse' },
  { task: 'items', label: 'Pack', icon: 'fa-bag-shopping' },
  { task: 'coin', label: 'Coin', icon: 'fa-coins' },
  { task: 'slots', label: 'Slots', icon: 'fa-hourglass-half' },
  { task: 'spells', label: 'Spells', icon: 'fa-wand-sparkles' },
  { task: 'stats', label: 'Stats', icon: 'fa-shield-halved' },
];

const BUTTONS: { task: QuickTask; label: string; icon: string }[] = [
  { task: 'turn', label: 'My turn', icon: 'fa-dice-d20' },
  { task: 'sheet', label: 'Sum up my sheet', icon: 'fa-id-card' },
  { task: 'suggest', label: 'What next?', icon: 'fa-lightbulb' },
  { task: 'recap', label: 'Story so far', icon: 'fa-book-open' },
];

interface Quote { quoteId: string; cost_cp: number | null; wait_text: string; secret: boolean; refused?: boolean; line: string; kind: 'priced' | 'secret' | 'other' | 'offtopic'; answer?: string }

/** Ask the broker without leaving the card: get the price, then pay and ask. The answer comes on the Broker page. */
function BrokerInBackground({ question, onChat }: { question: string; onChat: (q: string) => void }) {
  const { w } = useWorld();
  const [text, setText] = useState(question);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e: any) { setError(e?.message ?? String(e)); } finally { setBusy(false); } };
  const price = () => go(async () => {
    const qt = await w.call<Quote>('POST', '/broker/quote', { question: text.trim(), length: 'short' });
    if (qt.kind === 'other') { await w.call('POST', '/broker/ask', { quoteId: qt.quoteId }); setDone(qt.answer || qt.line); return; }
    if (qt.refused || qt.kind === 'offtopic') { setDone(qt.line); return; }
    setQuote(qt);
  });
  const pay = () => go(async () => {
    if (!quote) return;
    const r = await w.call<any>('POST', '/broker/ask', { quoteId: quote.quoteId });
    setQuote(null);
    setDone(r.status === 'pricing' ? 'Sent. The GM sets the price; you will see it on the Broker page.' : r.status === 'noted' ? 'The Broker has nothing for you on that.' : 'Sent. The Broker is asking around; the answer will show up on the Broker page.');
  });
  if (done) return <p className="small" data-testid="quick-broker-done" style={{ margin: '4px 0' }}>{done}</p>;
  return (
    <div data-testid="quick-broker">
      <div className="row" style={{ gap: 6 }}>
        <input className="input grow" value={text} onChange={(e) => { setText(e.target.value); setQuote(null); }} maxLength={500} placeholder="What should The Broker find out?" aria-label="Question for The Broker" />
        {!quote && <button type="button" className="btn small primary" disabled={busy || !text.trim()} onClick={() => void price()}>{busy ? <i className="fa-solid fa-spinner fa-spin" aria-hidden /> : 'Ask The Broker'}</button>}
      </div>
      {quote && (
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <span className="small grow">{quote.line} {quote.cost_cp !== null ? <strong>{coins(quote.cost_cp)}</strong> : <strong>the GM sets the price</strong>}{quote.wait_text ? `, ${quote.wait_text}` : ''}.</span>
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void pay()} data-testid="quick-broker-pay">{quote.cost_cp ? 'Pay and ask' : 'Ask'}</button>
          <button type="button" className="btn small ghost" disabled={busy} onClick={() => setQuote(null)}>Not now</button>
        </div>
      )}
      {error && <p className="error small" role="alert">{error}</p>}
      <button type="button" className="btn small ghost quick-link" onClick={() => onChat(text)}>Talk to The Broker instead</button>
    </div>
  );
}

/** Fired when the player renames their Squire, so the dock button shows the new name. */
export const SQUIRE_CHANGED = 'alx-squire-changed';

interface SquireView { name: string; trait: string; traitUsed: boolean; traitNote: string; /** '' = the world's default voice. */ voice?: string }

/** The player names their Squire and gives it a personality trait. */
function SquireSetup({ squire, onSaved, onClose }: { squire: SquireView; onSaved: (s: SquireView) => void; onClose: () => void }) {
  const { w, info } = useWorld();
  const navigate = useNavigate();
  const [name, setName] = useState(squire.name === 'Squire' ? '' : squire.name);
  const [trait, setTrait] = useState(squire.trait);
  const [voice, setVoice] = useState(squire.voice ?? '');
  // The voices the world's voice model offers; null while loading, or when there is no voice model (no picker then).
  const [voices, setVoices] = useState<VoiceList | null | 'off'>(null);
  const { client } = useAuth();
  useEffect(() => {
    let live = true;
    w.call<VoiceList>('GET', '/agent/voices').then((l) => { if (live) setVoices(l.from === 'none' && !l.current ? 'off' : l); }).catch(() => { if (live) setVoices('off'); });
    return () => { live = false; };
  }, [w]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { onSaved(await w.call<SquireView>('PUT', '/helper/squire', { name, trait, ...(voices !== 'off' ? { voice } : {}) })); window.dispatchEvent(new CustomEvent(SQUIRE_CHANGED)); onClose(); }
    catch (err: any) { setError(err?.message ?? String(err)); }
    finally { setBusy(false); }
  };
  return (
    <form className="stack tight quick-squire" onSubmit={save} data-testid="squire-setup" style={{ margin: '6px 0' }}>
      <label className="small">Name <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Squire" aria-label="Your Squire's name" /></label>
      <label className="small">Personality <input className="input" value={trait} onChange={(e) => setTrait(e.target.value)} maxLength={200} placeholder="e.g. a nervous halfling who loves pies" aria-label="Your Squire's personality" /></label>
      <p className="muted small" style={{ margin: 0 }}>Your Squire answers in this personality. It changes how it sounds, never what it may tell you.</p>
      {voices !== 'off' && (
        <div className="small stack tight" data-testid="squire-voice">
          <span>Voice (when it reads aloud)</span>
          <VoicePick list={voices} value={voice} onChange={setVoice} label="Your Squire's voice" testId="squire-voice-pick" phrase={false} inputClass="input"
            defaultLabel={voices?.current ? `World default (${voices.current})` : 'World default'}
            test={{ url: `/api/worlds/${encodeURIComponent(info.id)}/agent/speak`, token: client.token, body: (v) => ({ test: true, voice: v }) }} />
        </div>
      )}
      <p className="small" style={{ margin: 0 }}><i className="fa-solid fa-book-bookmark" aria-hidden="true" /> Memory: <a href={`/w/${info.slug}/squire-notebook`} onClick={(e) => { e.preventDefault(); navigate(`/w/${info.slug}/squire-notebook`); }} data-testid="squire-notebook-link">open your Squire notebook</a> (what it remembers for you).</p>
      {error && <p className="error small" role="alert">{error}</p>}
      <div className="row" style={{ gap: 6 }}>
        <button type="submit" className="btn small primary" disabled={busy}>Save</button>
        <button type="button" className="btn small ghost" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

export interface QuickStatus { on: boolean; available: boolean; model: string | null; squire?: SquireView | null }

export default function QuickHelp({ onHandoff, dock = false }: { onHandoff: (h: QuickHandoff) => void; /** In the dock's panel: no card frame. */ dock?: boolean }) {
  const { w, info } = useWorld();
  const [status, setStatus] = useState<QuickStatus | null>(null);
  const [setup, setSetup] = useState(false);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<QuickTask | null>(null);
  const [res, setRes] = useState<Answer | null>(null);
  const [error, setError] = useState('');
  const [imported, setImported] = useState('');
  const brokerOn = (info?.settings as any)?.brokerEnabled !== false;
  const settingOn = (info?.settings as any)?.quickHelper !== false;
  const navigate = useNavigate();
  // A lookup's spell names link to their Compendium entries ([[id|Name]]), "codex" to the player's codex.
  const linkTo = useCallback((id: string) => (id === 'codex' ? `/w/${info.slug}/codex` : `/w/${info.slug}/compendium?entry=${encodeURIComponent(id)}`), [info.slug]);
  const goLink = (e: React.MouseEvent) => {
    const href = ((e.target as HTMLElement).closest?.('a.wikilink') as HTMLAnchorElement | null)?.getAttribute('href');
    if (href?.startsWith('/')) { e.preventDefault(); navigate(href); }
  };

  useEffect(() => { w.call<any>('GET', '/helper/quick').then(setStatus).catch(() => setStatus(null)); }, [w, settingOn]);
  // With no small model set up, the lookups still work (they need none); the rest hands off to the full chat.
  if (!settingOn || !status?.on) return null;
  const squire = status.squire ?? null;

  const run = async (task: QuickTask, question = '') => {
    setBusy(task); setError(''); setRes(null); setImported('');
    try { setRes(await w.call<Answer>('POST', '/helper/quick', { task, question })); }
    catch (e: any) { setError(e?.message ?? String(e)); }
    finally { setBusy(null); }
  };
  // A world with mana: the D&D Beyond spells the codex does not have can be imported from here (the GM's rules for
  // player imports apply: added at once, on trial, or waiting for the GM). Then the Spells lookup runs again.
  const importSpells = async () => {
    setBusy('spells'); setError(''); setImported('');
    try {
      const p = await w.call<{ matched: { id: string; known: boolean }[]; unmatched: string[] }>('POST', '/spells/changes/preview', { source: 'sheet' });
      const add = p.matched.filter((m) => !m.known).map((m) => m.id);
      const c = await w.call<{ status: string; applied: boolean; spells: unknown[]; unmatched: string[] }>('POST', '/spells/changes', { kind: 'import', source: 'sheet', add, unmatched: p.unmatched });
      const n = c.spells.length;
      const left = c.unmatched.length ? ` ${c.unmatched.length} not found here went to your GM.` : '';
      setBusy(null);
      await run('spells');
      setImported(c.status === 'approved' ? `Added ${n} to your codex.${left}` : c.applied ? `Added ${n} to your codex; your GM can keep or take them back.${left}` : `Sent to your GM to approve.${left}`);
    } catch (e: any) {
      setBusy(null);
      setError(e?.status === 404 ? 'Importing spells is not set up in this world yet: ask your GM to add them to your codex.' : e?.message ?? 'Could not import them');
    }
  };

  const ask = (e: React.FormEvent) => {
    e.preventDefault();
    const t = q.trim();
    if (!t) return;
    void run(/\b(rule|rules|how does|how do|can i|what does .* do|condition|spell|action)\b/i.test(t.replace(/\bwho\s+rules\b/gi, '')) ? 'rules' : 'ask', t);
  };

  return (
    <section className={`${dock ? '' : 'card '}quick-help`} aria-label={squire?.name ?? 'Squire'} data-testid="quick-help">
      <div className="row between">
        <strong><i className="fa-solid fa-hat-wizard" aria-hidden /> <span data-testid="squire-name">{squire?.name ?? 'Squire'}</span>{squire?.trait && squire.traitUsed && <span className="muted small quick-trait"> · {squire.trait}</span>}</strong>
        <span className="row" style={{ gap: 6 }}>
          {status.model && !dock && <span className="muted small" title="The small model your Squire runs on">{status.model}</span>}
          {squire && <button type="button" className="btn small ghost" onClick={() => setSetup((v) => !v)} aria-expanded={setup} title="Name your Squire and give it a personality" data-testid="squire-edit"><i className="fa-solid fa-pen" aria-hidden /> {dock ? 'Edit' : 'Your Squire'}</button>}
        </span>
      </div>
      {/* On this player's turn in a fight: their Squire's options (assistant mode's turn help). */}
      <TurnHelp />
      {setup && squire && <SquireSetup squire={squire} onSaved={(sq) => setStatus((st) => (st ? { ...st, squire: sq } : st))} onClose={() => setSetup(false)} />}
      {squire?.traitNote && !setup && <p className="muted small" style={{ margin: '4px 0' }} data-testid="squire-trait-note">{squire.traitNote}</p>}
      <div className="quick-grid" role="group" aria-label="Look up on your sheet">
        {LOOKUPS.map((b) => (
          <button key={b.task} type="button" className="btn small" disabled={!!busy} onClick={() => void run(b.task)} data-testid={`quick-${b.task}`} title={`${b.label}, straight from your sheet`}>
            <i className={`fa-solid ${busy === b.task ? 'fa-spinner fa-spin' : b.icon}`} aria-hidden /> {b.label}
          </button>
        ))}
      </div>
      {status.available && <div className="row quick-row" style={{ gap: 6, margin: '6px 0' }}>
        {BUTTONS.map((b) => (
          <button key={b.task} type="button" className="btn small" disabled={!!busy} onClick={() => void run(b.task)} data-testid={`quick-${b.task}`}>
            <i className={`fa-solid ${busy === b.task ? 'fa-spinner fa-spin' : b.icon}`} aria-hidden /> {b.label}
          </button>
        ))}
      </div>}
      <form className="row" onSubmit={ask} style={{ gap: 6 }}>
        <input className="input grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder={status.available ? 'A rules question, or anything quick' : 'Ask for your HP, pack, slots…'} maxLength={400} aria-label="Quick question" />
        <button type="submit" className="btn small" disabled={!!busy || !q.trim()}>{busy === 'ask' || busy === 'rules' ? <i className="fa-solid fa-spinner fa-spin" aria-hidden /> : 'Ask'}</button>
      </form>
      {error && <p className="error small" role="alert">{error}</p>}
      {res && res.answer && (
        <div className="quick-answer" data-testid="quick-answer" onClick={goLink}>
          {imported && <p className="small" role="status" data-testid="quick-imported" style={{ margin: '0 0 6px', fontWeight: 600 }}>{imported}</p>}
          <Markdown text={res.answer} linkTo={linkTo} />
          {res.offer?.importSpells ? (
            <p className="row small" style={{ gap: 6, margin: '0 0 6px' }}>
              <span>Import {res.offer.importSpells === 1 ? 'it' : 'them'} into your codex?</span>
              <button type="button" className="btn small primary" disabled={!!busy} onClick={() => void importSpells()} data-testid="quick-import-spells">Import</button>
            </p>
          ) : null}
          {res.recall?.length ? <div className="quick-recall">{res.recall.slice(0, 2).map((m) => <RecallExact key={m.id} id={m.id} title={m.title} compact />)}</div> : null}
          <p className="muted small" style={{ margin: 0 }}>
            {res.scripted
              ? <span data-testid="quick-scripted"><i className="fa-solid fa-bolt" aria-hidden /> Instant, from your sheet</span>
              : <>{(res.ms / 1000).toFixed(1)} s · from {res.brief.sections.join(', ').toLowerCase() || 'nothing yet'}</>}
            {' · '}<button type="button" className="btn small ghost quick-link" onClick={() => onHandoff({ to: 'helper', reason: '', question: res.task === 'ask' || res.task === 'rules' ? q : '' })}>Ask in the full chat instead</button>
          </p>
        </div>
      )}
      {res?.handoff && (
        <div className="quick-handoff" data-testid="quick-handoff">
          <p className="small" style={{ margin: '4px 0' }}>{res.handoff.reason}</p>
          {res.handoff.to === 'broker' && brokerOn
            ? <BrokerInBackground key={res.ms} question={res.handoff.question} onChat={(question) => onHandoff({ ...res.handoff!, question })} />
            : (
              <button type="button" className="btn small primary" onClick={() => onHandoff({ ...res.handoff!, to: 'helper' })}>
                Ask in the full chat
              </button>
            )}
        </div>
      )}
    </section>
  );
}
