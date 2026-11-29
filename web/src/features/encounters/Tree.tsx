// The Tree view of an event or encounter: its steps as a node graph (ui/nodegraph.tsx). Each answer, and a check's
// Pass and Fail, is a port wired to the step it triggers. Editing: drag a port onto a step to relink it, "+" or a
// drop on empty space makes a new step, and a click on a step opens its blocks below.
import { NodeGraph, type GraphNode } from '../../ui/nodegraph.tsx';
import { GAME_NAME, dcLabel, slug, stepName } from './Blocks.tsx';
import type { Node, Script } from './types.ts';

export function graphOf(s: Script): GraphNode[] {
  return s.nodes.map((n: Node) => ({
    id: n.id,
    title: n.id === s.start ? `Start · ${stepName(n.id)}` : stepName(n.id),
    body: n.text || undefined,
    tone: n.game ? 'teal' : n.options.length ? 'gold' : 'muted',
    icon: n.game ? 'fa-dice-d20' : n.options.length ? 'fa-comment' : 'fa-flag-checkered',
    badge: n.timer ? <span className="chip gold ng-badge" title="Timed"><i className="fa-solid fa-stopwatch" aria-hidden="true" /> {n.timer.secs}s</span> : undefined,
    ports: [
      ...(n.game ? [
        { key: 'win', label: `✓ ${n.game.kind === 'check' ? `${n.game.skill || 'Check'} ${dcLabel(n.game)}` : GAME_NAME[n.game.kind]}`, tone: 'green' as const, to: n.game.win, required: true },
        { key: 'lose', label: '✗ Fail', tone: 'red' as const, to: n.game.lose, required: true },
      ] : []),
      ...n.options.map((o, j) => ({ key: `o${j}`, label: o.label, tone: 'gold' as const, to: o.next })),
    ],
  }));
}

/** Point one port at a step (or nowhere): an answer's next, or a check's win or lose. */
export function relink(s: Script, node: string, port: string, to: string | null): Script {
  return { ...s, nodes: s.nodes.map((n) => {
    if (n.id !== node) return n;
    if ((port === 'win' || port === 'lose') && n.game) return to ? { ...n, game: { ...n.game, [port]: to } } : n;
    const j = Number(port.slice(1));
    return { ...n, options: n.options.map((o, k) => (k === j ? { ...o, next: to } : o)) };
  }) };
}

export function EventTree({ script, setScript, selected, onOpen }: { script: Script; setScript?: (s: Script) => void; selected?: string | null; onOpen?: (id: string) => void }) {
  const edit = !!setScript;
  return (
    <NodeGraph nodes={graphOf(script)} start={script.start} selected={selected} onOpen={onOpen} label="Event tree"
      onLink={edit ? (node, port, to) => setScript!(relink(script, node, port, to)) : undefined}
      onNew={edit ? (node, port) => {
        const id = slug('step', script.nodes.map((n) => n.id));
        setScript!(relink({ ...script, nodes: [...script.nodes, { id, text: '', options: [], game: null }] }, node, port, id));
        onOpen?.(id);
      } : undefined} />
  );
}
