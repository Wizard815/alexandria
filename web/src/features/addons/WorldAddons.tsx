// World settings → Addons: which of the server's addons this world has. Everyone in the world gets the Base System;
// the addons on here come on top (their pages, rules and helpers), and other worlds on the same server do not see them.
// The server admin installs and updates addons for all worlds (Admin → Addons); the GM picks them for this world.
import { ErrorBox, Loading, Switch, useAction, useToast } from '../../ui/index.tsx';
import { useLoad, useWorld } from '../../lib/world.tsx';
import { syncAddons } from '../../lib/addons.ts';

interface WorldAddon {
  id: string; name: string; kind: 'addon' | 'plugin'; parent: string | null; summary: string; gameSystem: string | null; version: string;
  on: boolean; available: boolean; problem: string | null; needs: string[]; neededBy: string[];
}
interface WorldAddonList { addons: WorldAddon[]; builtIn: { id: string; version: string }[] }

export default function WorldAddons() {
  const { w, isGM } = useWorld();
  const list = useLoad<WorldAddonList>(() => w.call('GET', '/addons'), [w], ['addons']);
  const act = useAction();
  const { toast, toastNode } = useToast();
  const addons = list.data?.addons ?? [];
  const names = new Map(addons.map((a) => [a.id, a.name]));
  const set = (a: WorldAddon, on: boolean) => act.run(async () => {
    await w.call('PUT', `/addons/${encodeURIComponent(a.id)}`, { on });
    await list.reload();
    toast(`${a.name} ${on ? 'is on' : 'is off'} in this world`);
    // Its pages come in now (off: the page reloads without them).
    await syncAddons();
  });
  return (
    <div className="stack">
      <ErrorBox error={list.error ?? act.error} />
      <section className="card stack" data-testid="world-addons">
        <p className="small muted">
          Everyone in this world gets the Base System. The addons you turn on here come on top for this world only. The
          server admin installs and updates them (Admin → Addons). Turning one off hides it here and keeps its data.
        </p>
        {list.loading && !list.data ? <Loading /> : addons.length === 0 ? (
          <p className="muted">This server has no addons installed.</p>
        ) : addons.map((a) => (
          <div key={a.id} className="row between" style={{ gap: 8, flexWrap: 'wrap', paddingLeft: a.kind === 'plugin' ? 18 : 0 }}>
            <span className="stack tight" style={{ flex: '1 1 260px' }}>
              <span><strong style={{ fontWeight: 500 }}>{a.name}</strong> <span className="tiny muted">v{a.version}{a.kind === 'plugin' && a.parent ? ` · plugin for ${names.get(a.parent) ?? a.parent}` : ''}</span>{a.gameSystem && <span className="chip">{a.gameSystem}</span>}</span>
              {a.summary && <span className="small muted">{a.summary}</span>}
              {a.needs.length > 0 && <span className="tiny muted">Needs {a.needs.map((n) => names.get(n) ?? n).join(', ')} (turned on with it)</span>}
              {!a.available && <span className="tiny muted">Not available: {a.problem ?? 'not running on this server'}</span>}
              {a.neededBy.length > 0 && <span className="tiny muted">{a.neededBy.map((n) => names.get(n) ?? n).join(', ')} {a.neededBy.length === 1 ? 'needs' : 'need'} it here</span>}
            </span>
            <Switch checked={a.on} label={`${a.name} in this world`} disabled={!isGM || act.busy || (!a.on && !a.available) || (a.on && a.neededBy.length > 0)} onChange={(v) => void set(a, v)} />
          </div>
        ))}
        {(list.data?.builtIn.length ?? 0) > 0 && (
          <details>
            <summary className="small muted">Part of this build, in every world ({list.data!.builtIn.length})</summary>
            <p className="tiny muted">{list.data!.builtIn.map((b) => b.id).join(', ')}</p>
          </details>
        )}
      </section>
      {toastNode}
    </div>
  );
}
