// A code mod's page inside Alexandria (librarian/src/features/codemods, docs/CODE_MODS.md). The page is the mod's own
// HTML file in a sandboxed frame: no cookies, no same-origin, no network of its own. It talks to Alexandria only
// through this bridge, by postMessage:
//   page -> app  { type: 'alx:call', id, method, path, body }   path is the mod's own, e.g. '/codemods/auto-life/status'
//   app -> page  { type: 'alx:reply', id, ok, data | error }
//   app -> page  { type: 'alx:hello', world: { id, name }, gm, mod, plugins }   (on load, and again after a plugin change)
//   app -> page  { type: 'alx:event', event }                   a live event the mod asked for (alx:listen { types })
//   page -> app  { type: 'alx:height', height }                  grow the frame to fit
// A call runs with the viewer's own rights, and only to this mod's routes in the open world.
import { useEffect, useRef, useState } from 'react';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { Empty, ErrorBox, Loading, Switch, useAction } from '../../ui/index.tsx';

export interface ModPlugin { id: string; name: string; summary: string; default: boolean; enabled: boolean }
export interface ModPageInfo { id: string; title: string; audience: 'gm' | 'everyone' }
export interface CodeModPart { id: string; name: string; version: string; rules: string[]; active: boolean; plugins: ModPlugin[]; pages: ModPageInfo[] }

