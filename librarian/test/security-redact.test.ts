// The ways a GM really writes "not for players" in Markdown, and what the player and AI copies keep (core/policy.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactMarkdown } from '../src/core/policy.ts';

const S = 'ZSECRET';
const HIDDEN: Record<string, string> = {
  nested: `a\n\n<!-- gm -->\nx\n<!-- secret -->\ny\n<!-- /secret -->\n${S}\n<!-- /gm -->\nend`,
  nestedSame: `a\n\n<!-- gm -->\nx\n<!-- gm -->\ny\n<!-- /gm -->\n${S}\n<!-- /gm -->\nend`,
  oldWord: `a\n\n<!-- dm -->\n${S}\n<!-- /gm -->\nend`,
  note: `a\n\n<!-- gm note -->\n${S}\n<!-- /gm -->\nend`,
  only: `a\n\n<!-- gm-only -->\n${S}\n`,
  labelled: `a\n\n<!-- gm: the lich -->\n${S}\n<!-- /gm -->\nend`,
  comment: `a\n\n<!-- gm: ${S} -->\nend`,
  unclosed: `a\n\n<!-- gm -->\n${S}`,
  percentOpen: `a\n\n%%\n${S}\n`,
  percentStray: `a 1%% b\n\n<!-- gm -->\nx 3%% y\n${S}\n<!-- /gm -->\nend`,
  percentTwoRegions: `a\n\n<!-- gm -->\n100%% sure\n<!-- /gm -->\nmid\n\n<!-- gm -->\n${S} 5%%\n<!-- /gm -->\nend`,
  colon: `a\n\n## GM notes:\n${S}\n`,
  bold: `a\n\n## **GM notes**\n${S}\n`,
  closedHashes: `a\n\n## GM notes ##\n${S}\n`,
  indented: `a\n\n  ## GM notes\n${S}\n`,
  underlined: `a\n\nGM notes\n--------\n${S}\n\n---\n${S}\n`,
  longFence: `a\n\n## GM notes\n\`\`\`\`\n\`\`\`\n# comment\n\`\`\`\`\n${S}\n`,
  openFence: `a\n\n\`\`\`\ncode\n\n## GM notes\n${S}\n`,
  size: `a\n\n> [!secret|wide] T\n> ${S}\n\nend`,
  underscore: `a\n\n> [!gm_only]\n> ${S}\n\nend`,
  plural: `a\n\n> [!secrets]\n> ${S}\n\nend`,
  spaced: `a\n\n> [!gm note]\n> ${S}\n\nend`,
  lazy: `a\n\n> [!secret]\n> x\n${S}\n\nend`,
};

test('TestRedact_EveryWayToMarkAGmPartIsHidden', () => {
  for (const [k, md] of Object.entries(HIDDEN)) {
    const p = redactMarkdown(md, 'player');
    assert.ok(!p.includes(S), `${k}: ${p}`);
    assert.ok(p.startsWith('a'), `${k}: the text before stays`);
    // Like Obsidian, a %% left open hides everything after it.
    if (/end$/.test(md) && k !== 'percentStray') assert.match(p, /end$/m, `${k}: the text after stays`);
  }
});

test('TestRedact_NestedClassifiedStaysOutOfTheAiCopy', () => {
  const md = `a\n\n<!-- classified -->\nx\n<!-- classified -->\ny\n<!-- /classified -->\n${S}\n<!-- /classified -->\nend`;
  for (const who of ['ai', 'broker', 'player'] as const) assert.ok(!redactMarkdown(md, who).includes(S), who);
});

test('TestRedact_PublicTextIsLeftAlone', () => {
  const keep: string[] = [
    'a\n\n<!-- a plain comment -->\n\nshown',
    'a\n\n<!-- secret-ballot results: see below -->\n\nshown',
    'a\n\n> [!note] Rumour\n> text\nshown',
    'a\n\n> [!secret]\n> x\n\nshown',
    'a\n\n> [!secret]\n> x\n- shown',
    '## GM notes\nx\n\n## The harbour\nshown',
    '```\n## GM notes\n```\nshown',
    'The secret society\n---\nshown',
    '<!-- gm -->x<!-- /gm -->shown',
    '## The GMs of old\nshown',
  ];
  for (const md of keep) assert.ok(redactMarkdown(md, 'player').includes('shown'), md);
  // What a model may read keeps the GM's part.
  assert.ok(redactMarkdown(HIDDEN.nested, 'ai').includes(S));
});
