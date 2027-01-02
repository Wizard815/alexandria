// Accessibility and focus kit (librarian/src/features/accessibility, docs/ACCESSIBILITY.md). Each person sets how the
// app looks and reads for them; look.ts puts it on the page. Also the player's focus view (Focus.tsx), reading aloud
// (speech.ts), and telling a screen reader about rolls and turns.
import hyperlegible from './fonts/LICENSE-atkinson-hyperlegible.txt?raw';
import dyslexic from './fonts/LICENSE-opendyslexic.txt?raw';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { WebFeature } from '../registry.ts';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { ZoomPicker } from '../../lib/uiZoom.tsx';
import { Empty, ErrorBox, Loading, PageHead, Switch, useAction } from '../../ui/index.tsx';
import { DockButton } from '../../ui/Dock.tsx';
import { DEFAULTS, setLook, startLook, type Prefs } from './look.ts';
import { canSpeak, onSpeaking, pageText, say, stop } from './speech.ts';
import { usePrefs } from './usePrefs.ts';
import { FocusPage } from './Focus.tsx';
import './a11y.css';

startLook();

interface Time { factor: number; asked: number | null }
interface State { prefs: Prefs; time: Time; players?: (Time & { accountId: string })[] }

const TIMES = (f: number) => (f === 1 ? 'the usual time' : `${f} times as long`);