export function useCodeModParts() {
  const { w } = useWorld();
  return useLoad<{ mods: CodeModPart[] }>(() => w.call('GET', '/codemod-parts'), [w], ['mods', 'codemod-plugins']);
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** The app's look, so a page can match it: page and card colours, text, accent, font, and whether it is dark. */
function theme() {
  // The theme lives on the app's themed wrapper (.t-fantasy and friends), not on <body>.
  const el = document.querySelector('.t-fantasy, .t-admin') ?? document.body;
  const root = getComputedStyle(el);
  const body = root;
  const card = document.querySelector('.card');
  const v = (n: string) => root.getPropertyValue(n).trim();
  const clear = (c: string) => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
  const bg = clear(body.backgroundColor) ? v('--bg') || getComputedStyle(document.documentElement).backgroundColor : body.backgroundColor;
  // Light text means a dark theme (the text colour is always a plain rgb()).
  const rgb = body.color.match(/\d+(\.\d+)?/g)?.map(Number) ?? [0, 0, 0];
  return {
    bg, card: card ? getComputedStyle(card).backgroundColor : bg, fg: body.color, font: body.fontFamily,
    accent: v('--accent') || v('--gold') || v('--primary') || '', border: v('--border') || v('--line') || '',
    dark: (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 > 128,
  };
}

function useFrameDoc(mod: string, page: string) {
  const [doc, setDoc] = useState<{ html: string | null; error: unknown }>({ html: null, error: null });
  useEffect(() => {
    let live = true;
    const base = `/codemod-pages/${encodeURIComponent(mod)}/${encodeURIComponent(page)}`;
    fetch(`${base}/frame`, { credentials: 'same-origin' })
      .then(async (r) => { if (!r.ok) throw new Error((await r.text()) || `The page did not load (${r.status})`); return r.json() as Promise<{ html: string; hashes: string[] }>; })
      .then(({ html, hashes }) => {
        const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${hashes.join(' ') || "'none'"}; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
        const at = html.search(/<head[^>]*>/i);
        const withCsp = at < 0 ? csp + html : html.replace(/<head[^>]*>/i, (h) => h + csp);
        if (live) setDoc({ html: withCsp, error: null });
      })
      .catch((error) => { if (live) setDoc({ html: null, error }); });
    return () => { live = false; };
  }, [mod, page]);
  return doc;
}

export function ModFrame({ mod, page, title, plugins }: { mod: string; page: string; title: string; plugins: ModPlugin[] }) {
  const { w, info, isGM, on } = useWorld();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(560);
  const listening = useRef<string[]>([]);
  const hello = useRef<() => void>(() => {});
  hello.current = () => frame.current?.contentWindow?.postMessage({ type: 'alx:hello', world: { id: w.id, name: info.name }, gm: isGM, mod, plugins: Object.fromEntries(plugins.map((p) => [p.id, p.enabled])), theme: theme() }, '*');

  useEffect(() => {
    const own = `/codemods/${mod}/`;
    const onMsg = async (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const m = e.data;
      if (!m || typeof m !== 'object') return;
      const reply = (x: object) => frame.current?.contentWindow?.postMessage({ type: 'alx:reply', id: m.id, ...x }, '*');
      if (m.type === 'alx:height' && Number.isFinite(m.height)) setHeight(Math.max(200, Math.min(4000, Math.round(m.height))));
      else if (m.type === 'alx:listen' && Array.isArray(m.types)) listening.current = m.types.filter((t: unknown) => typeof t === 'string').slice(0, 20);
      else if (m.type === 'alx:call') {
        const method = String(m.method ?? 'GET').toUpperCase();
        const path = typeof m.path === 'string' ? m.path : '';
        if (!METHODS.has(method) || !path.startsWith(own) || path.includes('..')) return reply({ ok: false, error: `Only calls to ${own}… are allowed` });
        try { reply({ ok: true, data: await w.call(method as any, path, m.body) }); } catch (err: any) { reply({ ok: false, error: String(err?.message ?? err) }); }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [w, mod]);

  // Live events the page asked for (only the ones this viewer gets anyway).
  useEffect(() => on(['*'], (ev) => { if (listening.current.includes(ev.type)) frame.current?.contentWindow?.postMessage({ type: 'alx:event', event: { type: ev.type, data: ev.data } }, '*'); }), [on]);
  useEffect(() => { hello.current(); }, [plugins.map((p) => `${p.id}:${p.enabled}`).join(',')]);

  // Drawn from srcdoc, not loaded by URL: some browsers (the Claude app's own, some ad blockers) refuse every frame
  // load, and some fetch no script by URL into it. The page's own inline scripts run by hash (the app's CSP lists
  // them), and a CSP of its own lets it load nothing else and reach no network: it talks only through the bridge.
  const doc = useFrameDoc(mod, page);
  if (doc.error) return <ErrorBox error={String((doc.error as Error)?.message ?? doc.error)} />;
  if (doc.html === null) return <p className="small muted">Loading {title}…</p>;
  return (
    <iframe ref={frame} title={title} srcDoc={doc.html}
      sandbox="allow-scripts allow-forms" onLoad={() => hello.current()}
      style={{ width: '100%', height, border: 0, background: 'transparent' }} />
  );
}

/** The GM's switches for a code mod's plugins. */
export function PluginSwitches({ mod, plugins, onChanged }: { mod: CodeModPart; plugins: ModPlugin[]; onChanged: () => void }) {
  const { w } = useWorld();
  const act = useAction();
  if (!plugins.length) return null;
  return (
    <section className="card" aria-label={`${mod.name} parts`}>
      <div className="card-head"><h2>{mod.name} parts</h2><span className="small muted">v{mod.version}</span></div>
      <ErrorBox error={act.error} />
      <ul className="plain stack" style={{ gap: 6 }}>
        {plugins.map((p) => (
          <li key={p.id} className="row" style={{ alignItems: 'center', gap: 10 }}>
            <Switch checked={p.enabled} label={`${p.name} on`} onChange={(v) => { if (!act.busy) void act.run(async () => { await w.call('PUT', `/codemod-parts/${mod.id}/plugins/${p.id}`, { enabled: v }); onChanged(); }); }} />
            <div><strong>{p.name}</strong>{p.summary && <div className="small muted">{p.summary}</div>}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A tab on the GM's Mods page for a code mod's page: its plugin switches on top, the page below. */
export function GMModTab({ mod, page, reload }: { mod: CodeModPart; page: ModPageInfo; reload: () => void }) {
  return (
    <div className="stack">
      <PluginSwitches mod={mod} plugins={mod.plugins} onChanged={reload} />
      <ModFrame mod={mod.id} page={page.id} title={page.title} plugins={mod.plugins} />
    </div>
  );
}

/** Players: a code mod page open to everyone (/w/:world/addon/:mod/:page). */
export function PlayerModPage({ mod, page }: { mod: string; page: string }) {
  const parts = useCodeModParts();
  if (!parts.data) return parts.error ? <ErrorBox error={parts.error} /> : <Loading />;
  const m = parts.data.mods.find((x) => x.id === mod);
  const p = m?.pages.find((x) => x.id === page);
  if (!m || !p) return <Empty>This page is not open in this world.</Empty>;
  return <ModFrame mod={m.id} page={p.id} title={p.title} plugins={m.plugins} />;
}
