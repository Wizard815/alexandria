// Voice prints on this device (voice.worker.ts), for voice profiles: sent with each chunk's text while the world has
// them on, and read from a short sample for "Teach my voice". One worker per page, loaded on first use.

export interface VoicePrint { t: number; e: string }

class VoicePrints {
  private worker: Worker | null = null;
  private ready: Promise<boolean> | null = null;
  private model = '';
  private nextId = 1;
  private waiting = new Map<number, (p: VoicePrint[]) => void>();
  /** The model the world asked for; null: voice profiles are off. */
  wanted: string | null = null;

  configure(model: string | null, assets: { lib: string; models: string } | null) {
    this.wanted = model && assets ? model : null;
    if (!this.wanted) return this.stop();
    if (this.model === model && this.ready) return;
    this.stop();
    this.model = model!;
    this.ready = new Promise<boolean>((resolve) => {
      try {
        const w = new Worker(new URL('./voice.worker.ts', import.meta.url), { type: 'module' });
        this.worker = w;
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'ready') resolve(true);
          else if (m.type === 'error') { console.warn('voice prints:', m.message); resolve(false); }
          else if (m.type === 'prints') { const f = this.waiting.get(m.id); this.waiting.delete(m.id); f?.(Array.isArray(m.prints) ? m.prints : []); }
        };
        w.onerror = (e) => { e.preventDefault?.(); resolve(false); };
        w.postMessage({ type: 'load', lib: assets!.lib, models: assets!.models, model });
      } catch { resolve(false); }
    });
  }

  /** Prints for 16 kHz audio (a copy is sent; the caller keeps its samples). Empty when off or not loaded. */
  async prints(audio: Float32Array): Promise<VoicePrint[]> {
    if (!this.wanted || !this.ready) return [];
    // Copied now: the caller may hand its samples to the speech worker straight after.
    const copy = audio.slice();
    if (!(await this.ready) || !this.worker) return [];
    return new Promise((resolve) => { const id = this.nextId++; this.waiting.set(id, resolve); this.worker!.postMessage({ type: 'prints', id, audio: copy }, [copy.buffer]); });
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.model = '';
    for (const f of this.waiting.values()) f([]);
    this.waiting.clear();
  }
}

export const voicePrints = new VoicePrints();
