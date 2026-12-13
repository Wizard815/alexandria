// How a long text is scanned. The model reads 512 tokens at most, and truncating (or cutting into windows that do not
// overlap) misses an instruction that sits across a cut. So windows overlap: any instruction shorter than the overlap
// lies whole inside at least one window. The guard uses 128 tokens (ALX_SHIELD_OVERLAP; the model card's probe used a
// 53-token injection), so a long page costs about a third more than reading it once. The text's score is the highest
// attack score of any window.

/** Token windows: 510 tokens (plus <s> and </s>), each starting half a window after the last. */
export function tokenWindows(ids: number[], size = 510, step = 255): number[][] {
  if (ids.length <= size) return [ids];
  const out: number[][] = [];
  for (let start = 0; ; start += step) {
    out.push(ids.slice(start, start + size));
    if (start + size >= ids.length) break;
  }
  return out;
}

/**
 * Character windows, for a shield over an API (where the tokenizer is the server's): about 1,600 characters (~400
 * tokens of English, under the window for most languages; the server truncates the rest), half overlapping.
 */
export function charWindows(text: string, size = 1600, step = 800): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  for (let start = 0; ; start += step) {
    out.push(text.slice(start, start + size));
    if (start + size >= text.length) break;
  }
  return out;
}

export interface ShieldScore {
  /** BENIGN, INJECTION or JAILBREAK: the highest-scoring label of the worst window. */
  label: string;
  injection: number;
  jailbreak: number;
  /** 1 - benign of the worst window. */
  attack: number;
}

/** Labels → one score; the worst window wins. */
export function worstOf(windows: Record<string, number>[]): ShieldScore {
  let best: ShieldScore | null = null;
  for (const w0 of windows) {
    const w = Object.fromEntries(Object.entries(w0).map(([k, v]) => [k.toUpperCase(), v]));
    const inj = w.INJECTION ?? 0, jb = w.JAILBREAK ?? 0;
    const attack = 'BENIGN' in w ? Math.max(0, 1 - w.BENIGN) : inj + jb;
    if (best && attack <= best.attack) continue;
    const label = Object.entries(w).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'BENIGN';
    best = { label, injection: inj, jailbreak: jb, attack };
  }
  return best ?? { label: 'BENIGN', injection: 0, jailbreak: 0, attack: 0 };
}
