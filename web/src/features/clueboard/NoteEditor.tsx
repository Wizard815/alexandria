// The note box that links as you write. Used by the journal, goals, sharing and clue cards.
// - Type [[ and the closing ]] appears; what you type in between searches the library and the Compendium (and your own
//   notes). Enter, Tab or a tap picks one.
// - Words that name a library page or Compendium entry (POST /compendium/match, only what this reader may see) get a
//   dashed underline. Put the cursor in one: a small card shows it, with Link (the chain) or No. No means never again
//   for that page or entry, on this device.
// - Select words, then right-click (or tap Link selection on a phone) to link them to anything.
// The underline is drawn by a copy of the text laid exactly over the box (it ignores the pointer), so the box stays a
// plain textarea: typing, pasting, undo and the phone keyboard work as usual.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { CardView, loadCard, type Match } from '../audio/keywords.tsx';
import { FIND_CSS, FindBox, tagFor, useFind, type Hit } from './find.tsx';

const NO_KEY = 'alx.noLink';
/** Pages and entries this person said No to, per world (on this device). */
function useNoList(world: string) {
  const read = () => { try { return new Set<string>(JSON.parse(localStorage.getItem(`${NO_KEY}.${world}`) ?? '[]')); } catch { return new Set<string>(); } };
  const [no, setNo] = useState<Set<string>>(read);
  const add = (k: string) => setNo((cur) => {
    const next = new Set(cur); next.add(k);
    try { localStorage.setItem(`${NO_KEY}.${world}`, JSON.stringify([...next].slice(-2000))); } catch { /* private window */ }
    return next;
  });
  return [no, add] as const;
}

/** Where already-linked text sits ([[...]] and [..](..)), so it is never suggested again. */
const linkedSpans = (t: string) => [...t.matchAll(/\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)/g)].map((m) => [m.index!, m.index! + m[0].length] as const);
const keyOf = (m: Match) => `${m.source === 'library' ? 'page' : 'compendium'}:${m.id}`;
const hitOf = (m: Match): Hit => ({ kind: m.source === 'library' ? 'page' : 'compendium', id: m.id, title: m.term, sub: '' });

const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent', 'tabSize',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing'] as const;

