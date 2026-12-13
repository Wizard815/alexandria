// Pre-flight steps: what the Game Master's "Pre-flight" button gets ready before a session, without starting it.
//
// A step is one line on the check list. Built-in steps live in builtins.ts (models, reading the library, table
// checks). Another feature adds its own by calling registerPreflightStep() when its index.ts loads, so the session
// cache, a Squire warm-up or a mod can join the list without this folder knowing about it.
import type { Deps } from '../../app.ts';

export type StepState = 'wait' | 'run' | 'ok' | 'warn' | 'fail' | 'skip';

/** One line under a step: a model, a count, a thing to fix. */
export interface StepLine {
  text: string; state?: StepState; link?: string;
  /** Set when this one line can be checked again on its own (a model): the GM's refresh button on the line. */
  key?: string;
}

export interface StepView {
  id: string; label: string; state: StepState;
  /** One short sentence: what it found or what it is doing. */
  note?: string;
  lines?: StepLine[];
  /** A GM page that fixes it (path under /w/:world/gm). */
  link?: string;
  /** 0..1 while it runs, when it can tell. */
  progress?: number;
}

export interface StepCtx {
  d: Deps;
  worldId: string;
  /** Show progress while the step runs (the list is pushed to the GM's pages). */
  update: (patch: Partial<Omit<StepView, 'id' | 'label'>>) => void;
  /** True once a newer pre-flight started or the GM stood down: stop waiting and return. */
  stale: () => boolean;
  /**
   * This step as the last pre-flight left it, when this is a redo. A step with keyed lines checks again only the lines
   * that were not ok (or just `line`), and keeps the rest as they were.
   */
  prev?: StepView;
  /** Check only this line (its key): the refresh button on one line. */
  line?: string;
}

export interface PreflightStep {
  id: string;
  label: string;
  /** Lower first. Built-ins: models 10, reading 30, table 50. */
  order: number;
  /** Wait for these steps to finish first (by id), e.g. ['models'] before anything that calls a model. */
  after?: string[];
  /** Not listed at all when false (a feature switched off for this world, say). */
  when?: (d: Deps, worldId: string) => boolean;
  /** Do the work, then say how it went. May take minutes (models loading); call update() as it goes. */
  run: (c: StepCtx) => Promise<Omit<StepView, 'id' | 'label'>>;
}

const steps = new Map<string, PreflightStep>();

/** Add (or replace) a step. Call it once, when the feature's module loads. */
export function registerPreflightStep(s: PreflightStep): void { steps.set(s.id, s); }

export const preflightSteps = (d: Deps, worldId: string): PreflightStep[] =>
  [...steps.values()].filter((s) => { try { return s.when ? s.when(d, worldId) : true; } catch { return false; } }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

/** Tests: forget steps other features added. */
export const forgetSteps = (keep: (id: string) => boolean) => { for (const id of [...steps.keys()]) if (!keep(id)) steps.delete(id); };
