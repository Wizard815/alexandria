// Typed client for the Alexandria librarian API, for the desktop and mobile
// scribe apps. No dependencies: it uses fetch, so it runs in browsers,
// Tauri, React Native and Node 18+.

export type Role = 'gm' | 'player' | 'guest';
export type Visibility = 'gm' | 'party' | 'me';

export class AlexandriaError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface LiveEvent {
  type: string;
  data: any;
}

type Q = Record<string, string | number | undefined>;

/**
 * Optional offline support. With a cache, every successful GET is stored
 * under `<cacheScope>|<path>`; when the server can't be reached the stored
 * copy is returned instead. Writes are refused while `net.offline()` says so.
 */
export interface ClientCache {
  get(key: string): Promise<{ value: unknown; savedAt: string } | null>;
  put(key: string, value: unknown): Promise<void>;
}
export interface NetHooks {
  offline(): boolean;
  /** The server could not be reached. */
  failed(): void;
  /** The server answered. */
  ok(): void;
  /** A cached copy saved at this time was served instead of a live answer. */
  served?(savedAt: string): void;
  /** Ask the server right now whether it is there (before refusing a write as offline). */
  recheck?(): Promise<boolean>;
}

export const OFFLINE_WRITE = 'You are offline, so Alexandria is read-only. Changes can be made once the server is back.';
const OFFLINE_MISS = 'You are offline and this was not saved on this device.';
/** How long after it was sent a GET may still be joined by another ask for the same thing. */
const SHARE_MS = 300;
// Never served from or stored in the cache.
const NO_CACHE = /^\/api\/(auth|join|setup\/|admin\/backup)|\/events$/;

function qsOf(query?: Q) {
  if (!query) return '';
  const parts = Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? '?' + parts.join('&') : '';
}
function safeJson(t: string): any {
  try { return JSON.parse(t); } catch { return null; }
}

export class AlexandriaClient {
  baseUrl: string;
  token: string | null;
  private fetchImpl: typeof fetch;
  cache: ClientCache | null;
  net: NetHooks | null;
  /** Whose cache this is (the signed-in account id). No scope, no caching. */
  cacheScope: string | null = null;
  /** GETs on their way: a screen's parts that ask for the same thing in the same moment share one request. */
  private inFlight = new Map<string, { at: number; reply: Promise<{ r: Response; text: string }> }>();