export function NoteEditor({ value, onChange, rows = 3, placeholder, single, testid, label, maxLength }: {
  value: string; onChange: (v: string) => void; rows?: number; placeholder?: string;
  /** One line (Enter does not add a new line). */ single?: boolean; testid?: string; label?: string; maxLength?: number;
}) {
  const { w, info } = useWorld();
  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [matches, setMatches] = useState<Match[]>([]);
  const [no, addNo] = useNoList(info.slug);
  const [caret, setCaret] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const [active, setActive] = useState<Match | null>(null);
  const [card, setCard] = useState<any>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [linking, setLinking] = useState<{ start: number; end: number; text: string } | null>(null);
  const [pick, setPick] = useState(0);
  const [focused, setFocused] = useState(false);
  const pending = useRef<number | null>(null);

  // The text's words that name something: asked a moment after typing stops.
  useEffect(() => {
    if (value.trim().length < 3) { setMatches([]); return; }
    const t = setTimeout(() => {
      void w.call<{ matches: Match[] } | Match[]>('POST', '/compendium/match', { text: value })
        .then((r) => setMatches((Array.isArray(r) ? r : r.matches ?? []).filter((m) => Number.isInteger(m.start) && m.end > m.start && m.end <= value.length)))
        .catch(() => setMatches([]));
    }, 500);
    return () => clearTimeout(t);
  }, [value, w]);

  const shown = useMemo(() => {
    const linked = linkedSpans(value);
    return matches.filter((m) => !no.has(keyOf(m)) && value.slice(m.start, m.end).toLowerCase() === value.slice(m.start, m.end).toLowerCase()
      && !linked.some(([a, b]) => m.start < b && m.end > a)).sort((a, b) => a.start - b.start);
  }, [matches, value, no]);

  // [[ being typed: the words after it, up to the cursor.
  const open = useMemo(() => {
    if (caret.start !== caret.end) return null;
    const before = value.slice(0, caret.start);
    const m = /\[\[([^\[\]\n|]{0,60})$/.exec(before);
    return m ? { at: m.index, q: m[1] } : null;
  }, [value, caret]);
  const hits = useFind(open && open.q.trim().length >= 2 ? open.q : '');
  useEffect(() => setPick(0), [open?.q]);

  // The cursor inside a dashed word: show its card.
  useEffect(() => {
    const m = caret.start === caret.end ? shown.find((x) => caret.start >= x.start && caret.start <= x.end) ?? null : null;
    setActive(m);
    setCard(null);
    if (m) void loadCard(w, m).then((c) => setCard(c));
  }, [caret, shown, w]);

  // Keep the copy laid exactly over the box.
  useLayoutEffect(() => {
    const t = ta.current, c = mirror.current;
    if (!t || !c) return;
    const cs = getComputedStyle(t);
    for (const k of COPY) (c.style as any)[k] = cs[k];
    c.style.borderStyle = 'solid';
    c.style.borderColor = 'transparent';
    c.scrollTop = t.scrollTop;
  });

  const put = (next: string, at: number) => {
    onChange(next);
    pending.current = at;
  };
  useLayoutEffect(() => {
    if (pending.current === null || !ta.current) return;
    const at = pending.current;
    pending.current = null;
    ta.current.focus();
    ta.current.setSelectionRange(at, at);
    setCaret({ start: at, end: at });
  }, [value]);

  const sync = () => { const t = ta.current; if (t) setCaret({ start: t.selectionStart, end: t.selectionEnd }); };
  const choose = useCallback((h: Hit) => {
    if (!open) return;
    const end = value.slice(caret.start).startsWith(']]') ? caret.start + 2 : caret.start;
    const tag = tagFor(h);
    put(value.slice(0, open.at) + tag + value.slice(end), open.at + tag.length);
  }, [open, value, caret]);
  const linkMatch = (m: Match) => {
    const tag = tagFor(hitOf(m), value.slice(m.start, m.end));
    put(value.slice(0, m.start) + tag + value.slice(m.end), m.start + tag.length);
  };
  const linkSel = (h: Hit) => {
    if (!linking) return;
    const tag = tagFor(h, linking.text);
    put(value.slice(0, linking.start) + tag + value.slice(linking.end), linking.start + tag.length);
    setLinking(null);
  };

  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget;
    if (open && hits.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p + 1) % hits.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setPick((p) => (p - 1 + hits.length) % hits.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(hits[Math.min(pick, hits.length - 1)]); return; }
    }
    // The second [ closes the link for you; typing ] over the closing ]] just steps past it.
    if (e.key === '[' && t.selectionStart === t.selectionEnd && value[t.selectionStart - 1] === '[' && value[t.selectionStart - 2] !== '[') {
      e.preventDefault();
      const at = t.selectionStart;
      put(`${value.slice(0, at)}[]]${value.slice(at)}`, at + 1);
      return;
    }
    if (e.key === ']' && t.selectionStart === t.selectionEnd && value[t.selectionStart] === ']') {
      e.preventDefault();
      const at = t.selectionStart + 1;
      t.setSelectionRange(at, at);
      setCaret({ start: at, end: at });
      return;
    }
    if (e.key === 'Escape') { setMenu(null); setLinking(null); }
    if (single && e.key === 'Enter') e.preventDefault();
  };

  const selText = caret.end > caret.start ? value.slice(caret.start, caret.end) : '';
  const startLinking = () => { if (selText.trim()) { setLinking({ start: caret.start, end: caret.end, text: selText }); setMenu(null); } };

  // The copy of the text, with each suggestion marked where it sits.
  const marked: ReactNode[] = [];
  let at = 0;
  shown.forEach((m, i) => {
    if (m.start < at) return;
    marked.push(value.slice(at, m.start));
    marked.push(<mark key={i} data-start={m.start} className={`ne-maybe${active === m ? ' on' : ''}`} data-testid="note-maybe">{value.slice(m.start, m.end)}</mark>);
    at = m.end;
  });
  marked.push(value.slice(at) + '​');
  const where = (): CSSProperties => {
    const el = active && mirror.current?.querySelector<HTMLElement>(`mark[data-start="${active.start}"]`);
    const box = wrap.current?.getBoundingClientRect();
    if (!el || !box) return { top: '100%', left: 0 };
    const r = el.getBoundingClientRect();
    return { top: r.bottom - box.top + 6, left: Math.max(0, Math.min(r.left - box.left, box.width - 300)) };
  };

  return (
    <div className="ne" ref={wrap}>
      <style>{CSS + FIND_CSS}</style>
      <div className="ne-box">
        <textarea ref={ta} rows={single ? 1 : rows} value={value} placeholder={placeholder} aria-label={label} maxLength={maxLength} data-testid={testid}
          onChange={(e) => { onChange(e.target.value); setCaret({ start: e.target.selectionStart, end: e.target.selectionEnd }); }}
          onKeyDown={key} onSelect={sync} onClick={sync} onKeyUp={sync}
          onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => { setFocused(false); setMenu(null); }, 150)}
          onScroll={(e) => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }}
          onContextMenu={(e) => {
            const t = e.currentTarget;
            if (t.selectionEnd > t.selectionStart && value.slice(t.selectionStart, t.selectionEnd).trim()) {
              e.preventDefault();
              const box = wrap.current!.getBoundingClientRect();
              setCaret({ start: t.selectionStart, end: t.selectionEnd });
              setMenu({ x: e.clientX - box.left, y: e.clientY - box.top });
            }
          }} />
        <div ref={mirror} className="ne-mirror" aria-hidden="true">{marked}</div>
      </div>

      {focused && open && hits.length > 0 && (
        <ul className="cb-hits ne-pop" role="listbox" aria-label="Link to" data-testid="note-suggest">
          {hits.map((h, i) => (
            <li key={`${h.kind}:${h.id}`}><button type="button" className={`cb-hit${i === pick ? ' on' : ''}`} aria-selected={i === pick} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(h)} data-testid="note-suggest-hit">
              <strong>{h.title}</strong> <span className="tiny muted">{h.sub}</span>
            </button></li>
          ))}
        </ul>
      )}

      {focused && active && !open && (
        <div className="ne-card" style={where()} role="dialog" aria-label={`Link ${active.term}?`} data-testid="note-maybe-card">
          {card ? <CardView card={card} m={active} /> : <strong>{active.term}</strong>}
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <button type="button" className="btn small primary" onMouseDown={(e) => e.preventDefault()} onClick={() => linkMatch(active)} data-testid="note-maybe-link"><i className="fa-solid fa-link" aria-hidden="true" /> Link</button>
            <button type="button" className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={() => addNo(keyOf(active))} data-testid="note-maybe-no">No</button>
          </div>
        </div>
      )}

      {menu && (
        <div className="ne-menu" style={{ top: menu.y, left: menu.x }} role="menu">
          <button type="button" role="menuitem" className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={startLinking} data-testid="note-menu-link"><i className="fa-solid fa-link" aria-hidden="true" /> Link “{selText.slice(0, 30)}” to…</button>
        </div>
      )}
      {focused && !menu && !linking && selText.trim() && <div className="row"><button type="button" className="btn small" onMouseDown={(e) => e.preventDefault()} onClick={startLinking} data-testid="note-link-selection"><i className="fa-solid fa-link" aria-hidden="true" /> Link selection</button></div>}

      {linking && (
        <div className="card stack tight ne-linking" data-testid="note-linking">
          <FindBox label={`Link “${linking.text.slice(0, 40)}” to`} placeholder="Search the library, Compendium and your notes" testid="note-link-search" onPick={linkSel} />
          <div className="row"><button type="button" className="btn small" onClick={() => setLinking(null)}>Cancel</button></div>
        </div>
      )}
      <span className="tiny muted ne-help">Type [[ to link a page. Dashed words can be linked: put the cursor in one. Select words and right-click to link them.</span>
    </div>
  );
}

const CSS = `
.ne { position: relative; display: flex; flex-direction: column; gap: 4px; }
.ne-box { position: relative; }
.ne-box textarea { display: block; width: 100%; resize: vertical; }
.ne-mirror { position: absolute; inset: 0; pointer-events: none; color: transparent; white-space: pre-wrap; overflow-wrap: break-word; word-wrap: break-word; overflow: hidden; }
.ne-maybe { background: none; color: transparent; border-bottom: 1.5px dashed var(--gold, #d4a94f); }
.ne-maybe.on { background: color-mix(in srgb, var(--gold, #d4a94f) 18%, transparent); }
.ne-pop, .ne-card, .ne-menu { position: absolute; z-index: 30; background: var(--panel, #1b2030); box-shadow: 0 6px 20px rgba(0,0,0,.4); }
.ne-pop { top: 100%; left: 0; right: 0; }
.cb-hit.on { background: var(--panel-2); }
.ne-card { width: min(300px, 100%); padding: 10px; border: 1px solid var(--line); border-radius: 8px; max-height: 260px; overflow: auto; }
.ne-menu { padding: 4px; border: 1px solid var(--line); border-radius: 8px; }
.ne-help { line-height: 1.3; }
`;
