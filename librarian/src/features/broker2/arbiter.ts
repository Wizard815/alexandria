// The Arbiter's look at a broker question (the 'rerank' job: a small cross-encoder such as bge-reranker-v2-m3).
//
// core/brokerClassify.ts decides by words: which lines of what players can read, of the broker's own lines and of the
// GM-only text share the most words with the question. Words alone can be fooled: "who is Mr. 5 affiliated with?"
// meets the public line "leader of Change Coin" and the GM-only line "a shadowy syndicate…" about equally. The Arbiter
// reads the question against each line and scores how well that line ANSWERS it. Then:
//   - a GM-only line answers it clearly better than anything the broker may sell: it is a guarded secret (the GM names
//     the price or says no), even when the words said "shared";
//   - nothing the broker may sell really answers it: it goes to the GM too, like an unanswered why/how question;
//   - the words said "GM-only text fits better", the question asks for no hidden truth ("really", "secret"…), and a
//     sellable line answers it too: the public part is sold (held for the GM's review when the GM-only line answers it
//     clearly better). A guard of the Shogun is public, a
//     shadow syndicate is not: the GM-only line stays with the GM, and asking for it ("what syndicate is he REALLY in")
//     still goes to the GM;
//   - otherwise the word verdict stands, and a clear answer needs no model check for why/how questions.
// The GM-only lines never leave the server except to the rerank model (screened like any outgoing text) and to the GM.
// Without a rerank job, or when it is slow or fails, this returns null and the word verdict stands.
import type { Deps } from '../../app.ts';
import { hasJob, rerank } from '../../core/ai.ts';
import type { Classification } from '../../core/brokerClassify.ts';

export interface ArbiterView {
  /** 'secret': a GM-only line answers it better; 'unanswered': nothing sellable answers it; 'shared': a sellable line does. */
  verdict: 'secret' | 'unanswered' | 'shared';
  /** Best score (0-1) of a line the broker may sell, and of a GM-only line. */
  player: number;
  gm: number;
  /** The best line of each side (GM view only). */
  bestPlayer: string | null;
  bestGm: string | null;
  ms: number;
  reason: string;
}

const num = (v: string | undefined, def: number) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) ? n : def; };
/** A GM-only line that scores this much, and beats the best sellable line by MARGIN, makes it a secret. */
export const arbiterCuts = (env: Record<string, string | undefined> = process.env) => ({
  gm: num(env.ALX_ARBITER_BROKER_GM, 0.5),
  margin: num(env.ALX_ARBITER_BROKER_MARGIN, 0.15),
  // A sellable line below this does not answer the question.
  answer: num(env.ALX_ARBITER_BROKER_ANSWER, 0.05),
  // Words said "GM-only text fits better", but a sellable line answers it at least this well: the public part is sold
  // ("who is he affiliated with?" gets the guild everyone knows, not the hidden one). When the GM-only line answers it
  // clearly better, that sale waits for the GM's review (who may add to it, refuse or refund).
  public: num(env.ALX_ARBITER_BROKER_PUBLIC, 0.3),
  ms: num(env.ALX_ARBITER_BROKER_MS, 4000),
});

/** Rerank servers send probabilities (0-1) or raw logits (llama.cpp): logits become 0-1 scores. */
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Should the Arbiter look at this word verdict? A shared one, or a secret only because GM-only text fit the words better. */
export const arbiterLooks = (c: Classification) => c.verdict === 'shared' || (c.verdict === 'secret' && c.secretBy === 'gm-text' && !c.cue);

/** The word verdict a secret one turns into when the Arbiter finds the sellable line answers it (see the header). */
export const sellsPublicPart = (d: Deps, c: Classification, a: ArbiterView | null) => !!a && c.verdict === 'secret' && c.secretBy === 'gm-text' && !c.cue && a.player >= arbiterCuts(d.env).public;
/** The GM-only line answers it clearly better than the public part being sold: the GM looks before it is delivered. */
export const gmShouldReview = (d: Deps, a: ArbiterView | null) => !!a && a.gm > a.player + arbiterCuts(d.env).margin;

export async function arbiterJudge(d: Deps, question: string, c: Classification): Promise<ArbiterView | null> {
  if (!hasJob(d, 'rerank')) return null;
  const mine = (c.playerEvidence ?? []).slice(0, 4);
  // Classified lines never go to any model (core/levels.ts): only GM-level lines are weighed.
  const gm = (c.gmEvidence ?? []).filter((e) => e.level !== 'classified').slice(0, 4);
  if (!mine.length && !gm.length) return null;
  const cut = arbiterCuts(d.env);
  const docs = [...mine.map((u) => `${u.title}: ${u.text}`), ...gm.map((u) => `${u.title}: ${u.text}`)];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cut.ms);
  const t0 = performance.now();
  try {
    const hits = await rerank(d, question.slice(0, 500), docs.map((x) => x.slice(0, 1200)), {}, ctl.signal);
    // One answer is all probabilities or all raw logits (llama.cpp): a score outside 0-1 says which.
    const logits = hits.some((h) => h.score < 0 || h.score > 1);
    const score = new Map(hits.map((h) => [h.index, logits ? sigmoid(h.score) : h.score]));
    const best = (from: number, n: number) => { let b = -1, at = -1; for (let i = from; i < from + n; i++) { const s = score.get(i) ?? 0; if (s > b) { b = s; at = i; } } return { s: Math.max(0, b), at }; };
    const p = best(0, mine.length);
    const g = best(mine.length, gm.length);
    const ms = Math.round(performance.now() - t0);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const base = { player: r2(p.s), gm: r2(g.s), bestPlayer: p.at >= 0 ? docs[p.at] : null, bestGm: g.at >= 0 ? docs[g.at] : null, ms };
    if (gm.length && g.s >= cut.gm && g.s > p.s + cut.margin && p.s < cut.public) return { ...base, verdict: 'secret', reason: `The Arbiter: GM-only text on “${gm[g.at - mine.length].title}” answers it (${r2(g.s)}) better than anything the broker may sell (${r2(p.s)}).` };
    if (!mine.length || p.s < cut.answer) return { ...base, verdict: 'unanswered', reason: `The Arbiter: nothing the broker may sell answers it (best ${r2(p.s)}).` };
    return { ...base, verdict: 'shared', reason: `The Arbiter: “${mine[p.at].title}” answers it (${r2(p.s)}${gm.length ? `; GM-only best ${r2(g.s)}` : ''}).` };
  } catch {
    return null;
  } finally { clearTimeout(timer); }
}
