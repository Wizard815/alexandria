// Live updates over Server-Sent Events. Every event carries an audience
// check that runs per subscriber on the server, so a GM-only event is never
// written to a player's stream.
import type { Response } from 'express';
import type { Viewer } from './policy.ts';

export type Audience = (v: Viewer) => boolean;

interface Sub {
  worldId: string;
  viewer: Viewer;
  res: Response;
  /** Is this subscriber still who they were when the stream opened (a member with the same role, the session or key still valid)? */
  alive?: () => boolean;
}

export const everyone: Audience = () => true;
export const gmOnly: Audience = (v) => v.role === 'gm';
export const gmAnd = (...ids: string[]): Audience => (v) => v.role === 'gm' || ids.includes(v.accountId);
export const only = (...ids: string[]): Audience => (v) => ids.includes(v.accountId);

export class EventHub {
  private subs = new Set<Sub>();
  private taps = new Set<(worldId: string, type: string, data: unknown, audience?: Audience) => void>();
  private beats = new Set<(worldId: string, accountId: string) => void>();

  /** Called when a stream opens and on every keep-alive ping: "this person still has the world open". */
  onBeat(fn: (worldId: string, accountId: string) => void): () => void {
    this.beats.add(fn);
    return () => { this.beats.delete(fn); };
  }
  private beat(s: Sub) {
    for (const b of this.beats) { try { b(s.worldId, s.viewer.accountId); } catch { /* a listener never breaks a stream */ } }
  }

  /** Server-side listener for every emit (not per viewer). For features that react to an event type, such as a session starting. Never forward `data` to a viewer. `audience`: who heard it (not given for a per-viewer event, whose data is the GM's view). */
  tap(fn: (worldId: string, type: string, data: unknown, audience?: Audience) => void): () => void {
    this.taps.add(fn);
    return () => { this.taps.delete(fn); };
  }

  subscribe(worldId: string, viewer: Viewer, res: Response, alive?: () => boolean) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    const sub: Sub = { worldId, viewer, res, alive };
    this.subs.add(sub);
    this.beat(sub);
    const ping = setInterval(() => { if (this.drop(sub)) return; res.write(': ping\n\n'); this.beat(sub); }, 25_000);
    res.on('close', () => {
      clearInterval(ping);
      this.subs.delete(sub);
    });
  }

  /** A stream stays open long after it was checked: close it when its person left the world, changed role, signed out or lost the key. */
  private drop(s: Sub): boolean {
    let alive = true;
    try { alive = s.alive ? s.alive() : true; } catch { alive = false; }
    if (alive) return false;
    this.subs.delete(s);
    try { s.res.end(); } catch { /* already closed */ }
    return true;
  }

  /** The worlds someone is listening to right now (for news that is not about one world, such as a model going down). */
  worlds(): string[] { return [...new Set([...this.subs].map((s) => s.worldId))]; }

  emit(worldId: string, type: string, data: unknown, audience: Audience) {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const s of [...this.subs]) {
      if (s.worldId === worldId && !this.drop(s) && audience(s.viewer)) s.res.write(payload);
    }
    for (const t of this.taps) { try { t(worldId, type, data, audience); } catch { /* a listener never breaks an emit */ } }
  }

  /** Emit a value computed per viewer (for role-filtered views like combat). */
  emitPer(worldId: string, type: string, view: (v: Viewer) => unknown | null) {
    for (const s of [...this.subs]) {
      if (s.worldId !== worldId || this.drop(s)) continue;
      const data = view(s.viewer);
      if (data !== null && data !== undefined) s.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    }
    // Server-side listeners (taps) see the GM's view: they run inside the
    // librarian and never forward data to a viewer (see tap()).
    if (this.taps.size) {
      let gmView: unknown;
      try { gmView = view({ accountId: '', role: 'gm' } as Viewer); } catch { return; }
      if (gmView === null || gmView === undefined) return;
      for (const t of this.taps) { try { t(worldId, type, gmView); } catch { /* a listener never breaks an emit */ } }
    }
  }

  count(worldId: string) {
    let n = 0;
    for (const s of this.subs) if (s.worldId === worldId) n++;
    return n;
  }
}
