// The Prompt Shield's model, run on the gateway's CPU in plain TypeScript (no packages): a BERT encoder for sequence
// classification read from model.safetensors (FP32). Muse-Prompt-Shield-1.5-25M is 6 layers, hidden 384, 12 heads,
// intermediate 1536; the sizes come from config.json, so another BERT classifier of the same shape works too.
//
// One window at a time, no padding or masks. About 0.1 s for a chat message and about 5 s for a full 512-token window on
// one core, which is why the runner spreads windows over worker threads (worker.ts) that share one copy of the weights.

export interface BertConfig {
  hidden_size: number; num_hidden_layers: number; num_attention_heads: number; intermediate_size: number;
  max_position_embeddings: number; layer_norm_eps?: number; hidden_act?: string; id2label?: Record<string, string>;
}

type T = Float32Array;
interface Layer { q: T; qb: T; k: T; kb: T; v: T; vb: T; ao: T; aob: T; ln1g: T; ln1b: T; i: T; ib: T; o: T; ob: T; ln2g: T; ln2b: T }

/** Reads a safetensors file into named FP32 arrays. */
export function readSafetensors(buf: Uint8Array): Map<string, { shape: number[]; data: T }> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = Number(dv.getBigUint64(0, true));
  const head = JSON.parse(new TextDecoder().decode(buf.subarray(8, 8 + n)));
  const base = 8 + n;
  const out = new Map<string, { shape: number[]; data: T }>();
  for (const [name, t] of Object.entries<any>(head)) {
    if (name === '__metadata__') continue;
    if (t.dtype !== 'F32') throw new Error(`Prompt Shield: ${name} is ${t.dtype}; the built-in runner reads F32 weights only`);
    const [a, b] = t.data_offsets as [number, number];
    const at = buf.byteOffset + base + a;
    // A view when the data is 4-byte aligned (safetensors pads its header to 8, so it is), so worker threads can share
    // one copy of the weights; a copy otherwise.
    const data = at % 4 === 0 ? new Float32Array(buf.buffer as ArrayBuffer, at, (b - a) / 4) : (() => { const c = buf.slice(base + a, base + b); return new Float32Array(c.buffer, c.byteOffset, (b - a) / 4); })();
    out.set(name, { shape: t.shape, data });
  }
  return out;
}

// erf, Abramowitz and Stegun 7.1.26 (error below 1.5e-7): enough for GELU.
function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/**
 * y[t, o] = x[t, :] · W[o, :] + b[o]. W is [out, in] as PyTorch stores it, so each dot product reads two rows. Four
 * rows of x against two rows of W at a time, so each load is used several times (about 3x faster than one by one).
 */
function linear(x: T, rows: number, inDim: number, W: T, b: T, outDim: number): T {
  const y = new Float32Array(rows * outDim);
  let r = 0;
  for (; r + 3 < rows; r += 4) {
    const x0 = r * inDim, x1 = x0 + inDim, x2 = x1 + inDim, x3 = x2 + inDim;
    let o = 0;
    for (; o + 1 < outDim; o += 2) {
      const w0 = o * inDim, w1 = w0 + inDim;
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0, c0 = 0, c1 = 0, c2 = 0, c3 = 0;
      for (let i = 0; i < inDim; i++) {
        const u = W[w0 + i], v = W[w1 + i];
        const p0 = x[x0 + i], p1 = x[x1 + i], p2 = x[x2 + i], p3 = x[x3 + i];
        a0 += p0 * u; a1 += p1 * u; a2 += p2 * u; a3 += p3 * u;
        c0 += p0 * v; c1 += p1 * v; c2 += p2 * v; c3 += p3 * v;
      }
      const bo = b[o], bv = b[o + 1];
      y[r * outDim + o] = a0 + bo; y[(r + 1) * outDim + o] = a1 + bo; y[(r + 2) * outDim + o] = a2 + bo; y[(r + 3) * outDim + o] = a3 + bo;
      y[r * outDim + o + 1] = c0 + bv; y[(r + 1) * outDim + o + 1] = c1 + bv; y[(r + 2) * outDim + o + 1] = c2 + bv; y[(r + 3) * outDim + o + 1] = c3 + bv;
    }
    for (; o < outDim; o++) for (let k = 0; k < 4; k++) y[(r + k) * outDim + o] = dot(x, (r + k) * inDim, W, o * inDim, inDim) + b[o];
  }
  for (; r < rows; r++) for (let o = 0; o < outDim; o++) y[r * outDim + o] = dot(x, r * inDim, W, o * inDim, inDim) + b[o];
  return y;
}

