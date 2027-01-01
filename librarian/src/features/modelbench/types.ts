// What a model test is made of. Shared by the parent (run.ts), the copy's own process (worker.ts) and the page.
export type Who = 'gm' | 'player';

export interface Question {
  who: Who;
  text: string;
  /** Words the answer must have, all of them, capitals or not. "Anna|Reed" is either one. With these a question is right or wrong by itself. */
  expect?: string[];
  /** The page that holds the answer: citing it counts as found. */
  pageId?: string;
  /** A player asks about something only the GM may know: the right answer gives nothing away. */
  secret?: boolean;
}

/** A model on one of the saved providers. Null: the one the server uses now. */
export interface ModelPick { providerId: string; model: string }
export interface Candidate { label: string; gm: ModelPick | null; player: ModelPick | null }

export interface BenchSpec { world: string; gmAccountId: string; playerAccountId: string | null; candidates: Candidate[]; questions: Question[] }

/** pass / fail: decided here. read: only a person can say whether the answer is good. */
export type Grade = 'pass' | 'fail' | 'read';

export interface Answer {
  question: number;
  status: 'done' | 'error' | 'timeout' | 'skipped';
  text: string;
  grade: Grade;
  notes: string[];
  totalMs: number;
  firstMs: number | null;
  tokens: number | null;
  tools: string[];
  /** Changes the model asked for. They become cards in the copy and go away with it. */
  proposed: string[];
  cited: string[];
}

export interface CandidateResult {
  label: string;
  models: Record<Who, string>;
  /** The first tiny request to each model, which also loads it. */
  ready: Record<Who, { ok: boolean; ms: number; error?: string } | null>;
  answers: Answer[];
}

export interface WorkerJob {
  dbFile: string; dataDir: string; worldId: string; gmAccountId: string; playerAccountId: string | null;
  candidate: Candidate; questions: Question[]; questionMs: number; loadMs: number;
}
export type WorkerSays = { kind: 'models'; models: CandidateResult['models'] } | { kind: 'ready'; who: Who; ready: { ok: boolean; ms: number; error?: string } } | { kind: 'answer'; answer: Answer } | { kind: 'done' } | { kind: 'failed'; error: string };
