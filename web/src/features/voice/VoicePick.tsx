// A voice dropdown with a test phrase: the Models page (Voice job) and each player's Squire settings use it. The list
// comes from whatever provider runs the voice model (Kokoro or Argos, OpenAI, OpenRouter, ElevenLabs, any server that
// lists its voices); when a provider lists none, a voice name can be typed instead.
import { useState } from 'react';
import { playVoice, stopSpeaking, type VoiceList } from '../agent/aloud.tsx';

const FROM: Record<VoiceList['from'], string> = {
  server: 'Listed by the voice server.',
  openrouter: 'Listed by OpenRouter for this model.',
  elevenlabs: 'Your ElevenLabs voices.',
  openai: "OpenAI's built-in voices.",
  none: '',
};

export default function VoicePick({ list, value, onChange, label, defaultLabel, test, phrase = true, testId, inputClass }: {
  list: VoiceList | null;
  value: string;
  onChange: (v: string) => void;
  label: string;
  /** The empty choice, e.g. "World default (af_heart)". Leave out to make a voice required. */
  defaultLabel?: string;
  /** Plays the test phrase: { url, token, body(voice, text) }. */
  test?: { url: string; token: string | null | undefined; body: (voice: string, text: string) => unknown };
  /** Show the test phrase box (the Squire's test says its own line). */
  phrase?: boolean;
  testId?: string;
  /** Class for the dropdown and boxes, to match the form around them (e.g. "input"). */
  inputClass?: string;
}) {
  const [text, setText] = useState('Greetings, travellers. The tavern door creaks open.');
  const [note, setNote] = useState('');
  const [playing, setPlaying] = useState(false);
  const voices = list?.voices ?? [];
  const known = !value || voices.some((v) => v.id === value);
  const play = async () => {
    if (!test) return;
    setPlaying(true); setNote('');
    const err = await playVoice(test.url, test.token, test.body(value, text));
    setPlaying(false);
    setNote(err ?? '');
  };
  return (
    <div className="stack tight" data-testid={testId}>
      {voices.length > 0 ? (
        <select className={inputClass} value={known ? value : '__typed'} onChange={(e) => onChange(e.target.value === '__typed' ? value : e.target.value)} aria-label={label}>
          {defaultLabel !== undefined && <option value="">{defaultLabel}</option>}
          {!known && <option value="__typed">{value}</option>}
          {voices.map((v) => <option key={v.id} value={v.id}>{v.name === v.id ? v.id : `${v.name} (${v.id.length > 14 ? `${v.id.slice(0, 8)}…` : v.id})`}</option>)}
        </select>
      ) : (
        <input className={inputClass} value={value} onChange={(e) => onChange(e.target.value)} maxLength={100} placeholder={list?.current || 'voice name'} aria-label={label} />
      )}
      <p className="tiny muted" style={{ margin: 0 }}>{list ? (list.note ?? `${FROM[list.from]} ${voices.length} voice${voices.length === 1 ? '' : 's'}.`) : 'Loading voices…'}</p>
      {test && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {phrase && <input className={inputClass} style={{ flex: '1 1 200px' }} value={text} onChange={(e) => setText(e.target.value)} maxLength={300} aria-label="Test phrase" />}
          {playing
            ? <button type="button" className="btn small" onClick={() => { stopSpeaking(); setPlaying(false); }}><i className="fa-solid fa-stop" aria-hidden="true" /> Stop</button>
            : <button type="button" className="btn small" onClick={play} data-testid={testId ? `${testId}-play` : undefined}><i className="fa-solid fa-play" aria-hidden="true" /> Hear it</button>}
        </div>
      )}
      {note && <p className="error small" role="alert" style={{ margin: 0 }}>{note}</p>}
    </div>
  );
}
