// GM: Audio setup. Turn on any number of mics, name them, set each one's
// mode, players' transcript, aside and hold key; start and stop the session.
import { useEffect, useRef, useState } from 'react';
import { PageHead, ErrorBox, Field, Switch, Loading, useAction, useToast } from '../../ui/index.tsx';
import { useWorld, useLoad } from '../../lib/world.tsx';
import { engine, healMic, useEngine, type MicSetting, type Mode } from './engine.ts';
import { KeyButton, Meter, MODE_LABELS, useAttach, useInputs } from './shared.tsx';
import { STT_MODE_LABELS, sttCapability, sttLine, useDeviceStt, type SttMode } from './stt.ts';
import { DeviceSttNote, SttChoicePicker } from './SttStatus.tsx';
import { BannedList } from './BannedList.tsx';

const MODES: Mode[] = ['always', 'hold-to-talk', 'hold-to-mute', 'off'];

export default function AudioSetup() {
  useAttach();
  const { w, info } = useWorld();
  const st = useEngine();
  const status = useLoad(() => w.call<any>('GET', '/audio/status'), [w], ['recording']);
  // The last session waits for its recap: recording goes on with that session as its next part.
  const chat = useLoad(() => w.call<any>('GET', '/sessionchat/current'), [w], ['chat-session', 'recording', 'session-closing']);
  const waiting: { title: string; nextPart: number } | null = chat.data?.waiting ?? null;
  const consents = useLoad(() => w.call<any[]>('GET', '/audio/consents'), [w], ['recording']);
  const mics = useLoad(() => w.call<any[]>('GET', '/audio/mics'), [w], []);
  const stt = useDeviceStt();
  const [sttMode, setSttMode] = useState<SttMode>('server');
  const [gpu, setGpu] = useState<boolean | null>(null);
  useEffect(() => { void sttCapability().then((c) => setGpu(c.webgpu)); }, []);
  const { inputs, labelled, error: devError, reload } = useInputs();
  const [settings, setSettings] = useState<MicSetting[]>(() => engine.loadMics());
  const [asideKey, setAsideKey] = useState(() => engine.loadAsideKey());
  const [name, setName] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [days, setDays] = useState<string>('');
  const [hintOn, setHintOn] = useState(true);
  const [refine, setRefine] = useState(false);
  const [nameFix, setNameFix] = useState(true);
  const [voiceGate, setVoiceGate] = useState(true);
  const [voices, setVoices] = useState(false);
  const { busy, error, run } = useAction();
  const { toast, toastNode } = useToast();
  const textRef = useRef(false);

  useEffect(() => { if (status.data && !textRef.current) { textRef.current = true; setText(status.data.consent.text); setDays(status.data.retentionDays === null ? '' : String(status.data.retentionDays)); setHintOn(status.data.transcription?.hint !== 'off'); setRefine(status.data.transcription?.refine === 'on'); setNameFix(status.data.transcription?.nameFix !== 'off'); setVoiceGate(status.data.transcription?.voiceGate !== 'off'); setVoices(status.data.transcription?.voices === 'on'); setSttMode(status.data.transcription?.stt ?? 'server'); } }, [status.data]);
  // The aside key is read by the engine; load it once the world is attached.
  useEffect(() => { setSettings(engine.loadMics()); setAsideKey(engine.loadAsideKey()); }, [info.id]);

  // A saved microphone whose id the browser has changed is matched again by its name.
  useEffect(() => {
    if (!labelled || !inputs.length) return;
    let changed = false;
    const next = settings.map((s) => {
      const h = healMic(s, inputs);
      if (h !== s) changed = true;
      return h;
    });
    if (changed) { setSettings(next); engine.saveMics(next); }
  }, [inputs, labelled]); // eslint-disable-line react-hooks/exhaustive-deps

  const recording = !!status.data?.recording;
  // While recording, each mic's speech to text (where it runs and how fast) is refreshed every few seconds.
  const reloadMics = useRef(mics.reload);
  reloadMics.current = mics.reload;
  useEffect(() => { if (!recording) return; const t = setInterval(() => void reloadMics.current(), 5000); return () => clearInterval(t); }, [recording]);
  const setFor = (deviceId: string): MicSetting => settings.find((s) => s.deviceId === deviceId) ?? { deviceId, label: inputs.find((i) => i.deviceId === deviceId)?.label ?? 'Microphone', deviceLabel: inputs.find((i) => i.deviceId === deviceId)?.label, enabled: false, mode: 'always', playersTranscript: true, aside: false, key: '' };

  // What the server holds wins (Active mode can change it), then this computer's choice, then the default: always-on is a room mic.
  const roomOf = (s: MicSetting): boolean => { const m = (mics.data ?? []).find((x) => x.id === s.serverId); return m ? !!m.room : s.room ?? (s.mode === 'always' && !s.aside); };

  async function update(deviceId: string, patch: Partial<MicSetting>) {
    const next = { ...setFor(deviceId), ...patch };
    // Settings saved before the device name was kept get it now, so a renamed mic can still be found again.
    if (!next.deviceLabel) next.deviceLabel = inputs.find((i) => i.deviceId === deviceId)?.label;
    const list = [...settings.filter((s) => s.deviceId !== deviceId), next];
    setSettings(list);
    engine.saveMics(list);
    if (next.enabled) {
      await run(async () => {
        const reg = await engine.register(next);
        const l2 = [...list.filter((s) => s.deviceId !== deviceId), reg];
        setSettings(l2);
        engine.saveMics(l2);
        await mics.reload();
      });
    }
  }

  async function start() {
    await run(async () => {
      // Make sure every enabled mic is registered, then start the session.
      const l = await Promise.all(settings.map((s) => (s.enabled ? engine.register(s) : Promise.resolve(s))));
      setSettings(l); engine.saveMics(l);
      if (!l.some((s) => s.enabled && s.mode !== 'off')) throw new Error('Turn on at least one microphone first.');
      await w.call('POST', '/audio/sessions', { name: name.trim() || undefined, continue: waiting ? true : undefined });
      await engine.refresh();
      await status.reload();
    });
  }
  async function stop() {
    await run(async () => {
      await engine.stopAll();
      if (status.data?.session) await w.call('POST', `/audio/sessions/${status.data.session.id}/stop`);
      await status.reload();
    });
  }
  async function saveStt(m: SttMode) {
    setSttMode(m);
    await run(async () => { await w.updateSettings({ speechToText: m }); toast('Saved'); });
  }
  async function saveWorld() {
    await run(async () => {
      const patch: Record<string, unknown> = { recordingConsentText: text ?? '' };
      patch.audioRetentionDays = days.trim() === '' ? null : Number(days);
      patch.transcriptHint = hintOn ? 'on' : 'off';
      patch.transcriptRefine = refine ? 'on' : 'off';
      patch.transcriptNameFix = nameFix ? 'on' : 'off';
      patch.transcriptVoiceGate = voiceGate ? 'on' : 'off';
      patch.transcriptVoices = voices ? 'on' : 'off';
      await w.updateSettings(patch);
      toast('Saved');
    });
  }

  return (
    <div className="page">
      <PageHead title="Microphones" lead="Choose this computer’s mics. Hold keys work while this tab is focused." />
      <ErrorBox error={error ?? status.error ?? devError} />

      <section className="card gold">
        <div className="card-head">
          <h2>{recording ? <><span className="au-rec-dot" /> Recording: {status.data.session.name}</> : 'Session'}</h2>
          {recording
            ? <button type="button" className="btn danger" disabled={busy} onClick={() => void stop()}>Stop recording</button>
            : <button type="button" className="btn primary" disabled={busy} onClick={() => void start()}>● {waiting ? `Record part ${waiting.nextPart}` : 'Start recording'}</button>}
        </div>
        {!recording && waiting && <p className="small" role="status">The recap of <strong>{waiting.title}</strong> is waiting for you. Recording now carries on with that session; approve its recap first to start a new one.</p>}
        {!recording && <Field label="Session name (optional)"><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Session 12: the lighthouse" /></Field>}
        <p className="small muted">While recording, every player and every screen sees a Recording sign. Players who have not agreed are asked first, and their mic stays off until they do.</p>
        {recording && <p className="small muted">Mic changes apply the next time you start a session.</p>}
        {st.error && <p className="small" style={{ color: 'var(--danger-text)' }}>{st.error}</p>}
      </section>

      <section className="stack">
        <div className="row between">
          <h2>Microphones on this computer</h2>
          <button type="button" className="btn small" onClick={() => void reload(true)}>{labelled ? 'Refresh the list' : 'Allow the microphone and list devices'}</button>
        </div>
        {!inputs.length && <p className="muted">{devError ?? 'No microphones found yet. Press the button above to let the browser show them.'}</p>}
        {inputs.map((inp) => {
          const s = setFor(inp.deviceId);
          const ms = s.serverId ? st.mics[s.serverId] : undefined;
          return (
            <article key={inp.deviceId} className={`card au-mic${s.enabled ? ' on' : ''}`}>
              <div className="card-head">
                <div className="stack tight"><strong>{inp.label}</strong>{ms?.error && <span className="tiny" style={{ color: 'var(--danger-text)' }}>{ms.error}</span>}</div>
                <label className="row" style={{ gap: 8 }}><span className="small">Use this mic</span><Switch checked={s.enabled} onChange={(v) => void update(inp.deviceId, { enabled: v })} label={`Use ${inp.label}`} /></label>
              </div>
              {s.enabled && (
                <div className="au-grid">
                  <Field label="Name"><input value={s.label === inp.label ? '' : s.label} placeholder={inp.label} maxLength={60} onChange={(e) => setSettings((l) => [...l.filter((x) => x.deviceId !== inp.deviceId), { ...s, label: e.target.value }])} onBlur={(e) => void update(inp.deviceId, { label: e.target.value.trim() || inp.label })} /></Field>
                  <Field label="Mode"><select value={s.mode} onChange={(e) => void update(inp.deviceId, { mode: e.target.value as Mode })}>{MODES.map((m) => <option key={m} value={m}>{MODE_LABELS[m]}</option>)}</select></Field>
                  <div className="field"><span className="label">Players' transcript</span><label className="row" style={{ gap: 8 }}><Switch checked={s.playersTranscript} onChange={(v) => void update(inp.deviceId, { playersTranscript: v })} label="Show this mic in the players' transcript" /><span className="tiny">{s.playersTranscript ? 'Players see it' : 'GM only'}</span></label></div>
                  <Field label="Who it hears"><select value={roomOf(s) ? 'room' : 'me'} onChange={(e) => void update(inp.deviceId, { room: e.target.value === 'room' })} title="Active mode and the wake word only read your own voice: a mic that hears the whole table cannot tell who spoke"><option value="me">Just me (my own mic)</option><option value="room">The whole table (room mic)</option></select></Field>
                  <div className="field"><span className="label">GM aside mic</span><label className="row" style={{ gap: 8 }}><Switch checked={s.aside} onChange={(v) => void update(inp.deviceId, { aside: v })} label="Treat this mic as an aside" /><span className="tiny">{s.aside ? 'Keeps every mic out of the players’ view while in use' : 'Off'}</span></label></div>
                  <div className="field"><span className="label">Hold key</span><KeyButton value={s.key} onChange={(k) => void update(inp.deviceId, { key: k })} /></div>
                  <div className="field"><span className="label">Signal</span>{ms?.recording ? <><Meter level={ms.level} /><span className="tiny faint">{ms.sent} sent{ms.failed ? `, ${ms.failed} failed` : ''}</span></> : <span className="tiny faint">Not recording</span>}</div>
                </div>
              )}
              {s.enabled && s.mode === 'hold-to-talk' && <p className="tiny muted">Hold to talk: this mic only counts while its key is held. A GM-only mic used this way is also an aside for every other mic.</p>}
            </article>
          );
        })}
      </section>

      <section className="card stack" aria-label="Speech to text">
        <h2 style={{ margin: 0 }}>Speech to text</h2>
        <p className="small muted" style={{ margin: 0 }}>Where the audio is turned into text. On a device, each phone or laptop turns its own mic into text in the browser (Whisper on a graphics card, Moonshine on a processor), so the server does not have to transcribe every mic at once. Each person can pick their own device's engine, or hand theirs to the server, on My microphone. Whatever a device cannot do in time, the server transcribes, so nothing is missed. After the session every mic is synced into one final transcript.</p>
        <div className="row wrap" role="radiogroup" aria-label="Where speech to text runs" style={{ gap: 6 }}>
          {(['server', 'device', 'auto'] as SttMode[]).map((m) => (
            <label key={m} className={`btn small${sttMode === m ? ' primary' : ''}`} style={{ cursor: 'pointer' }}>
              <input type="radio" name="stt-mode" value={m} checked={sttMode === m} disabled={busy} onChange={() => void saveStt(m)} style={{ marginRight: 6 }} />{STT_MODE_LABELS[m]}
            </label>
          ))}
        </div>
        <p className="tiny muted" style={{ margin: 0 }}>
          {sttMode === 'server' ? 'The server’s audio model transcribes every mic.' : sttMode === 'device' ? 'Every recording device transcribes its own mic: the graphics card when it has one, else the processor (a slow device hands chunks to the server).' : 'Devices with a usable graphics card transcribe their own mic, and so does anyone who picks their processor; the rest are done by the server.'}
          {' '}Devices pick up a change when they next start recording.
        </p>
        <p className="tiny" style={{ margin: 0 }}>This computer: {gpu === null ? 'checking…' : gpu ? 'has a graphics card the browser can use (WebGPU).' : 'no usable graphics card found (its processor can still do it).'}</p>
        {sttMode !== 'server' && <SttChoicePicker mode={sttMode} gpu={gpu} />}
        <DeviceSttNote view={stt} />
      </section>

      <section className="card">
        <h2>GM aside key</h2>
        <p className="small muted">Hold it while you say something the players must not read. Everything every mic hears in that time stays in your transcript only.</p>
        <KeyButton value={asideKey} onChange={(k) => { setAsideKey(k); engine.saveAsideKey(k); }} />
        {engine.asideHeld && <span className="au-rec-dot" />}
      </section>

      <BannedList />

      <section className="card">
        <h2>Consent and keeping audio</h2>
        {text === null ? <Loading /> : (
          <>
            <Field label="What players are asked to agree to"><textarea value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} /></Field>
            <Field label="Keep session audio for (days)" help="The default for each session; set it per session on Recordings. Blank keeps it forever. Transcripts always stay."><input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} placeholder="30" /></Field>
            <div className="field"><span className="label">Name hints for the speech model</span><label className="row" style={{ gap: 8 }}><Switch checked={hintOn} onChange={setHintOn} label="Send a short list of names the players can read to the speech model" /><span className="tiny">{hintOn ? 'Player and character names, dice words' : 'Off: the model hears no hint (try this if names come out wrong in odd places)'}</span></label></div>
            <div className="field"><span className="label">Fix misheard names</span><label className="row" style={{ gap: 8 }}><Switch checked={nameFix} onChange={setNameFix} label="Put back names the speech model spelled wrong, by how they sound" /><span className="tiny">{nameFix ? 'Checks every name the players can read ("Ancelm" becomes "Anselm"); everyday words are never changed' : 'Off: names stay as the model wrote them'}</span></label></div>
            <div className="field"><span className="label">Skip chunks with no voice</span><label className="row" style={{ gap: 8 }}><Switch checked={voiceGate} onChange={setVoiceGate} label="Do not send chunks that only have room noise in them to the speech model" /><span className="tiny">{voiceGate ? 'Saves the speech model\u2019s time and stops it making text up from noise. The audio is still kept' : 'Off: every chunk is transcribed (try this if quiet speakers go missing)'}</span></label></div>
            <div className="field"><span className="label">Tell voices apart on the table mic</span><label className="row" style={{ gap: 8 }}><Switch checked={voices} onChange={setVoices} label="Split the table mic's lines by voice: Voice 1 to 9, or Unknown" /><span className="tiny">{voices ? 'Each device also sends a voice print (numbers, not sound; about 26 MB model, downloaded once). Lines only the table mic heard show Voice 1 to 9 for this session, or Unknown when unclear. People with their own mic keep their name' : 'Off: lines only the table mic heard show as Table'}</span></label></div>
            <div className="field"><span className="label">Listen again after the session</span><label className="row" style={{ gap: 8 }}><Switch checked={refine} onChange={setRefine} label="Re-transcribe the kept audio in long windows when the audio model has a refine model" /><span className="tiny">{refine ? 'Needs a refineModel on the audio job (Admin → Models)' : 'Off'}</span></label></div>
            <div className="row"><button type="button" className="btn primary" disabled={busy} onClick={() => void saveWorld()}>Save</button></div>
          </>
        )}
        <h3>Who has agreed</h3>
        {(consents.data ?? []).length === 0 ? <p className="small muted">No players yet.</p> : (
          <ul className="au-list">{(consents.data ?? []).map((p) => <li key={p.accountId}><span>{p.character || p.name}</span><span className={p.agreed ? 'tiny ok' : 'tiny faint'}>{p.agreed ? 'Agreed' : 'Not yet'}</span></li>)}</ul>
        )}
      </section>

      <section className="card">
        <h2>Mics in this world</h2>
        <ul className="au-list">{(mics.data ?? []).map((m) => {
          const line = sttLine(m.stt);
          return (
            <li key={m.id} className="au-mic-row">
              <span>{m.label} <span className="tiny faint">({m.owner})</span></span>
              <span className="tiny faint">{MODE_LABELS[m.mode as Mode]}{m.playersTranscript ? '' : ' · GM only'}{m.aside ? ' · aside' : ''}{m.room ? ' · room mic' : ''}</span>
              {line.text && <span className={`tiny au-stt ${line.where}`} data-stt={line.where}><i className={`fa-solid ${line.where === 'device' ? 'fa-microchip' : line.where === 'loading' ? 'fa-spinner' : 'fa-server'}`} aria-hidden="true" /> {line.text}</span>}
            </li>
          );
        })}</ul>
        <div className="row"><button type="button" className="btn small" onClick={() => void run(async () => { const r = await w.call<any>('POST', '/audio/retry'); toast(`${r.transcribed} transcribed, ${r.pending} still waiting`); })}>Transcribe audio that was waiting for the model</button></div>
      </section>
      {toastNode}
    </div>
  );
}
