// The player's home: when the GM has the D&D Beyond import on and this player has no character on their sheet yet, one card
// with one button that opens the import on their own sheet. The player brings their own character in; the GM never has to.
import { Link } from 'react-router-dom';
import { useLoad, useWorld } from '../../lib/world.tsx';
import type { Sheet as SheetT } from './shared.tsx';

export default function DdbHomeCard() {
  const { w, info, isGM } = useWorld();
  const on = !isGM && (info.settings as any).sheetDdbImport === true;
  const sheet = useLoad<SheetT | null>(() => (on ? w.call('GET', '/sheet/me') : Promise.resolve(null)), [w, on], ['sheet']);
  if (!on || !sheet.data) return null;
  if (sheet.data.modules.some((m) => m.type === 'character' && m.data?.name)) return null;
  return (
    <section className="card" aria-labelledby="ddb-home-h" data-testid="ddb-home">
      <h2 id="ddb-home-h">Bring your character in</h2>
      <p className="small muted">Link your D&amp;D Beyond character and its stats, health, spells and attacks fill your sheet. You can update it any time from your sheet.</p>
      <div className="row"><Link className="btn primary" to={`/w/${info.slug}/sheet?import=1`}><i className="fa-solid fa-file-import" aria-hidden="true" /> Import from D&amp;D Beyond</Link></div>
    </section>
  );
}