function dot(x: T, xo: number, W: T, wo: number, n: number): number {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, i = 0;
  for (; i + 3 < n; i += 4) { s0 += x[xo + i] * W[wo + i]; s1 += x[xo + i + 1] * W[wo + i + 1]; s2 += x[xo + i + 2] * W[wo + i + 2]; s3 += x[xo + i + 3] * W[wo + i + 3]; }
  for (; i < n; i++) s0 += x[xo + i] * W[wo + i];
  return s0 + s1 + s2 + s3;
}

function layerNorm(x: T, rows: number, dim: number, g: T, b: T, eps: number) {
  for (let r = 0; r < rows; r++) {
    const o = r * dim;
    let mean = 0;
    for (let i = 0; i < dim; i++) mean += x[o + i];
    mean /= dim;
    let v = 0;
    for (let i = 0; i < dim; i++) { const d = x[o + i] - mean; v += d * d; }
    const inv = 1 / Math.sqrt(v / dim + eps);
    for (let i = 0; i < dim; i++) x[o + i] = (x[o + i] - mean) * inv * g[i] + b[i];
  }
}

export class BertClassifier {
  readonly labels: string[];
  readonly maxTokens: number;
  private H: number; private heads: number; private I: number; private eps: number;
  private word: T; private pos: T; private type0: T; private elnG: T; private elnB: T;
  private layers: Layer[] = [];
  private poolW: T | null; private poolB: T | null; private clsW: T; private clsB: T;

  constructor(cfg: BertConfig, weights: Map<string, { shape: number[]; data: T }>) {
    const w = (name: string): T => {
      const t = weights.get(name) ?? weights.get(name.replace(/^bert\./, ''));
      if (!t) throw new Error(`Prompt Shield: the model has no ${name}`);
      return t.data;
    };
    if (cfg.hidden_act && cfg.hidden_act !== 'gelu') throw new Error(`Prompt Shield: hidden_act ${cfg.hidden_act} is not handled (gelu only)`);
    this.H = cfg.hidden_size; this.heads = cfg.num_attention_heads; this.I = cfg.intermediate_size;
    this.eps = cfg.layer_norm_eps ?? 1e-12; this.maxTokens = cfg.max_position_embeddings;
    this.word = w('bert.embeddings.word_embeddings.weight');
    this.pos = w('bert.embeddings.position_embeddings.weight');
    this.type0 = w('bert.embeddings.token_type_embeddings.weight').subarray(0, this.H);
    this.elnG = w('bert.embeddings.LayerNorm.weight'); this.elnB = w('bert.embeddings.LayerNorm.bias');
    for (let l = 0; l < cfg.num_hidden_layers; l++) {
      const p = `bert.encoder.layer.${l}.`;
      this.layers.push({
        q: w(p + 'attention.self.query.weight'), qb: w(p + 'attention.self.query.bias'),
        k: w(p + 'attention.self.key.weight'), kb: w(p + 'attention.self.key.bias'),
        v: w(p + 'attention.self.value.weight'), vb: w(p + 'attention.self.value.bias'),
        ao: w(p + 'attention.output.dense.weight'), aob: w(p + 'attention.output.dense.bias'),
        ln1g: w(p + 'attention.output.LayerNorm.weight'), ln1b: w(p + 'attention.output.LayerNorm.bias'),
        i: w(p + 'intermediate.dense.weight'), ib: w(p + 'intermediate.dense.bias'),
        o: w(p + 'output.dense.weight'), ob: w(p + 'output.dense.bias'),
        ln2g: w(p + 'output.LayerNorm.weight'), ln2b: w(p + 'output.LayerNorm.bias'),
      });
    }
    this.poolW = weights.get('bert.pooler.dense.weight')?.data ?? null;
    this.poolB = weights.get('bert.pooler.dense.bias')?.data ?? null;
    this.clsW = w('classifier.weight'); this.clsB = w('classifier.bias');
    const n = this.clsB.length;
    this.labels = Array.from({ length: n }, (_, i) => cfg.id2label?.[String(i)] ?? `LABEL_${i}`);
  }

