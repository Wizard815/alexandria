// A node graph, like the node editors in 3D and shader tools: each node is a card with output ports on its right,
// and a wire runs from each port to the node it triggers. Used for "Tree" view of story events and NPC encounters
// (features/encounters/Tree.tsx) and meant for any flow of the same shape (DownTime: activity → events → outcomes).
//
// Nodes are laid out in columns by how far they are from the start. Drag a port's dot onto a node to wire it there,
// or onto empty space for a new node (onNew). A port with no wire shows "+" (new) and ends. Read-only without onLink.
// Styles in nodegraph.css (.ng-*).
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { Tone } from './blocks.tsx';
import './nodegraph.css';

export interface GraphPort { key: string; label: string; tone?: Tone; to: string | null; required?: boolean }
export interface GraphNode { id: string; title: string; body?: string; tone?: Tone; icon?: string; badge?: ReactNode; ports: GraphPort[] }

const W = 220, GAPX = 70, GAPY = 18, HEAD = 30, BODY = 38, PORT = 26, PAD = 8;
const heightOf = (n: GraphNode) => HEAD + (n.body ? BODY : 0) + n.ports.length * PORT + PAD;

/** Columns by distance from the start (breadth first over the wires); nodes it never reaches go in a last column. */
export function layout(nodes: GraphNode[], start: string): Map<string, { x: number; y: number; h: number; col: number }> {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const col = new Map<string, number>();
  // Visit order (breadth first, ports top to bottom) keeps each column in the order its wires leave, so they cross less.
  const seen: string[] = by.has(start) ? [start] : [];
  const queue: string[] = [start];
  col.set(start, 0);
  while (queue.length) {
    const id = queue.shift()!;
    for (const p of by.get(id)?.ports ?? []) if (p.to && by.has(p.to) && !col.has(p.to)) { col.set(p.to, col.get(id)! + 1); queue.push(p.to); seen.push(p.to); }
  }
  const last = Math.max(0, ...col.values()) + 1;
  for (const n of nodes) if (!col.has(n.id)) { col.set(n.id, last); seen.push(n.id); }
  const ys: number[] = [];
  const out = new Map<string, { x: number; y: number; h: number; col: number }>();
  for (const n of seen.map((id) => by.get(id)!)) {
    const c = col.get(n.id)!;
    const h = heightOf(n);
    const y = ys[c] ?? 0;
    out.set(n.id, { x: c * (W + GAPX), y, h, col: c });
    ys[c] = y + h + GAPY;
  }
  return out;
}

const wire = (x1: number, y1: number, x2: number, y2: number) => {
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
};

