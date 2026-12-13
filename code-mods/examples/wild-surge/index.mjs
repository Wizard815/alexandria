// An example code mod (docs/CODE_MODS.md). The default export is a Feature, the same contract as Alexandria's own
// parts (librarian/src/features/types.ts). This one ships a house rule (so the GM turns it on per world under Mods),
// hooks a roll to do what a data rule cannot (roll on its own table), and adds a route.
import { randomInt } from 'node:crypto';

const SURGES = [
  'Your hair turns a vivid blue for the next hour.',
  'A harmless burst of butterflies fills a 10-foot cube around you.',
  'You glow with dim light in a 10-foot radius for a minute.',
  'You turn into a potted plant until the start of your next turn.',
  'Each creature within 30 feet regains 1d6 hit points.',
  'You cast Fog Cloud centred on yourself.',
  'You teleport up to 60 feet to a spot you can see.',
  'For the next minute you can only speak in rhyme.',
];

export default {
  id: 'wild-surge',
  houseRules: [{
    kit: 2, id: 'wild-surge', name: 'Wild magic surges', version: '1.0.0', author: 'Alexandria',
    summary: 'A natural 1 on a spell attack makes a wild magic surge, rolled by Alexandria.',
    rules: [{ term: 'Wild magic surge (house rule)', text: 'When you roll a **natural 1 on a spell attack**, magic surges: Alexandria rolls on the surge table and posts what happens.' }],
    assistant: { words: ['wild magic', 'surge'], gm: 'Wild magic surges are on: a natural 1 on a spell attack rolls on the surge table by itself.', player: 'At this table a natural 1 on a spell attack makes a wild magic surge.' },
  }],
  // Runs only in worlds where the rule above is on.
  hooks: (_d, kit) => ({
    roll(worldId, roll) {
      const d20 = roll.terms.find((t) => /d20/.test(t.term));
      if (!d20 || d20.dice[0] !== 1 || !/\bspell\b/i.test(roll.note)) return null;
      const n = randomInt(0, SURGES.length);
      return { roll, after: [() => kit.chat(worldId, `Wild magic surge! ${SURGES[n]}`)] };
    },
  }),
  // GET /api/worlds/:world/codemods/wild-surge/table
  worldRoutes: (d) => {
    const r = d.Router();
    r.get('/table', (_req, res) => { res.json({ surges: SURGES }); });
    return r;
  },
};
