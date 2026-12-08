// What this device's own speech to text is doing, for the GM's setup page and the player's mic page.
import { useEffect, useState } from 'react';
import { Switch } from '../../ui/index.tsx';
import { deviceStt, nativeInfo, STT_CHOICE_LABELS, type NativeInfo, type SttChoice, type SttMode, type SttView } from './stt.ts';

const speed = (rtf: number | null) => (rtf === null ? '' : rtf <= 0 ? '' : `${(1 / Math.max(0.01, rtf)).toFixed(rtf > 0.5 ? 1 : 0)}× faster than real time`);

/** A one-glance banner: transcribing on this device (and how fast), loading the model, or the server doing it. */
export function DeviceSttNote({ view: v, player }: { view: SttView; player?: boolean }) {
  if (v.mode === 'server' && v.state === 'off') return null;
  const engine = v.backend === 'native' ? 'app’s own engine (whisper.cpp)' : v.backend === 'webgpu' ? 'graphics card (WebGPU)' : v.backend === 'wasm' ? 'processor (WebAssembly)' : '';
  if (v.state === 'loading') {
    return (
      <div className="au-stt-note loading" role="status" aria-live="polite">
        <strong><i className="fa-solid fa-spinner fa-spin" aria-hidden="true" /> Getting ready to transcribe on this device</strong>
        <span className="tiny">Loading {v.model} for the {engine}{v.progress !== null ? ` · ${Math.round(v.progress * 100)}%` : ''}. The server transcribes {player ? 'your' : 'this'} mic until it is ready.</span>
        {v.progress !== null && <div className="au-meter" role="progressbar" aria-label="Model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v.progress * 100)}><div style={{ width: `${Math.round(v.progress * 100)}%` }} /></div>}
      </div>
    );
  }
  if (v.state === 'ready' || v.state === 'running' || v.state === 'behind') {
    return (
      <div className={`au-stt-note on${v.state === 'behind' ? ' behind' : ''}`} role="status" aria-live="polite" data-stt-state={v.state}>
        <strong><i className="fa-solid fa-microchip" aria-hidden="true" /> Transcribing on this device</strong>
        <span className="tiny">{v.model} on the {engine}{v.rtf !== null ? ` · ${speed(v.rtf)}` : ''}{v.done ? ` · ${v.done} chunk${v.done === 1 ? '' : 's'} done` : ''}{v.handed ? ` · ${v.handed} handed to the server` : ''}</span>
        {v.state === 'behind' && <span className="tiny">This device is falling behind, so the server is helping. Nothing is lost.</span>}
      </div>
    );
  }
  if (v.state === 'off' && !v.note) return null;
  return (
    <div className="au-stt-note server" role="status" data-stt-state={v.state}>
      <strong><i className="fa-solid fa-server" aria-hidden="true" /> The server transcribes {player ? 'your' : 'this computer’s'} mic</strong>
      {v.note && <span className="tiny">{v.note}</span>}
    </div>
  );
}

/**
 * Where this device's own mic is turned into text: automatic (the GM's mode decides), the graphics card, the processor,
 * or the server. Kept on this device. A session that is recording switches at once. Whichever is picked, every mic
 * still ends up in the one merged transcript.
 */
export function SttChoicePicker({ mode, gpu, player }: { mode: SttMode; gpu: boolean | null; player?: boolean }) {
  const [choice, setChoice] = useState<SttChoice>(() => deviceStt.choice);
  const [liveWords, setLiveWords] = useState(() => deviceStt.liveWords);
  const [native, setNative] = useState<NativeInfo | null>(null);
  useEffect(() => { void nativeInfo().then(setNative); }, []);
  const help: Record<SttChoice, string> = native ? {
    auto: native.gpu ? 'This app’s own engine (whisper.cpp) on the graphics card' : `This app’s own engine (whisper.cpp) on ${native.threads} processor threads: the best words of all the engines we tried`,
    gpu: native.gpu ? 'This app’s own engine (whisper.cpp) on the graphics card' : gpu ? 'Whisper on the graphics card through the browser engine' : 'No graphics card found: this app’s own engine uses the processor',
    cpu: `This app’s own engine (whisper.cpp) on ${native.threads} processor threads`,
    off: `The server turns ${player ? 'your' : 'this'} mic into text. Nothing runs here`,
  } : {
    auto: mode === 'auto' ? 'The graphics card when this device has one the browser can use, else the server' : 'The graphics card when there is one, else the processor',
    gpu: gpu === false ? 'No graphics card the browser can use was found here: the server will do it' : 'Whisper on the graphics card: the best words, light on the processor',
    cpu: 'Moonshine on the processor: made for processors, several times faster there than Whisper. Uses battery on a phone',
    off: `The server turns ${player ? 'your' : 'this'} mic into text. Nothing runs here`,
  };
  return (
    <div className="field" role="radiogroup" aria-label="Where this device's mic is turned into text">
      <span className="label">Turn {player ? 'my' : 'this computer’s'} mic into text with</span>
      <div className="au-choice">
        {(['auto', 'gpu', 'cpu', 'off'] as SttChoice[]).map((c) => (
          <label key={c} className={`au-choice-opt${choice === c ? ' on' : ''}`}>
            <input type="radio" name="alx-stt-choice" checked={choice === c} onChange={() => { setChoice(c); void deviceStt.setChoice(c); }} />
            <span><strong>{STT_CHOICE_LABELS[c]}</strong><span className="tiny faint">{help[c]}</span></span>
          </label>
        ))}
      </div>
      {choice !== 'off' && (
        <label className="row" style={{ gap: 10, marginTop: 10, flexWrap: 'nowrap', alignItems: 'center' }}>
          <Switch checked={liveWords} onChange={(v) => { setLiveWords(v); deviceStt.setLiveWords(v); }} label="Show my words as I say them" />
          <span className="small">Show {player ? 'my' : 'this mic’s'} words as {player ? 'I say' : 'they are said'} them <span className="tiny faint">(on this device only, before the line comes in)</span></span>
        </label>
      )}
    </div>
  );
}