  constructor(opts: { baseUrl: string; token?: string | null; fetch?: typeof fetch; cache?: ClientCache; net?: NetHooks }) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.token = opts.token ?? null;
    this.fetchImpl = opts.fetch ?? fetch.bind(globalThis);
    this.cache = opts.cache ?? null;
    this.net = opts.net ?? null;
  }

  /** The cache key for a GET, or null when it isn't cached. */
  cacheKey(path: string, query?: Q): string | null {
    if (!this.cache || !this.cacheScope || NO_CACHE.test(path)) return null;
    return `${this.cacheScope}|${path}${qsOf(query)}`;
  }

  async request<T = any>(method: string, path: string, body?: unknown, query?: Q): Promise<T> {
    const get = method === 'GET';
    if (!get && this.net?.offline() && !(await this.net.recheck?.())) throw new AlexandriaError(0, OFFLINE_WRITE);
    const key = get ? this.cacheKey(path, query) : null;
    const scope = this.cacheScope;
    const fallback = async (): Promise<T> => {
      this.net?.failed();
      const hit = key && this.cache ? await this.cache.get(key) : null;
      if (hit) { this.net?.served?.(hit.savedAt); return hit.value as T; }
      throw new AlexandriaError(0, get ? OFFLINE_MISS : OFFLINE_WRITE);
    };
    const send = async () => {
      const r = await this.fetchImpl(this.baseUrl + path + qsOf(query), {
        method,
        headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { r, text: await r.text() };
    };
    let r: Response, text: string;
    try {
      if (get) {
        // Shared only while it is new: a change made since (a write here, or a live event) asks again.
        const id = `${this.token}|${path}${qsOf(query)}`;
        let job = this.inFlight.get(id);
        if (!job || Date.now() - job.at > SHARE_MS) {
          const mine = { at: Date.now(), reply: send() };
          this.inFlight.set(id, job = mine);
          const done = () => { if (this.inFlight.get(id) === mine) this.inFlight.delete(id); };
          mine.reply.then(done, done);
        }
        ({ r, text } = await job.reply);
      } else {
        this.inFlight.clear();
        try { ({ r, text } = await send()); } finally { this.inFlight.clear(); }
      }
    } catch {
      return fallback();
    }
    // A proxy in front of a stopped server answers 502-504.
    if (r.status === 502 || r.status === 503 || r.status === 504) {
      if (!/^\s*\{/.test(text)) return fallback();
      throw new AlexandriaError(r.status, safeJson(text)?.error ?? `Request failed (${r.status})`);
    }
    this.net?.ok();
    const json = text ? JSON.parse(text) : null;
    if (!r.ok) throw new AlexandriaError(r.status, json?.error ?? `Request failed (${r.status})`);
    // Only store it if the same account is still signed in.
    if (key && this.cache && scope === this.cacheScope) void this.cache.put(key, json).catch(() => {});
    return json as T;
  }

  // ---- Accounts ----
  needsSetup() { return this.request<{ needsSetup: boolean; authentik?: boolean }>('GET', '/api/setup'); }
  async setup(username: string, password: string) { return this.keep(await this.request('POST', '/api/setup', { username, password })); }
  async login(username: string, password: string) { return this.keep(await this.request('POST', '/api/auth/login', { username, password })); }
  async join(code: string, username: string, password: string, characterName?: string) { return this.keep(await this.request('POST', '/api/join', { code, username, password, characterName })); }
  async resetPassword(username: string, code: string, password: string) { return this.keep(await this.request('POST', '/api/auth/reset', { username, code, password })); }
  async logout() { await this.request('POST', '/api/auth/logout'); this.token = null; this.cacheScope = null; }
  me() { return this.request('GET', '/api/me'); }
  setTheme(theme: { race?: string; mode?: 'dark' | 'light'; effects?: boolean }) { return this.request('PUT', '/api/me/theme', theme); }
  keys() { return this.request<any[]>('GET', '/api/keys'); }
  createKey(scope: 'admin' | 'scribe', label: string, worldId?: string) { return this.request<{ id: string; key: string }>('POST', '/api/keys', { scope, label, worldId }); }
  revokeKey(id: string) { return this.request('DELETE', `/api/keys/${id}`); }
  worlds() { return this.request<{ id: string; slug: string; name: string; role: Role }[]>('GET', '/api/worlds'); }

  private keep(r: any) {
    // A new token may be another account: stop caching until the app says whose.
    if (r?.token) { if (r.token !== this.token) this.cacheScope = null; this.token = r.token; }
    return r;
  }

  /** Something changed on the server: nobody joins a request that may have read the old state. */
  changed() { this.inFlight.clear(); }

  /** Everything inside one world. */
  world(worldId: string) {
    return new WorldClient(this, worldId);
  }
}

export class WorldClient {
  private c: AlexandriaClient;
  readonly id: string;
  constructor(c: AlexandriaClient, id: string) {
    this.c = c;
    this.id = id;
  }
  private r<T = any>(method: string, path: string, body?: unknown, query?: Q) {
    return this.c.request<T>(method, this.path(path), body, query);
  }
  /** The full API path for a path inside this world. */
  path(p: string) { return `/api/worlds/${encodeURIComponent(this.id)}${p}`; }
  /** The client this world belongs to. */
  get client() { return this.c; }

  /** Any world API call, e.g. call('POST', '/live/combat/next'). Path is relative to /api/worlds/:world. */
  call<T = any>(method: string, path: string, body?: unknown, query?: Q) { return this.r<T>(method, path, body, query); }

  info() { return this.r('GET', ''); }
  members() { return this.r<any[]>('GET', '/members'); }
  settings() { return this.r('GET', '/settings'); }
  updateSettings(patch: Record<string, unknown>) { return this.r('PATCH', '/settings', patch); }
  invite(role: 'player' | 'guest' = 'player', days?: number) { return this.r<{ code: string }>('POST', '/invites', { role, days }); }

  // Library / Lore
  pages() { return this.r<any[]>('GET', '/library/pages'); }
  page(idOrPath: string) { return this.r('GET', `/library/pages/${encodeURIComponent(idOrPath)}`); }
  savePage(p: { path: string; markdown?: string; body?: string; title?: string; frontmatter?: Record<string, unknown>; visibility?: 'gm' | 'party' | 'broker' | 'classified' }) { return this.r('PUT', '/library/pages', p); }
  deletePage(id: string) { return this.r('DELETE', `/library/pages/${id}`); }
  search(q: string) { return this.r<any[]>('GET', '/library/search', undefined, { q }); }
  relations() { return this.r<any[]>('GET', '/library/relations'); }

  // Requests
  requests() { return this.r<any[]>('GET', '/requests'); }
  request(req: { kind: 'edit' | 'new' | 'question'; title: string; body: string; pageId?: string; visibility?: 'gm' | 'party' }) { return this.r('POST', '/requests', req); }
  decide(id: string, decision: 'accepted' | 'rejected', opts: { reply?: string; apply?: { mode: 'append' | 'replace' | 'create'; path?: string; body?: string; visibility?: 'gm' | 'party' } } = {}) { return this.r('POST', `/requests/${id}/decide`, { decision, ...opts }); }

  // Messages
  threads() { return this.r<any[]>('GET', '/messages'); }
  startThread(members: string[], title?: string) { return this.r('POST', '/messages', { members, title }); }
  thread(id: string) { return this.r('GET', `/messages/${id}`); }
  send(threadId: string, body: string) { return this.r('POST', `/messages/${threadId}`, { body }); }
  keepThread(threadId: string, kept = true) { return this.r('POST', `/messages/${threadId}/keep`, { kept }); }

  // Quick events
  quickEvents() { return this.r<any[]>('GET', '/quick-events'); }
  sendQuickEvent(ev: Record<string, unknown>) { return this.r('POST', '/quick-events', ev); }
  respond(id: string, answer: { choice?: number; roll?: number; modifier?: number; pass?: boolean }) { return this.r('POST', `/quick-events/${id}/respond`, answer); }
  resolve(id: string, results?: Record<string, 'success' | 'fail'>) { return this.r('POST', `/quick-events/${id}/resolve`, { results }); }

  // Calendar
  calendar(from?: string, to?: string) { return this.r<any[]>('GET', '/calendar', undefined, { from, to }); }
  scheduleSession(s: { title: string; startsAt: string; endsAt: string; location?: string }) { return this.r('POST', '/calendar', s); }
  rsvp(sessionId: string, answer: 'yes' | 'maybe' | 'no') { return this.r('PUT', `/calendar/${sessionId}/rsvp`, { answer }); }
  dayChat(sessionId: string) { return this.r<any[]>('GET', `/calendar/${sessionId}/chat`); }
  sayAboutDay(sessionId: string, body: string) { return this.r('POST', `/calendar/${sessionId}/chat`, { body }); }
  askReschedule(sessionId: string, reason: string, proposed: string[]) { return this.r('POST', `/calendar/${sessionId}/reschedule`, { reason, proposed }); }
  icsUrl() { return `${this.c.baseUrl}/dav/worlds/${encodeURIComponent(this.id)}/sessions.ics`; }

  // Live session and combat
  live(session?: string) { return this.r('GET', '/live', undefined, { session }); }
  here(location: string) { return this.r('PUT', '/live/presence', { location }); }
  leave() { return this.r('DELETE', '/live/presence'); }
  coin(owner: 'me' | 'party' | string = 'me') { return this.r('GET', '/live/ledger', undefined, { owner }); }
  addCoin(owner: 'me' | 'party' | string, amountCp: number, note?: string, session?: string) { return this.r('POST', '/live/ledger', { owner, amountCp, note, session }); }
  combat() { return this.r('GET', '/live/combat'); }
  nextTurn() { return this.r('POST', '/live/combat/next'); }
  addCombatant(x: Record<string, unknown>) { return this.r('POST', '/live/combatants', x); }
  updateCombatant(id: string, patch: Record<string, unknown>) { return this.r('PATCH', `/live/combatants/${id}`, patch); }

  // Inventory
  inventory(owner: 'me' | 'party' | string = 'me') { return this.r('GET', '/inventory', undefined, { owner }); }
  addItem(item: Record<string, unknown>) { return this.r('POST', '/inventory', item); }
  updateItem(id: string, patch: Record<string, unknown>) { return this.r('PATCH', `/inventory/${id}`, patch); }
  removeItem(id: string) { return this.r('DELETE', `/inventory/${id}`); }

  // Map marks
  /** Every map this world already has (marks, fog or the table screen), for this viewer. */
  mapIds() { return this.r<{ ids: string[] }>('GET', '/map/ids'); }
  marks(mapId: string) { return this.r<any[]>('GET', `/map/${encodeURIComponent(mapId)}/marks`); }
  addMark(mapId: string, mark: Record<string, unknown>) { return this.r('POST', `/map/${encodeURIComponent(mapId)}/marks`, mark); }
  removeMark(mapId: string, id: string) { return this.r('DELETE', `/map/${encodeURIComponent(mapId)}/marks/${id}`); }

  // Me and People
  profile(accountId: string = 'me') { return this.r('GET', `/profiles/${accountId}`); }
  saveBlock(b: { id?: string; section: string; title: string; body: string; visibility: Visibility; sort?: number }) { return this.r('PUT', '/profiles/me/blocks', b); }
  people() { return this.r<any[]>('GET', '/people'); }
  notePerson(personId: string, body: string) { return this.r('PUT', `/people/${personId}/note`, { body }); }

  // Whiteboard
  whiteboard() { return this.r('GET', '/whiteboard'); }
  saveWhiteboard(baseVersion: number, doc: unknown) { return this.r('PUT', '/whiteboard', { baseVersion, doc }); }

  /**
   * Live updates. EventSource cannot send an Authorization header, so this
   * reads the stream with fetch. Returns a function that stops it.
   */
  subscribe(onEvent: (e: LiveEvent) => void, onError?: (err: unknown) => void): () => void {
    const ctl = new AbortController();
    (async () => {
      const res = await fetch(`${this.c.baseUrl}/api/worlds/${encodeURIComponent(this.id)}/events`, {
        headers: this.c.token ? { Authorization: `Bearer ${this.c.token}` } : {},
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) throw new AlexandriaError(res.status, 'Could not open live updates');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let type = 'message';
          const data: string[] = [];
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event: ')) type = line.slice(7);
            else if (line.startsWith('data: ')) data.push(line.slice(6));
          }
          if (data.length) { this.c.changed(); onEvent({ type, data: JSON.parse(data.join('\n')) }); }
        }
      }
      // The server closed the stream (restart, deploy): let the caller reconnect.
      if (!ctl.signal.aborted) throw new AlexandriaError(0, 'Live updates closed');
    })().catch((err) => {
      if (!ctl.signal.aborted) onError?.(err);
    });
    return () => ctl.abort();
  }
}
