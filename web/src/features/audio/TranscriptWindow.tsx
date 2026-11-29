// The transcript on its own on a see-through page, for the desktop app's overlay window: a frameless, always-on-top
// window in a corner of the screen, over Foundry, Roll20, a video call or anything else. Only the bubbles, the
// outlined words and the cards have a background; the rest of the window shows what is under it. Click an outlined
// word to keep its card open while the transcript goes on streaming. The desktop app can make the whole window
// let clicks through (menu, or Ctrl+Shift+O); in a browser tab this page is simply a plain transcript.
import { useEffect, useRef } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { TranscriptView, useRecordingSync, useTranscript } from './TranscriptView.tsx';
import './audio.css';

const COLOURS: Record<string, string> = { gold: '#D9B26A', teal: '#86CFC4', rose: '#E39AA6', sky: '#8FB8E8', slate: '#A8B0BF' };

function islandLook(): { colour: string; size: number; autoCards: boolean } {
  try {
    const p = JSON.parse(localStorage.getItem('alx.island.prefs') ?? '{}');
    return { colour: COLOURS[p.colour] ?? COLOURS.gold, size: Number(p.size) || 16, autoCards: p.autoCards !== false };
  } catch { return { colour: COLOURS.gold, size: 16, autoCards: true }; }
}

export default function TranscriptWindow() {
  const { info } = useWorld();
  useRecordingSync();
  const look = useRef(islandLook()).current;
  const t = useTranscript({ autoCards: look.autoCards });
  useEffect(() => {
    document.title = `Transcript · ${info?.name ?? 'Alexandria'}`;
    document.documentElement.classList.add('au-overlay-page');
    return () => document.documentElement.classList.remove('au-overlay-page');
  }, [info?.name]);
  if (info.role === 'guest') return null;
  return (
    <div className="t-fantasy au-overlay" style={{ ['--au-colour' as any]: look.colour, ['--au-size' as any]: `${look.size}px` }} data-testid="au-overlay">
      <TranscriptView t={t} head={(btn) => (
        // The desktop app lets this header move the frameless window.
        <div className="au-head" data-tauri-drag-region><strong data-tauri-drag-region>Transcript</strong>{t.st.recording && <span className="au-rec-dot" />}<span className="au-sp" data-tauri-drag-region />{btn}</div>
      )} />
    </div>
  );
}
