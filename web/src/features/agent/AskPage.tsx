// The player's Ask page: the player harness. It knows only what the player knows, cannot change anything, and its
// answers are checked for leaks. Two voices: the broker (in the world, for what your character could learn) and your
// Squire (out of character: your character, items, the rules, what the party learned tonight): the same Squire as the
// dock button, with its name and personality, in a full chat. The GM can turn the chat off (setting agentPlayerHelper).
import { useEffect, useState } from 'react';
import { PageHead } from '../../ui/index.tsx';
import { useWorld } from '../../lib/world.tsx';
import Chat from './Chat.tsx';
import QuickHelp, { SQUIRE_CHANGED, type QuickHandoff } from './QuickHelp.tsx';
import { SQUIRE_HANDOFF } from './SquireDock.tsx';
import './agent.css';

const KEY = 'alx-ask-mode';
const remembered = (): 'broker' | 'helper' => { try { return localStorage.getItem(KEY) === 'helper' ? 'helper' : 'broker'; } catch { return 'broker'; } };

export default function AskPage() {
  const { info, w } = useWorld();
  // The player's own name for their Squire (set in its card), for the tab and the page.
  const [squire, setSquire] = useState('Squire');
  useEffect(() => {
    const load = () => { w.call<any>('GET', '/helper/quick').then((s) => setSquire(s?.squire?.name || 'Squire')).catch(() => {}); };
    load();
    window.addEventListener(SQUIRE_CHANGED, load);
    return () => window.removeEventListener(SQUIRE_CHANGED, load);
  }, [w]);
  const helperOn = (info?.settings as any)?.agentPlayerHelper !== false;
  const [mode, setMode] = useState<'broker' | 'helper'>(remembered);
  const brokerOn = (info?.settings as any)?.brokerEnabled !== false;
  const m = !brokerOn ? 'helper' : helperOn ? mode : 'broker';
  const pick = (v: 'broker' | 'helper') => { setMode(v); try { localStorage.setItem(KEY, v); } catch { /* private window */ } };
  // The quick answers hand a question on: into the Squire's chat box or the broker's, to check and send.
  const [prefill, setPrefill] = useState<{ text: string; n: number } | null>(null);
  const handoff = (h: QuickHandoff) => {
    const to = h.to === 'broker' && brokerOn ? 'broker' : helperOn ? 'helper' : 'broker';
    pick(to);
    setPrefill((p) => ({ text: h.question, n: (p?.n ?? 0) + 1 }));
  };
  // A hand-off from the Squire in the dock (on another page, or this one).
  useEffect(() => {
    const take = () => {
      let h: QuickHandoff | null = null;
      try { h = JSON.parse(sessionStorage.getItem(SQUIRE_HANDOFF) || 'null'); sessionStorage.removeItem(SQUIRE_HANDOFF); } catch { /* private window */ }
      if (h) handoff(h);
    };
    take();
    window.addEventListener(SQUIRE_HANDOFF, take);
    return () => window.removeEventListener(SQUIRE_HANDOFF, take);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="page">
      <PageHead title="Ask" lead={m === 'helper' ? `${squire === 'Squire' ? 'Your Squire' : squire}: your character, your items, the rules and what the party learned tonight. Quick answers up top, a full chat below. Out of character; it cannot change anything.` : 'Ask about what your character knows: places, people, what happened and your items. It cannot change anything.'} />
      {helperOn && brokerOn && (
        <div className="row" role="tablist" aria-label="Who to ask" style={{ marginBottom: 8 }}>
          <button type="button" role="tab" aria-selected={m === 'broker'} className={`btn small${m === 'broker' ? ' on' : ''}`} onClick={() => pick('broker')} data-testid="ask-broker">The Broker</button>
          <button type="button" role="tab" aria-selected={m === 'helper'} className={`btn small${m === 'helper' ? ' on' : ''}`} onClick={() => pick('helper')} data-testid="ask-helper">{squire === 'Squire' ? 'Squire' : `${squire} (Squire)`}</button>
        </div>
      )}
      {m === 'helper' && <QuickHelp onHandoff={handoff} />}
      <div className="card ag-ask">
        {m === 'helper'
          ? <Chat key="helper" harness="player" mode="helper" prefill={prefill} placeholder="What does Shield do? What's in my pack? What did we learn tonight?" />
          : <Chat key="broker" harness="player" prefill={prefill} placeholder="What would you like to know?" />}
      </div>
    </div>
  );
}