function Choice({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return <div className="a11y-choice"><span className="what"><strong>{label}</strong><span className="small muted">{help}</span></span>{children}</div>;
}

function AccessibilityPage() {
  const { w, info, isGM, nameOf } = useWorld();
  const p = usePrefs();
  const st = useLoad<State>(() => w.call('GET', '/accessibility'), [w], ['accessibility']);
  const act = useAction();
  // Shown at once, then saved; a refused save puts the last saved look back.
  const save = (patch: Partial<Prefs>) => act.run(async () => {
    const was = p;
    setLook({ ...p, ...patch });
    try { await w.call('PUT', '/accessibility/mine', patch); } catch (e) { setLook(was); throw e; }
  });
  const pick = <K extends keyof Prefs>(k: K, label: string, help: string, options: [Prefs[K] & string, string][]) => (
    <Choice label={label} help={help}>
      <select className="input" aria-label={label} value={String(p[k])} onChange={(e) => void save({ [k]: e.target.value } as Partial<Prefs>)} data-testid={`a11y-${k}`}>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </Choice>
  );
  const flip = (k: 'marks' | 'still' | 'outlines' | 'targets' | 'readAloud' | 'captions', label: string, help: string) => (
    <Choice label={label} help={help}><Switch checked={p[k]} label={label} onChange={(v) => void save({ [k]: v })} /></Choice>
  );
  if (st.error) return <div className="page"><ErrorBox error={st.error} /></div>;
  if (!st.data) return <div className="page"><Loading /></div>;
  const t = st.data.time;
  const time = (body: () => Promise<State>) => act.run(async () => { st.setData(await body()); });
  return (
    <div className="page" style={{ maxWidth: 820 }}>
      <PageHead title="Accessibility" lead="How Alexandria looks and reads for you. Nobody else sees these choices, and nobody else’s screen changes." />
      <ErrorBox error={act.error} />
      {!isGM && (
        <section className="card gold">
          <Choice label="Focus view" help="One plain screen for the table: whose turn it is, your HP and conditions, the last rolls and four big buttons.">
            <Link className="btn primary" to={`/w/${info.slug}/focus`} data-testid="a11y-open-focus"><i className="fa-solid fa-bullseye" aria-hidden="true" /> Open focus view</Link>
          </Choice>
          {flip('captions', 'Captions in focus view', 'The last things said at the table in big letters, while the GM records and shares the transcript with you.')}
        </section>
      )}
      <section className="card">
        <h2>Reading</h2>
        <Choice label="Size" help="Makes everything bigger or smaller on this device."><ZoomPicker compact /></Choice>
        {pick('font', 'Font', 'Used for everything, headings too.', [['off', 'Alexandria’s own'], ['hyperlegible', 'Atkinson Hyperlegible'], ['dyslexic', 'OpenDyslexic'], ['system', 'This device’s own']])}
        {pick('spacing', 'Space between letters and lines', 'More room makes long text easier to follow.', [['off', 'Usual'], ['some', 'Some more'], ['lots', 'A lot more']])}
        <p className="a11y-sample read">The ferry leaves at dawn. Roll 1d8 + 3; on an 11 or 17, the lantern (Il1, O0) stays lit.</p>
      </section>
      <section className="card">
        <h2>Colours</h2>
        {pick('contrast', 'High contrast', 'Strong text on a plain background.', [['off', 'Off'], ['dark', 'On black'], ['light', 'On white']])}
        {pick('colours', 'Colour-blind colours', 'Changes the colours for good, bad and your turn.', [['off', 'Usual'], ['redgreen', 'Red and green look alike'], ['blueyellow', 'Blue and yellow look alike']])}
        {flip('marks', 'Shapes as well as colours', 'A tick, triangle or stripes next to anything that is only told by colour.')}
        <div className="row" aria-hidden="true"><span className="chip green">Good</span><span className="chip red">Bad</span><span className="chip gold">Your turn</span><span className="chip teal">Info</span></div>
      </section>
      <section className="card">
        <h2>Moving and tapping</h2>
        {flip('still', 'Stop movement', 'No sliding, pulsing or spinning.')}
        {flip('targets', 'Bigger buttons', 'Buttons, boxes and switches at least 48 pixels high.')}
        {flip('outlines', 'Clear links and keyboard focus', 'Links are underlined, and a thick frame shows where the keyboard is.')}
        {pick('hand', 'One hand', 'Puts the round buttons on that side and opens dialogs at the bottom of a phone.', [['off', 'Off'], ['left', 'Left hand'], ['right', 'Right hand']])}
      </section>
      <section className="card">
        <h2>Listening</h2>
        {flip('readAloud', 'Read aloud button', canSpeak() ? 'A round button that reads the page, or the words you selected, in this device’s voice.' : 'This browser has no voice to read with, so the button stays hidden here.')}
        {pick('announce', 'Tell me about rolls and turns', 'New rolls in the table chat, and whose turn it is.', [['off', 'Off'], ['reader', 'Through my screen reader'], ['speak', 'Out loud']])}
        {(p.readAloud || p.announce === 'speak') && (
          <Choice label="Voice speed" help="1 is the usual speed.">
            <span className="row"><input type="range" min={0.5} max={2} step={0.1} value={p.rate} aria-label="Voice speed" onChange={(e) => void save({ rate: Number(e.target.value) })} /><output>{p.rate}</output>
              <button type="button" className="btn small" disabled={!canSpeak()} onClick={() => say('Roll for initiative.')}>Try it</button></span>
          </Choice>
        )}
      </section>
      {!isGM && (
        <section className="card">
          <h2>More time</h2>
          <p className="muted">Some prompts have a countdown. Ask your GM for longer; only the GM sees this, and it counts for you alone.</p>
          <Choice label={`You have ${TIMES(t.factor)}`} help={t.asked ? `You asked for ${TIMES(t.asked)}. Waiting for your GM.` : 'Pick more, and your GM is asked. Less needs no answer.'}>
            <select className="input" aria-label="Time on timed prompts" value={String(t.asked ?? t.factor)} disabled={act.busy} data-testid="a11y-time"
              onChange={(e) => { const factor = Number(e.target.value); void time(() => w.call<State>('POST', '/accessibility/time', { factor })); }}>
              {[1, 1.5, 2, 3].map((f) => <option key={f} value={f}>{f === 1 ? 'The usual time' : `${f} times as long`}</option>)}
            </select>
          </Choice>
        </section>
      )}
      {isGM && (
        <section className="card">
          <h2>More time for players</h2>
          <p className="muted">How long each player gets on quick events and timed encounter steps. Their other choices on this page are private.</p>
          {st.data.players?.length ? st.data.players.map((x) => (
            <Choice key={x.accountId} label={nameOf(x.accountId)} help={x.asked ? `Asks for ${TIMES(x.asked)}` : 'No request'}>
              <span className="row">
                {x.asked && <button type="button" className="btn primary" disabled={act.busy} onClick={() => void time(() => w.call<State>('PUT', `/accessibility/time/${x.accountId}`, { factor: x.asked }))}>Allow</button>}
                {x.asked && <button type="button" className="btn" disabled={act.busy} onClick={() => void time(() => w.call<State>('PUT', `/accessibility/time/${x.accountId}`, { factor: x.factor }))}>Keep as it is</button>}
                <select className="input" style={{ width: 'auto' }} aria-label={`Time for ${nameOf(x.accountId)}`} value={String(x.factor)} disabled={act.busy}
                  onChange={(e) => { const factor = Number(e.target.value); void time(() => w.call<State>('PUT', `/accessibility/time/${x.accountId}`, { factor })); }}>
                  {[1, 1.5, 2, 3].map((f) => <option key={f} value={f}>{f === 1 ? 'Usual' : `${f} times`}</option>)}
                </select>
              </span>
            </Choice>
          )) : <Empty>No players in this world yet.</Empty>}
        </section>
      )}
      <details className="small muted">
        <summary>Fonts and their licences</summary>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{`${hyperlegible}\n\n${dyslexic}`}</pre>
      </details>
      <div className="row end"><button type="button" className="btn" disabled={act.busy} onClick={() => void save({ ...DEFAULTS })} data-testid="a11y-reset">Put everything back</button></div>
    </div>
  );
}

/** On every page: keeps the look in step with the account, the Read aloud button, and news of rolls and turns. */
function Helper() {
  const { w, isGM, info } = useWorld();
  const p = usePrefs();
  const st = useLoad<State>(() => w.call('GET', '/accessibility'), [w], ['accessibility']);
  useEffect(() => { if (st.data) setLook(st.data.prefs); }, [st.data]);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => onSpeaking(setSpeaking), []);
  useEffect(() => stop, []);
  if (info.role === 'guest') return null;
  return (
    <>
      {p.readAloud && canSpeak() && (
        <DockButton order={3} icon={speaking ? 'fa-stop' : 'fa-volume-high'} label={speaking ? 'Stop reading' : 'Read this page aloud'} active={speaking} testId="dock-read-aloud"
          onClick={() => (speaking ? stop() : say(pageText()))} />
      )}
      {p.announce !== 'off' && <News out={p.announce} isGM={isGM} />}
    </>
  );
}