export function NodeGraph({ nodes, start, selected, onOpen, onLink, onNew, label = 'Tree', testid = 'node-graph' }: {
  nodes: GraphNode[]; start: string; selected?: string | null;
  onOpen?: (id: string) => void; onLink?: (node: string, port: string, to: string | null) => void; onNew?: (node: string, port: string) => void;
  label?: string; testid?: string;
}) {
  const pos = useMemo(() => layout(nodes, start), [nodes, start]);
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ node: string; port: string; x1: number; y1: number; x2: number; y2: number } | null>(null);
  const width = Math.max(W, ...[...pos.values()].map((p) => p.x + W)) + 4;
  const height = Math.max(80, ...[...pos.values()].map((p) => p.y + p.h)) + 4;
  const portY = (n: GraphNode, i: number) => HEAD + (n.body ? BODY : 0) + i * PORT + PORT / 2;
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left + box.current!.scrollLeft, y: e.clientY - r.top + box.current!.scrollTop };
  };
  const edit = !!onLink;

  const startDrag = (e: React.PointerEvent, n: GraphNode, i: number) => {
    if (!edit) return;
    e.preventDefault();
    const p = pos.get(n.id)!;
    const x1 = p.x + W, y1 = p.y + portY(n, i);
    const at = local(e);
    setDrag({ node: n.id, port: n.ports[i].key, x1, y1, x2: at.x, y2: at.y });
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const moveDrag = (e: React.PointerEvent) => { if (drag) { const at = local(e); setDrag({ ...drag, x2: at.x, y2: at.y }); } };
  const endDrag = (e: React.PointerEvent) => {
    if (!drag) return;
    const d = drag;
    setDrag(null);
    if (Math.hypot(d.x2 - d.x1, d.y2 - d.y1) < 12) return; // a tap, not a drag
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-gnode]');
    const to = el?.getAttribute('data-gnode') ?? null;
    if (to) onLink?.(d.node, d.port, to);
    else if (onNew && el === null && box.current?.contains(document.elementFromPoint(e.clientX, e.clientY))) onNew(d.node, d.port);
  };

  return (
    <div className={`ng${edit ? ' edit' : ''}`} ref={box} role="group" aria-label={label} data-testid={testid} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={() => setDrag(null)}>
      <div className="ng-canvas" style={{ width, height }}>
        <svg className="ng-wires" width={width} height={height} aria-hidden="true">
          {nodes.flatMap((n) => {
            const p = pos.get(n.id);
            if (!p) return [];
            return n.ports.map((pt, i) => {
              const q = pt.to ? pos.get(pt.to) : null;
              if (!q) return null;
              return <path key={`${n.id}:${pt.key}`} className={`ng-wire ng-tone-${pt.tone ?? 'gold'}`} d={wire(p.x + W, p.y + portY(n, i), q.x, q.y + HEAD / 2)} />;
            });
          })}
          {drag && <path className="ng-wire drag" d={wire(drag.x1, drag.y1, drag.x2, drag.y2)} />}
        </svg>
        {nodes.map((n) => {
          const p = pos.get(n.id);
          if (!p) return null;
          return (
            <div key={n.id} className={`ng-node ng-tone-${n.tone ?? 'muted'}${selected === n.id ? ' on' : ''}${n.id === start ? ' start' : ''}`} style={{ left: p.x, top: p.y, width: W, height: p.h }} data-gnode={n.id} data-testid="ng-node" data-name={n.id}>
              <span className="ng-in" aria-hidden="true" />
              <button type="button" className="ng-head" onClick={() => onOpen?.(n.id)} disabled={!onOpen} title={onOpen ? 'Open this step' : undefined}>
                {n.icon && <i className={`fa-solid ${n.icon}`} aria-hidden="true" />}<span className="ng-title">{n.title}</span>{n.badge}
              </button>
              {n.body && <p className="ng-body">{n.body}</p>}
              {n.ports.map((pt, i) => (
                <div key={pt.key} className={`ng-port ng-tone-${pt.tone ?? 'gold'}`} data-testid="ng-port" data-port={pt.key}>
                  <span className="ng-plabel" title={pt.label}>{pt.label || '…'}</span>
                  {!pt.to && !pt.required && <span className="ng-end" title="Ends here"><i className="fa-solid fa-flag-checkered" aria-hidden="true" /></span>}
                  {!pt.to && onNew && <button type="button" className="ng-plus" aria-label={`New step after ${pt.label || 'this'}`} onClick={() => onNew(n.id, pt.key)}>+</button>}
                  <span className={`ng-out${pt.to ? ' wired' : ''}`} onPointerDown={(e) => startDrag(e, n, i)} title={edit ? 'Drag onto a step to wire it there' : undefined} data-testid="ng-out" />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One item of a straight line of steps, for chainNodes. */
export interface ChainItem { id: string; title: string; body?: string; tone?: Tone; icon?: string; badge?: ReactNode }

/**
 * A straight line of steps (a guide's research steps, a macro's actions) as graph nodes: each has one "then" port
 * wired to the next, and the last one's port is open (onNew adds a step there). head and tail are fixed nodes at
 * the ends (the request coming in, the page going out).
 */
export function chainNodes(items: ChainItem[], o: { head?: ChainItem; tail?: ChainItem; then?: string } = {}): GraphNode[] {
  const all = [...(o.head ? [o.head] : []), ...items, ...(o.tail ? [o.tail] : [])];
  return all.map((it, i) => ({ ...it, ports: it === o.tail ? [] : [{ key: 'next', label: o.then ?? 'then', tone: it.tone && it.tone !== 'muted' ? it.tone : 'gold', to: all[i + 1]?.id ?? null }] }));
}

/** Rewiring a chain: wiring "a then b" moves b to right after a. Returns the new order of the item ids. */
export function rewireChain(ids: string[], after: string | null, moved: string): string[] {
  if (after === moved) return ids;
  const rest = ids.filter((x) => x !== moved);
  const at = after === null ? 0 : rest.indexOf(after) + 1;
  if (after !== null && at === 0) return ids; // wired from the head or tail: nothing to move
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}
