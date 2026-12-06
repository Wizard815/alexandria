// Voice profiles (librarian features/audio/voices.ts): "My voice" for everyone, and the GM's switch and list.
import { useState } from 'react';
import { ErrorBox, Switch, useAction } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { decode16k } from './stt.ts';
import { voicePrints } from './voice.ts';

/** Read aloud while the device listens: plain words with most of the sounds of English in them. */
export const TEACH_TEXT = 'The quick brown fox jumps over the lazy dog. I am rolling for initiative now, and I hope it is a high number. My character keeps a small notebook of every town we visit.';
const TEACH_MS = 12_000;

async function record(ms: number, deviceId?: string): Promise<Float32Array> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
  try {
    const rec = new MediaRecorder(stream);
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const done = new Promise<void>((r) => { rec.onstop = () => r(); });
    rec.start();
    await new Promise((r) => setTimeout(r, ms));
    rec.stop();
    await done;
    return await decode16k(new Blob(parts, { type: rec.mimeType || 'audio/webm' }));
  } finally { for (const t of stream.getTracks()) t.stop(); }
}

/** Everyone's own card: how much of their voice the table knows, teach it, or forget it. */
export function MyVoice({ deviceId, gm }: { deviceId?: string; gm?: boolean }) {
  const { w } = useWorld();
  const me = useLoad(() => w.call<any>('GET', '/audio/voices/me'), [w], ['recording']);
  const { busy, error, run } = useAction();
  const [step, setStep] = useState<'' | 'listening' | 'reading'>('');
  if (!me.data?.on) return null;
  const p = me.data.profile;
  async function teach() {
    await run(async () => {
      const a = await w.call<any>('GET', '/audio/stt/assets');
      if (!a?.voices || !a?.assets) throw new Error('This server cannot read voices yet');
      voicePrints.configure(a.voices, a.assets);
      setStep('listening');
      const audio = await record(TEACH_MS, deviceId);
      setStep('reading');
      const prints = await voicePrints.prints(audio);
      if (prints.length < 3) throw new Error('That was too quiet to learn from. Try again a little closer to the mic');
      await w.call('POST', '/audio/voices/me', { prints: prints.map((x) => x.e) });
      await me.reload();
    }).finally(() => setStep(''));
  }
  return (
    <section className="card stack" aria-label="My voice">
      <h2 style={{ margin: 0 }}>My voice</h2>
      <p className="small muted" style={{ margin: 0 }}>
        {gm ? 'Lines the table mic hears are given to whoever’s voice they are. Teach yours so your lines are yours.' : 'Lines a shared mic hears are given to whoever’s voice they are.'}
        {' '}Your profile is a list of numbers, not a recording, and only works in this world. {p ? `Known from ${p.taught ? 'your reading and ' : ''}${Math.round(p.n * 1.5)} s of speech.` : 'Not known yet: it learns from your own mic as you play, or teach it now.'}
      </p>
      {step === 'listening' && <blockquote className="au-teach" aria-live="polite">{TEACH_TEXT}</blockquote>}
      <ErrorBox error={error} />
      <div className="row">
        <button type="button" className="btn small" disabled={busy} onClick={() => void teach()}>{step === 'listening' ? 'Listening… read the words above' : step === 'reading' ? 'Learning…' : 'Teach my voice (12 s)'}</button>
        {p && <button type="button" className="btn small ghost" disabled={busy} onClick={() => void run(async () => { await w.call('DELETE', '/audio/voices/me'); await me.reload(); })}>Forget my voice</button>}
      </div>
    </section>
  );
}

/** GM: turn voice profiles on or off, and see (or forget) everyone's. */
export function VoiceProfiles({ deviceId }: { deviceId?: string }) {
  const { w } = useWorld();
  const list = useLoad(() => w.call<any>('GET', '/audio/voices'), [w], ['recording']);
  const { busy, error, run } = useAction();
  const on = !!list.data?.on;
  return (
    <>
      <section className="card stack" aria-label="Voice profiles">
        <h2 style={{ margin: 0 }}>Voice profiles</h2>
        <div className="field"><label className="row" style={{ gap: 8 }}>
          <Switch checked={on} onChange={(v) => void run(async () => { await w.updateSettings({ transcriptVoices: v ? 'on' : 'off' }); await list.reload(); })} label="Tell people apart by their voice on shared mics" />
          <span className="tiny">{on ? 'Each device sends a voice print (numbers, not sound) with its text. A line only the table mic heard goes to the person it sounds like; one with two voices is cut where the voice changes. People with their own mic are learned as they play; anyone else uses Teach my voice' : 'Off: a line only the table mic heard is shown as Table'}</span>
        </label></div>
        <ErrorBox error={error} />
        {on && (
          (list.data?.voices ?? []).length === 0 ? <p className="small muted" style={{ margin: 0 }}>No voices known yet.</p> : (
            <ul className="au-list">{(list.data.voices as any[]).map((v) => (
              <li key={v.account}>
                <span>{v.name}</span>
                <span className="tiny faint">{Math.round(v.n * 1.5)} s{v.taught ? ' · taught' : ''}</span>
                <button type="button" className="btn small ghost" disabled={busy} onClick={() => void run(async () => { await w.call('DELETE', `/audio/voices/${encodeURIComponent(v.account)}`); await list.reload(); })}>Forget</button>
              </li>
            ))}</ul>
          )
        )}
      </section>
      {on && <MyVoice deviceId={deviceId} gm />}
    </>
  );
}