function News({ out, isGM }: { out: 'reader' | 'speak'; isGM: boolean }) {
  const { w, on, me, nameOf } = useWorld();
  const [text, setText] = useState('');
  const turn = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    const tell = (t: string) => { if (!live) return; if (out === 'speak') say(t, true); else setText((cur) => (cur === t ? `${t}\u00a0` : t)); };
    // The glance names whose turn it is only as far as this person may know (a hidden foe stays unnamed).
    const look = async (first: boolean) => {
      const c = (await w.call<any>('GET', '/glance').catch(() => null))?.combat;
      if (!c || !live) return;
      const now = !c.active ? '' : `${c.round}|${c.myTurn ? 'me' : c.turnName ?? ''}`;
      const was = turn.current;
      turn.current = now;
      if (first || now === was) return;
      if (!now) tell('The fight is over.');
      else if (c.myTurn && !isGM) tell('It is your turn.');
      else if (c.turnName) tell(`${c.turnName}’s turn.`);
    };
    void look(true);
    const off = on(['combat', 'chat'], (e) => {
      if (e.type === 'combat') { void look(false); return; }
      const m = (e.data as any)?.message;
      if ((e.data as any)?.type !== 'new' || !m?.roll || m.hidden || m.deleted) return;
      tell(`${m.authorId === me ? 'You' : nameOf(m.authorId)} rolled ${m.roll.total}${m.roll.note ? `, ${m.roll.note}` : ''}.`);
    });
    return () => { live = false; off(); };
  }, [w, on, me, nameOf, out, isGM]);
  return <div className="sr-only" role="status" aria-live="polite" data-testid="a11y-news">{text}</div>;
}

const feature: WebFeature = {
  id: 'accessibility',
  gmRoutes: [{ path: 'accessibility', element: <AccessibilityPage /> }],
  playerRoutes: [{ path: 'accessibility', element: <AccessibilityPage /> }, { path: 'focus', element: <FocusPage /> }],
  gmNav: [{ to: 'accessibility' }],
  playerNav: [{ to: 'focus', label: 'Focus view', icon: 'fa-bullseye' }, { to: 'accessibility', label: 'Accessibility', icon: 'fa-universal-access' }],
  overlay: Helper,
};

export default feature;