  /** Probabilities per label for one sequence of token ids (with <s> and </s>). */
  classify(ids: number[]): number[] {
    const H = this.H, n = Math.min(ids.length, this.maxTokens);
    let x: T = new Float32Array(n * H);
    for (let t = 0; t < n; t++) {
      const wo = ids[t] * H, po = t * H, xo = t * H;
      for (let i = 0; i < H; i++) x[xo + i] = this.word[wo + i] + this.pos[po + i] + this.type0[i];
    }
    layerNorm(x, n, H, this.elnG, this.elnB, this.eps);
    for (const L of this.layers) x = this.layer(x, n, L);
    // Pooler (tanh of a dense layer on <s>), then the classifier.
    let cls: T = x.subarray(0, H);
    if (this.poolW && this.poolB) { cls = linear(cls, 1, H, this.poolW, this.poolB, H); for (let i = 0; i < H; i++) cls[i] = Math.tanh(cls[i]); }
    const logits = linear(cls, 1, H, this.clsW, this.clsB, this.clsB.length);
    const m = Math.max(...logits);
    const e = [...logits].map((v) => Math.exp(v - m));
    const sum = e.reduce((a, b) => a + b, 0);
    return e.map((v) => v / sum);
  }

  private layer(x: T, n: number, L: Layer): T {
    const H = this.H, nh = this.heads, dh = H / nh, scale = 1 / Math.sqrt(dh);
    const q = linear(x, n, H, L.q, L.qb, H), k = linear(x, n, H, L.k, L.kb, H), v = linear(x, n, H, L.v, L.vb, H);
    const ctx = new Float32Array(n * H);
    const sc = new Float32Array(n);
    for (let h = 0; h < nh; h++) {
      const ho = h * dh;
      for (let i = 0; i < n; i++) {
        const qo = i * H + ho;
        let m = -Infinity;
        for (let j = 0; j < n; j++) {
          const ko = j * H + ho;
          let s = 0;
          for (let e = 0; e < dh; e++) s += q[qo + e] * k[ko + e];
          s *= scale; sc[j] = s; if (s > m) m = s;
        }
        let sum = 0;
        for (let j = 0; j < n; j++) { const e = Math.exp(sc[j] - m); sc[j] = e; sum += e; }
        const co = i * H + ho;
        for (let j = 0; j < n; j++) {
          const p = sc[j] / sum, vo = j * H + ho;
          for (let e = 0; e < dh; e++) ctx[co + e] += p * v[vo + e];
        }
      }
    }
    const a = linear(ctx, n, H, L.ao, L.aob, H);
    for (let i = 0; i < a.length; i++) a[i] += x[i];
    layerNorm(a, n, H, L.ln1g, L.ln1b, this.eps);
    const mid = linear(a, n, H, L.i, L.ib, this.I);
    for (let i = 0; i < mid.length; i++) { const z = mid[i]; mid[i] = 0.5 * z * (1 + erf(z / Math.SQRT2)); }
    const out = linear(mid, n, this.I, L.o, L.ob, H);
    for (let i = 0; i < out.length; i++) out[i] += a[i];
    layerNorm(out, n, H, L.ln2g, L.ln2b, this.eps);
    return out;
  }
}
