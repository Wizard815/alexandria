// The world spell list in the Compendium (features/compendium, part of the Base System): the world's own spells
// (homebrew and imports), the same rows the Codex and the MANA spell tree read. Spells copied in from a module the
// world already lists are not shown twice. Registered by this addon, so the Compendium never imports Spells.
import type { DB } from '../../core/db.ts';
import { all } from '../../core/db.ts';
import { featureSetting } from '../../core/policy.ts';
import { clip } from '../modules/format.ts';
import { addEntryProvider, spellType, type Entry } from '../compendium/store.ts';
import { catalog, editionOf, knownIds, setVersion, type WorldSpell } from './store.ts';
import { nameKey, spellLine } from './format.ts';

const spellSource = (s: WorldSpell) => `spells:${nameKey(s.source) || 'homebrew'}`;

addEntryProvider({
  prefix: 'spell:',
  order: 10,
  entries(db, worldId, v, ctx) {
    const moduleSpells = new Set(ctx.moduleSpells.map(nameKey));
    const moduleNames = new Set(ctx.moduleNames.map(nameKey));
    const pub = featureSetting<boolean>(v.settings, 'spellsPublicSrd') === true;
    const known = v.gm ? new Set<string>() : knownIds(db, worldId, v.accountId);
    return catalog(db, worldId, pub, { all: true })
      // The SRD 5.2.1 spells are the core module's own spells; listed again only when the core module is off.
      .filter((s) => !(s.id.startsWith('srd:') && moduleSpells.has(nameKey(s.name))))
      // A copy of a spell from a module the world shows anyway (fed into the Codex) is the same spell.
      .filter((s) => !(s.kind === 'import' && moduleSpells.has(nameKey(s.name)) && s.source && moduleNames.has(nameKey(s.source))))
      .filter((s) => v.gm || s.public || known.has(s.id))
      .map((s): Entry => ({
        id: `spell:${s.id}`, name: s.name, kind: 'spell', type: spellType(s.level, s.school), summary: clip(spellLine(s) + (s.text ? `. ${s.text.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ')}` : ''), 300),
        aliases: [], source: spellSource(s), sourceName: (s as { book?: string }).book || s.source || 'Homebrew',
        sourceType: s.id.startsWith('srd:') ? 'core' : s.id.startsWith('book:') ? 'book' : s.kind === 'import' ? 'import' : 'homebrew',
        ...(v.gm ? { public: s.public, editable: s.builtin ? undefined : ('spell' as const) } : {}),
      }));
  },
  editions: (db: DB, worldId: string) => new Map(catalog(db, worldId, false, { all: true }).map((s) => [`spell:${s.id}`, editionOf(s)])),
  // The Codex's own say (Alternatives there): its main copy, and copies it allows.
  picks: (db, worldId) => all<{ spell_id: string; role: 'main' | 'allowed' }>(db, 'SELECT spell_id, role FROM spells_versions WHERE world_id = ?', worldId).map((c) => ({ id: `spell:${c.spell_id}`, role: c.role })),
  // A pick in the Compendium: the Codex follows, so both show the same version.
  setVersion: (db, worldId, e, role) => setVersion(db, worldId, e.name, e.id.slice(6), role),
  detail(db, worldId, e, v) {
    const s = catalog(db, worldId, false, { all: true }).find((x) => x.id === e.id.slice(6));
    if (!s) return null;
    const facts = [`*${spellType(s.level, s.school)}${s.ritual ? ' (ritual)' : ''}*`, `**Casting time:** ${s.castingTime || '—'}`, `**Range:** ${s.range || '—'}`, `**Components:** ${[s.components.v && 'V', s.components.s && 'S', s.components.m && `M${s.material ? ` (${s.material})` : ''}`].filter(Boolean).join(', ') || '—'}`, `**Duration:** ${s.concentration ? 'Concentration, ' : ''}${s.duration || '—'}`, s.classes.length ? `**Classes:** ${s.classes.join(', ')}` : ''].filter(Boolean).join('  \n');
    return { text: `${facts}\n\n${s.text}`, data: { level: s.level, school: s.school, classes: s.classes, spellId: s.id, ...(v.gm ? { gmNotes: s.gmNotes } : {}) }, attribution: s.attribution };
  },
});
