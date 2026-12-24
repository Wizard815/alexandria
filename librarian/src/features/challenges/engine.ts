// Scene challenges, the rules part: points toward a goal (crit +2, success +1, fail 0, crit fail -1), an
// opposition pool that grows each round or on failures (a chase, an alarm), thresholds that unlock along the way,
// and a DC that creeps up when the same skill is tried again. Pure functions; the routes keep only the log.

export const OUTCOMES = ['crit', 'success', 'fail', 'critfail'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OPP_RULES = ['none', 'perRound', 'onFail'] as const;
export type OppRule = (typeof OPP_RULES)[number];

export interface Skill { name: string; dc: number }
export interface Threshold { at: number; text: string }
export interface Setup {
  goal: number; oppRule: OppRule; oppGoal: number; oppPerRound: number; rounds: number;
  repeatStep: number; skills: Skill[]; thresholds: Threshold[];
}
export interface Entry { kind: 'check' | 'round' | 'adjust'; by?: string | null; skill?: string; dc?: number; total?: number | null; outcome?: Outcome; points?: number; opp?: number; at: string }
export interface Tally { points: number; opp: number; round: number; reached: number[]; result: 'won' | 'lost' | null; uses: Record<string, number> }

const POINTS: Record<Outcome, number> = { crit: 2, success: 1, fail: 0, critfail: -1 };

/** The outcome of a check: beat the DC by 10 is a crit, miss by 10 a crit fail; a natural 20 or 1 moves it one step. */
export function outcomeOf(total: number, dc: number, natural: 'high' | 'low' | null = null): Outcome {
  let i = total >= dc + 10 ? 0 : total >= dc ? 1 : total <= dc - 10 ? 3 : 2;
  if (natural === 'high') i = Math.max(0, i - 1);
  if (natural === 'low') i = Math.min(3, i + 1);
  return OUTCOMES[i];
}

/** What a check is worth: points toward the goal, and what it adds to the opposition. */
export function scoreOf(s: Pick<Setup, 'oppRule'>, o: Outcome): { points: number; opp: number } {
  if (s.oppRule === 'onFail') return { points: Math.max(0, POINTS[o]), opp: o === 'fail' ? 1 : o === 'critfail' ? 2 : 0 };
  return { points: POINTS[o], opp: 0 };
}

/** The DC for a skill now: its base, plus repeatStep for each earlier try of the same skill. */
export function dcFor(s: Setup, uses: Record<string, number>, skill: string): number {
  const base = s.skills.find((k) => k.name.toLowerCase() === skill.toLowerCase())?.dc ?? 15;
  return base + (uses[skill.toLowerCase()] ?? 0) * s.repeatStep;
}

/** Replay the log. The result is set the moment the goal or the opposition's goal is reached, or the rounds run out. */
export function tally(s: Setup, log: Entry[]): Tally {
  const t: Tally = { points: 0, opp: 0, round: 1, reached: [], result: null, uses: {} };
  for (const e of log) {
    if (t.result) break;
    if (e.kind === 'check') {
      if (e.skill) t.uses[e.skill.toLowerCase()] = (t.uses[e.skill.toLowerCase()] ?? 0) + 1;
      t.points = Math.max(0, t.points + (e.points ?? 0));
      t.opp = Math.max(0, t.opp + (e.opp ?? 0));
    } else if (e.kind === 'adjust') {
      t.points = Math.max(0, t.points + (e.points ?? 0));
      t.opp = Math.max(0, t.opp + (e.opp ?? 0));
    } else if (e.kind === 'round') {
      t.round++;
      if (s.oppRule === 'perRound') t.opp += s.oppPerRound;
      if (s.rounds > 0 && t.round > s.rounds && t.points < s.goal) t.result = 'lost';
    }
    for (const th of s.thresholds) if (t.points >= th.at && !t.reached.includes(th.at)) t.reached.push(th.at);
    if (t.points >= s.goal) t.result = 'won';
    else if (s.oppRule !== 'none' && s.oppGoal > 0 && t.opp >= s.oppGoal) t.result = 'lost';
  }
  return t;
}

/** Ready-made challenges (our own wording). Sizes follow the usual scale: quick 3-5 points, standard 7-10, long 15-25. */
export const TEMPLATES: Record<string, { title: string; about: string } & Setup> = {
  chase: {
    title: 'Chase', about: 'Reach the goal before the quarry gets away: it pulls ahead every round.',
    goal: 8, oppRule: 'perRound', oppGoal: 8, oppPerRound: 2, rounds: 0, repeatStep: 2,
    skills: [{ name: 'Athletics', dc: 13 }, { name: 'Acrobatics', dc: 13 }, { name: 'Perception', dc: 12 }, { name: 'Survival', dc: 14 }],
    thresholds: [{ at: 4, text: 'You close the gap: the quarry is in sight.' }],
  },
  montage: {
    title: 'Journey montage', about: 'A few rounds where everyone helps; get there in time.',
    goal: 6, oppRule: 'none', oppGoal: 0, oppPerRound: 0, rounds: 3, repeatStep: 2,
    skills: [{ name: 'Survival', dc: 12 }, { name: 'Nature', dc: 13 }, { name: 'Athletics', dc: 12 }, { name: 'Medicine', dc: 13 }],
    thresholds: [{ at: 3, text: 'Halfway there, and the weather turns.' }],
  },
  infiltration: {
    title: 'Infiltration', about: 'Get in unseen. Every failure raises the alarm.',
    goal: 10, oppRule: 'onFail', oppGoal: 5, oppPerRound: 0, rounds: 0, repeatStep: 2,
    skills: [{ name: 'Stealth', dc: 14 }, { name: 'Deception', dc: 14 }, { name: 'Sleight of Hand', dc: 15 }, { name: 'Perception', dc: 13 }],
    thresholds: [{ at: 4, text: 'Past the outer guards.' }, { at: 8, text: 'The inner door is in reach.' }],
  },
  research: {
    title: 'Research', about: 'Dig through books and rumours; each threshold gives a piece of the answer.',
    goal: 10, oppRule: 'none', oppGoal: 0, oppPerRound: 0, rounds: 4, repeatStep: 1,
    skills: [{ name: 'History', dc: 13 }, { name: 'Arcana', dc: 14 }, { name: 'Investigation', dc: 13 }, { name: 'Religion', dc: 14 }],
    thresholds: [{ at: 3, text: 'A first clue.' }, { at: 6, text: 'The name behind it.' }, { at: 10, text: 'The whole truth.' }],
  },
  influence: {
    title: 'Influence', about: 'Win someone over. Thresholds are how far they move.',
    goal: 8, oppRule: 'onFail', oppGoal: 4, oppPerRound: 0, rounds: 0, repeatStep: 2,
    skills: [{ name: 'Persuasion', dc: 15 }, { name: 'Insight', dc: 13 }, { name: 'Deception', dc: 16 }, { name: 'Intimidation', dc: 17 }],
    thresholds: [{ at: 4, text: 'They start to listen.' }, { at: 8, text: 'They agree.' }],
  },
  heist: {
    title: 'Heist', about: 'A long job in stages. Mistakes add up toward the alarm.',
    goal: 18, oppRule: 'onFail', oppGoal: 8, oppPerRound: 0, rounds: 0, repeatStep: 1,
    skills: [{ name: 'Stealth', dc: 15 }, { name: 'Thieves’ tools', dc: 15 }, { name: 'Deception', dc: 14 }, { name: 'Investigation', dc: 14 }, { name: 'Athletics', dc: 14 }],
    thresholds: [{ at: 5, text: 'Inside.' }, { at: 10, text: 'The vault.' }, { at: 15, text: 'The way out.' }],
  },
  custom: {
    title: 'Challenge', about: 'Your own: set the goal, skills and thresholds.',
    goal: 8, oppRule: 'none', oppGoal: 0, oppPerRound: 0, rounds: 0, repeatStep: 2, skills: [], thresholds: [{ at: 4, text: 'Halfway.' }],
  },
};

export const SIZES: Record<string, number> = { quick: 4, standard: 8, long: 20, epic: 35 };
