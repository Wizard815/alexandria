// The Prompt Shield's tokenizer, read from the model's own tokenizer.json: a Hugging Face Unigram (SentencePiece-style)
// model with no normalizer, a Metaspace pre-tokenizer (spaces become "▁", one is put in front unless the text starts
// with a space, a split before each "▁")
// and a <s> … </s> template. Written here so the built-in runner needs no packages; test/promptshield.test.ts checks it
// against the ids the reference tokenizer gives.
//
// Unigram: each word is cut into the pieces whose log-probabilities add up highest (Viterbi over code points). A code
// point no piece covers becomes <unk> with the lowest score minus 10, and unknowns next to each other become one.

export interface TokenizerJson {
  added_tokens?: { id: number; content: string; special?: boolean }[];
  model: { type: string; unk_id: number | null; vocab: [string, number][] };
  pre_tokenizer?: { type?: string; replacement?: string; prepend_scheme?: string } | null;
  normalizer?: unknown;
}

const UNK_PENALTY = 10;
const SPACE = '▁';

export class UnigramTokenizer {
  private pieces = new Map<string, { id: number; score: number }>();
  private maxLen = 1;
  private unkId: number;
  private unkScore: number;
  private specials: { content: string; id: number }[];
  readonly bos: number;
  readonly eos: number;
  readonly pad: number;

  constructor(j: TokenizerJson) {
    if (j.model?.type !== 'Unigram') throw new Error(`Prompt Shield: expected a Unigram tokenizer, got ${j.model?.type}`);
    if (j.normalizer) throw new Error('Prompt Shield: this tokenizer has a normalizer the built-in runner does not handle');
    let min = Infinity;
    j.model.vocab.forEach(([p, s], id) => {
      if (!this.pieces.has(p)) this.pieces.set(p, { id, score: s });
      const n = [...p].length;
      if (n > this.maxLen) this.maxLen = n;
      if (s < min) min = s;
    });
    this.unkId = j.model.unk_id ?? 0;
    this.unkScore = min - UNK_PENALTY;
    // Special tokens are cut out of the text before anything else (longest first, so "</s>" wins over "<s>").
    this.specials = (j.added_tokens ?? []).filter((t) => t.special).map((t) => ({ content: t.content, id: t.id })).sort((a, b) => b.content.length - a.content.length);
    const idOf = (c: string, def: number) => j.added_tokens?.find((t) => t.content === c)?.id ?? this.pieces.get(c)?.id ?? def;
    this.bos = idOf('<s>', 2);
    this.eos = idOf('</s>', 3);
    this.pad = idOf('<pad>', 0);
  }

  /** Token ids without <s> and </s>. */
  encode(text: string): number[] {
    const out: number[] = [];
    for (const part of this.splitSpecials(text)) {
      if (typeof part === 'number') { out.push(part); continue; }
      if (!part) continue;
      // Metaspace, prepend "always" (unless it already starts with one), split: every space is a "▁" that starts a word.
      const m = part.replaceAll(' ', SPACE);
      const s = m.startsWith(SPACE) ? m : SPACE + m;
      let start = 0;
      const cps = [...s];
      for (let i = 1; i <= cps.length; i++) {
        if (i === cps.length || cps[i] === SPACE) { this.viterbi(cps.slice(start, i), out); start = i; }
      }
    }
    return out;
  }

  /** <s> ids </s>, cut to `max` in all. */
  encodeForModel(text: string, max = 512): number[] {
    return [this.bos, ...this.encode(text).slice(0, Math.max(0, max - 2)), this.eos];
  }

  private splitSpecials(text: string): (string | number)[] {
    if (!this.specials.length) return [text];
    const out: (string | number)[] = [];
    let i = 0, from = 0;
    while (i < text.length) {
      const hit = text[i] === '<' || text[i] === '[' ? this.specials.find((t) => text.startsWith(t.content, i)) : undefined;
      if (hit) { out.push(text.slice(from, i), hit.id); i += hit.content.length; from = i; } else i++;
    }
    out.push(text.slice(from));
    return out;
  }

  private viterbi(cps: string[], out: number[]) {
    const n = cps.length;
    const best = new Float64Array(n + 1).fill(-Infinity);
    const back = new Int32Array(n + 1).fill(-1);
    const ids = new Int32Array(n + 1).fill(-1);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      if (best[i] === -Infinity) continue;
      let any = false;
      let piece = '';
      for (let len = 1; len <= this.maxLen && i + len <= n; len++) {
        piece += cps[i + len - 1];
        const p = this.pieces.get(piece);
        if (!p) continue;
        if (len === 1) any = true;
        const s = best[i] + p.score;
        if (s > best[i + len]) { best[i + len] = s; back[i + len] = i; ids[i + len] = p.id; }
      }
      if (!any) {
        const s = best[i] + this.unkScore;
        if (s > best[i + 1]) { best[i + 1] = s; back[i + 1] = i; ids[i + 1] = this.unkId; }
      }
    }
    const path: number[] = [];
    for (let at = n; at > 0; at = back[at]) path.push(ids[at]);
    path.reverse();
    let prev = -1;
    for (const id of path) {
      if (id === this.unkId && prev === this.unkId) continue; // unknowns next to each other become one
      out.push(id);
      prev = id;
    }
  }
}
