// Names on the Character module (attacks, limited uses, feats, features, skills, spells) that the Compendium knows,
// shown like the outlined words in the transcript: hover one (or focus it) for its card, tap or press and hold it
// to keep the card open with "Go to the Compendium". One match call for the whole module (POST /compendium/match).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useWorld } from '../../lib/world.tsx';
import { Link } from 'react-router-dom';
import { CardView, loadCard, useGoTo, type Match } from '../audio/keywords.tsx';

/** What to look up for a shown name: "Light Crossbow +1" is a Light Crossbow, "Arcana (expertise)" is Arcana. */
export const plain = (n: string) => n.replace(/\s*\([^)]*\)\s*$/, '').replace(/\s*[+-]\d+\s*$/, '').trim();

const cache = new Map<string, Match[]>();

/** The Compendium entry for each name, where there is one. */
export function useTerms(names: string[]): Map<string, Match> {
  const { w } = useWorld();
  const list = useMemo(() => [...new Set(names.map(plain).filter((n) => n.length >= 3))], [names.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const [found, setFound] = useState<Map<string, Match>>(new Map());
  useEffect(() => {
    let alive = true;
    // One line of names, matched as a list (common one-word names such as Dagger count too).
    if (!list.length) return;
    const SEP = '\n';
    const text = list.join(SEP);
    const cached = cache.get(text);
    void (cached ? Promise.resolve(cached) : w.call<{ matches: Match[] } | Match[]>('POST', '/compendium/match', { text, list: true }).then((r) => { const ms = Array.isArray(r) ? r : r?.matches ?? []; cache.set(text, ms); return ms; }).catch(() => [] as Match[])).then((ms) => {
      if (!alive) return;
      const out = new Map<string, Match>();
      let at = 0;
      for (const n of list) {
        const end = at + n.length;
        // A match that covers the whole name (most of it, for "Second Wind" inside a longer feature name).
        const m = ms.find((x) => x.start >= at && x.end <= end && x.end - x.start >= Math.min(n.length, Math.max(4, n.length * 0.6)));
        if (m) out.set(n.toLowerCase(), m);
        at = end + SEP.length;
      }
      setFound(out);
    });
    return () => { alive = false; };
  }, [w, list]);
  return found;
}

/** A name with its card on hover, and kept on a tap or a press and hold. Plain text when the Compendium has nothing. */
export function Term({ name, terms, children }: { name: string; terms: Map<string, Match>; children?: ReactNode }) {
  const { w } = useWorld();
  const m = terms.get(plain(name).toLowerCase());
  const goTo = useGoTo();
  const el = useRef<HTMLSpanElement>(null);
  const [card, setCard] = useState<{ c: any; keep: boolean; x: number; y: number } | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A hover card stays while the pointer moves onto it, so its Compendium link can be clicked.
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!card?.keep) return;
    const off = (e: Event) => { if (!(e.target as HTMLElement).closest?.('.sht-pop') && e.target !== el.current) setCard(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setCard(null); };
    document.addEventListener('pointerdown', off);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', off); window.removeEventListener('keydown', esc); };
  }, [card?.keep]);
  if (!m) return <>{children ?? name}</>;
  const show = async (keep: boolean) => {
    const c = await loadCard(w, m);
    const r = el.current?.getBoundingClientRect();
    if (!c || !r) return;
    const width = Math.min(300, window.innerWidth - 16);
    const x = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const below = r.bottom + 6;
    const y = below + 270 > window.innerHeight ? Math.max(8, r.top - 276) : below;
    clearTimeout(closing.current);
    setCard((cur) => (cur?.keep && !keep ? cur : { c, keep, x, y }));
  };
  return (
    <>
      <span ref={el} className="sht-term" tabIndex={0} role="button" data-testid="sheet-term" title={`${m.term}: tap to see its card`}
        onMouseEnter={(e) => { if ((e.nativeEvent as any).sourceCapabilities?.firesTouchEvents) return; void show(false); }}
        onMouseLeave={() => { closing.current = setTimeout(() => setCard((cur) => (cur?.keep ? cur : null)), 300); }}
        onFocus={() => void show(false)} onBlur={() => setCard((cur) => (cur?.keep ? cur : null))}
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); void show(true); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void show(true); } }}
        onTouchStart={() => { hold.current = setTimeout(() => void show(true), 450); }}
        onTouchEnd={() => clearTimeout(hold.current)} onTouchMove={() => clearTimeout(hold.current)}
        onContextMenu={(e) => e.preventDefault()}>{children ?? name}</span>
      {card && createPortal(
        <div className="sht-pop" style={{ left: card.x, top: card.y }}
          onMouseEnter={() => clearTimeout(closing.current)} onMouseLeave={() => setCard((cur) => (cur?.keep ? cur : null))} role={card.keep ? 'dialog' : 'tooltip'} aria-label={m.term} data-testid="sheet-term-card">
          {card.keep && <button type="button" className="btn ghost small sht-pop-x" aria-label="Close" onClick={() => setCard(null)}>✕</button>}
          <CardView card={card.c} m={m} goTo={card.keep} />
          {String(card.c?.markdown ?? card.c?.text ?? card.c?.summary ?? card.c?.body ?? card.c?.description ?? '').length > 900 && (
            card.keep ? <Link className="tiny" to={goTo(m)} data-testid="sheet-term-more">Read the rest in the Compendium <i className="fa-solid fa-arrow-right" aria-hidden="true" /></Link>
              : <p className="tiny muted" style={{ margin: '6px 0 0' }}>The card shows the start; the Compendium has it all.</p>)}
          {!card.keep && <Link className="tiny" to={goTo(m)} onClick={() => setCard(null)} data-testid="sheet-term-link">Compendium <i className="fa-solid fa-arrow-right" aria-hidden="true" /></Link>}
        </div>, document.body)}
    </>
  );
}
