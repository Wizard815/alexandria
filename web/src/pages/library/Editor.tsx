// GM editor for pages written in Alexandria (Markdown). A page from a connected source opens here only when it lies in
// the WorldLore workspace (`source`): the save goes to the source's API and the page re-syncs from it, so the source
// stays the latest. Other imported pages are edited in their own app and synced.
import { useState } from 'react';
import { useWorld } from '../../lib/world.tsx';
import { ErrorBox, Field, VisibilityPicker, useAction } from '../../ui/index.tsx';

export function Editor({ initial, isNew, source, onSaved, onCancel }: { initial: any; isNew?: boolean; source?: string; onSaved: (p: { id: string; title: string }) => void; onCancel: () => void }) {
  const { w } = useWorld();
  const [path, setPath] = useState<string>(isNew ? '' : String(initial.path ?? '').replace(/\.md$/i, ''));
  const [title, setTitle] = useState<string>(initial.title ?? '');
  const [body, setBody] = useState<string>(initial.body ?? '');
  const [vis, setVis] = useState<string>(initial.visibility ?? 'gm');
  const [fm, setFm] = useState<string>(JSON.stringify(initial.frontmatter ?? {}, null, 2));
  const act = useAction();

  const save = () => act.run(async () => {
    if (source) {
      // Written to the source, then read back from it: the Library shows what the source now holds.
      const r: any = await w.call('POST', '/worldlore/pages', { id: initial.id, title: title.trim() || undefined, markdown: body });
      onSaved({ id: r.id ?? initial.id, title: title.trim() || initial.title });
      return;
    }
    let frontmatter: Record<string, unknown>;
    try { frontmatter = JSON.parse(fm || '{}'); } catch { throw new Error('Frontmatter must be valid JSON'); }
    const p = path.trim() || title.trim();
    if (!p) throw new Error('Give the page a title or path');
    const saved: any = await w.savePage({ path: p, title: title.trim() || undefined, body, frontmatter, visibility: vis as 'gm' | 'party' | 'broker' | 'classified' });
    onSaved(saved);
  });

  return (
    <form className="card gold" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h2>{isNew ? 'New page' : `Edit ${initial.title}`}</h2>
      {source && <div className="note small"><i className="fa-solid fa-cloud-arrow-up" aria-hidden="true" /> Saving sends this page to {source}, then reads it back, so both stay the same.</div>}
      <div className="grid">
        <Field label="Title"><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Old Kesh" /></Field>
        {!source && <Field label="Path" help={isNew ? 'Folder/name. Leave empty to use the title.' : 'Changing the path makes a new page.'}><input className="mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="Places/Old Kesh" /></Field>}
      </div>
      {!source && <div className="row"><span className="small muted">Who can read it</span><VisibilityPicker value={vis} onChange={setVis} options={['party', 'broker', 'gm', 'classified']} labels={{ party: 'Shared with the party', broker: 'Broker may sell it', gm: 'GM only', classified: 'Classified: no AI' }} /></div>}
      {!source && vis === 'classified' && <div className="note small"><i className="fa-solid fa-lock" aria-hidden="true" /> Classified pages are never sent to any AI model or MCP client, never embedded, and never shown to players or The Broker.</div>}
      <Field label="Page (Markdown)" help="Use [[Page name]] to link. > [!note] makes a callout; > [!secret] is removed from the player copy; > [!broker] The Broker may sell; > [!classified] no AI ever sees.">
        <textarea className="code" rows={18} value={body} onChange={(e) => setBody(e.target.value)} />
      </Field>
      {!source && <details><summary className="small muted">Frontmatter (JSON): tags, aliases, facts, relations, secret:</summary>
        <Field label="Frontmatter" help='e.g. {"tags": ["town"], "population": 2400, "parents": ["[[Old Lord Varn]]"], "secret": {"lovers": ["[[Brother Tamsin]]"]}}'><textarea className="code" rows={6} value={fm} onChange={(e) => setFm(e.target.value)} /></Field>
      </details>}
      <ErrorBox error={act.error} />
      <div className="row end"><button type="button" className="btn" onClick={onCancel}>Cancel</button><button type="submit" className="btn primary" disabled={act.busy}>{act.busy && !act.offline ? 'Saving…' : 'Save page'}</button></div>
    </form>
  );
}

export function SecretHint() {
  return (
    <details className="note small">
      <summary>How to keep parts of a shared page secret</summary>
      <div className="stack tight" style={{ marginTop: 8 }}>
        <span><code className="mono">{'> [!secret]'}</code> callouts (also <code className="mono">[!dm]</code>, <code className="mono">[!gm]</code>) are removed, with every <code className="mono">&gt;</code> line under them. LegendKeeper secret blocks are removed the same way.</span>
        <span><code className="mono">%% comment %%</code> and <code className="mono">{'<!-- gm --> … <!-- /gm -->'}</code> are removed.</span>
        <span>A heading marked <code className="mono">(GM)</code>, <code className="mono">[GM]</code>, "GM only" or starting "GM —", or titled Secrets / GM notes, is removed with everything under it.</span>
        <span><code className="mono">{'> [!broker]'}</code> is for the information broker: players never see it, The Broker may sell it (after your review), AI can read it.</span>
        <span><code className="mono">{'> [!classified]'}</code> is never sent to any AI model or MCP client and never embedded; only you see it. Also <code className="mono">{'<!-- classified --> … <!-- /classified -->'}</code>, a heading named Classified or Broker (with its section), a LegendKeeper secret block starting “CLASSIFIED:” or “BROKER:”, <code className="mono">classified_*</code> / <code className="mono">broker_*</code> frontmatter keys, <code className="mono">visibility: broker</code> or <code className="mono">classified</code>, and the tags <code className="mono">broker</code> / <code className="mono">classified</code> (the most secret level wins).</span>
        <span>Frontmatter under <code className="mono">secret:</code>, and facts like <code className="mono">gm_notes</code>, never reach players.</span>
        <span>Links to GM-only pages show as “(hidden)”. Blocks the librarian doesn't know are never shown to players.</span>
      </div>
    </details>
  );
}
