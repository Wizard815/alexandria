// The Architect: a model that steers the living world day by day, with the GM (owner, 2026-12-18: "autolife needs a LLM
// working as its architect as it goes, so autolife will depend on LLMs"). The simulation stays the only truth: the
// Architect reads a brief of what happened (sidecar GET brief), then proposes moves, and every move goes through the
// Director (act, goal, beat), which keeps the world's own rules and protections. Nothing it says becomes true by itself.
//
// How it runs: when the world lives days (sync, from the world clock), it lives them in steps of `every` days; after
// each step the Architect reads that step's brief and answers { summary, hooks, moves }. The GM's mode decides what
// happens to the moves:
//   off      it doesn't run
//   suggest  every move waits for the GM (Living world → Architect: approve or deny)
//   half     small nudges happen at once (a thought, a memory, a mood, someone setting off, a goal to go or meet);
//            big ones wait for the GM (a death, a war, a town changing hands, a new lord, an assassin, a story beat)
//   auto     it all happens; the GM reads the log
// The GM's story notes (intent) go into every call: what the story is building toward, what must not happen.
// Model calls go through Alexandria (d.ai, core/ai.ts: the GM's model job by default, its queue and fallbacks). A
// sync makes at most MAX_CALLS calls; longer gaps live the rest in one go and say so.

export const MODES = ['off', 'suggest', 'half', 'auto'];
const ACTS = new Set(['thought', 'memory', 'mood', 'move', 'join', 'marry', 'money', 'trait', 'aggression', 'unrest', 'war', 'peace', 'owner', 'set_lord', 'death', 'assassinate']);
const BIG_ACTS = new Set(['death', 'assassinate', 'war', 'peace', 'owner', 'set_lord', 'join', 'marry']);
const GOALS = new Set(['go', 'meet', 'marry', 'join', 'kill']);
const BIG_GOALS = new Set(['kill', 'marry', 'join']);
const MAX_CALLS = 12;
const JOBS = ['gm', 'alt', 'chat'];

export const ARCHITECT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS auto_life_architect (
    world_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'half',
    every INTEGER NOT NULL DEFAULT 7,
    max_moves INTEGER NOT NULL DEFAULT 3,
    intent TEXT NOT NULL DEFAULT '',
    job TEXT NOT NULL DEFAULT 'gm',
    last_day INTEGER
  );
  CREATE TABLE IF NOT EXISTS auto_life_moves (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id TEXT NOT NULL,
    run_id INTEGER,
    day INTEGER NOT NULL,
    op TEXT NOT NULL,
    body TEXT NOT NULL,
    why TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL,
    state TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS auto_life_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id TEXT NOT NULL,
    day INTEGER NOT NULL,
    date TEXT NOT NULL DEFAULT '',
    since_day INTEGER NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    hooks TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    at TEXT NOT NULL
  );
`;

const now = () => new Date().toISOString();

/** A move's size: big ones wait for the GM in half mode. */
export function sizeOf(m) {
  if (m.op === 'beat') return 'big';
  if (m.op === 'goal') return BIG_GOALS.has(m.body.kind) ? 'big' : 'small';
  return BIG_ACTS.has(m.body.kind) ? 'big' : 'small';
}

/** The model's moves, checked: only Director steps the Architect may take, with their fields. Bad ones are dropped. */
export function cleanMoves(raw, max) {
  const out = [];
  for (const m of Array.isArray(raw) ? raw : []) {
    if (!m || typeof m !== 'object') continue;
    const why = String(m.why ?? '').slice(0, 300);
    const secret = m.secret === true;
    if (m.op === 'act' && ACTS.has(m.kind) && m.args && typeof m.args === 'object') {
      const args = { ...m.args };
      delete args.force; // the Architect never overrides the world's protections
      out.push({ op: 'act', body: { kind: m.kind, args, why, secret }, why });
    } else if (m.op === 'goal' && GOALS.has(m.kind) && typeof m.agent === 'string' && typeof m.target === 'string') {
      out.push({ op: 'goal', body: { agent: m.agent, kind: m.kind, target: m.target, why, secret, ...(Number.isInteger(m.by_day) ? { by_day: m.by_day } : {}) }, why });
    } else if (m.op === 'beat' && typeof m.text === 'string' && m.text.trim()) {
      const body = { text: m.text.slice(0, 300), why, secret };
      for (const k of ['in_days', 'place', 'roles', 'do', 'protect']) if (m[k] !== undefined) body[k] = m[k];
      if (!Number.isInteger(body.in_days) || body.in_days < 1) body.in_days = 14;
      out.push({ op: 'beat', body, why });
    }
    if (out.length >= max) break;
  }
  return out.map((x) => ({ ...x, size: sizeOf(x) }));
}

const SYSTEM = `You are the Architect of a living world for a tabletop role-playing game. A simulation runs the world day by day: people, towns, sides, markets, wars, plots. It is the only truth. You read what it did and steer it a little, so the world stays alive, surprising and useful to the Game Master's story.

Rules:
- Never decide what the players' characters do, think or know. You steer the world around them.
- Follow the Game Master's story notes. Never break what they say must not happen.
- Prefer small nudges: a thought (someone's opinion of someone, with a reason), a memory, a mood, a goal (go somewhere, meet someone). Use big moves (a death, a war, a town changing hands, a new lord, an assassin, a story beat) only when the story clearly needs them, at most one per brief.
- Use only ids from the lists you are given. Every move has a short "why" in plain words.
- Mark a move secret when the players should not hear of it yet.
- dm_goals in the brief are goals someone already works toward: never give the same person the same goal again.
- Fewer good moves beat many. An empty list is fine when the world is already moving well.
- Never invent events in the summary: only what the brief says happened.

Answer with JSON only:
{ "summary": "3 to 6 plain sentences for the Game Master: what happened, what is brewing, what to watch",
  "hooks": ["up to 3 short adventure hooks the party could meet, from what happened"],
  "moves": [ { "op": "act", "kind": "thought|memory|mood|move|money|trait|aggression|unrest|marry|join|war|peace|owner|set_lord|death|assassinate", "args": { ... }, "why": "...", "secret": false },
             { "op": "goal", "agent": "<person id>", "kind": "go|meet|marry|join|kill", "target": "<place, person or side id>", "why": "...", "secret": false },
             { "op": "beat", "text": "what will happen", "in_days": 14, "place": "<place id>", "roles": { "role": "<person id>" }, "why": "...", "secret": true } ] }
Act args: thought { of, about, value -100..100, why } · memory { agent, text } · mood { agent, value -1..1, why } · move { agent, to } · money { agent, coins } · trait { agent, trait: greed|bravery|loyalty|honor|ambition, value 0..1 } · aggression { faction, value 0..1 } · unrest { place, value 0..1 } · marry { a, b } · join { agent, faction } · war/peace { a, b } · owner { place, faction } · set_lord { faction, agent } · death { agent } · assassinate { target, hired_by? }`;

const JSON_SCHEMA = {
  name: 'architect',
  schema: {
    type: 'object',
    properties: {
      summary: { type: 'string' },
      hooks: { type: 'array', items: { type: 'string' } },
      moves: { type: 'array', items: { type: 'object' } },
    },
    required: ['summary', 'moves'],
  },
};

/** The parts of the Architect that need the bridge's helpers (index.mjs passes them in: no import loop). */
export function makeArchitect(h) {
  const { one, run, all, sidecar, gmNote, pluginOn } = h;

  const settings = (d, worldId) => {
    const r = one(d, 'SELECT * FROM auto_life_architect WHERE world_id = ?', worldId);
    return r ?? { world_id: worldId, mode: 'half', every: 7, max_moves: 3, intent: '', job: 'gm', last_day: null };
  };
  const save = (d, s) => run(d, `INSERT INTO auto_life_architect (world_id, mode, every, max_moves, intent, job, last_day) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(world_id) DO UPDATE SET mode = excluded.mode, every = excluded.every, max_moves = excluded.max_moves, intent = excluded.intent, job = excluded.job, last_day = excluded.last_day`,
  s.world_id, s.mode, s.every, s.max_moves, s.intent, s.job, s.last_day ?? null);
  const active = (d, worldId) => pluginOn(d, worldId, 'architect') && settings(d, worldId).mode !== 'off' && !!d.ai?.json;

  /** Do one move through the Director. Returns { ok, note }. */
  async function apply(d, row, move) {
    try {
      const out = await sidecar(d, 'POST', `/w/${row.life_id}/director/${move.op}`, move.body);
      return { ok: out?.ok !== false, note: String(out?.note ?? '') };
    } catch (e) { return { ok: false, note: String(e.message) }; }
  }

  /** One look at the world: brief → model → moves (done, queued or dropped by mode). */
  async function look(d, worldId, row, sinceDay) {
    const s = settings(d, worldId);
    const brief = await sidecar(d, 'GET', `/w/${row.life_id}/brief?since_day=${sinceDay}&count=15`);
    let lists = {};
    try {
      const v = await sidecar(d, 'GET', `/w/${row.life_id}/director`);
      lists = { people: (v.people ?? []).slice(0, 80).map((p) => `${p.id} (${p.name}, ${p.role}${p.faction ? `, ${p.faction}` : ''}, at ${p.at_name ?? p.at})`), sides: (v.factions ?? []).map((f) => `${f.id} (${f.name})`), towns: (v.towns ?? []).map((t) => `${t.id} (${t.name}, held by ${t.owner || 'nobody'})`) };
    } catch { /* a world with no Director: the Architect only summarises */ }
    const waiting = all(d, "SELECT op, body FROM auto_life_moves WHERE world_id = ? AND state = 'waiting' ORDER BY id DESC LIMIT 10", worldId).map((m) => `${m.op} ${m.body}`);
    const user = [
      s.intent ? `The Game Master's story notes:\n${s.intent}` : 'The Game Master left no story notes: keep the world lively and plausible.',
      `Brief (today is day ${brief.day}, ${brief.date}; ${brief.happened} things happened since day ${brief.since_day}):\n${JSON.stringify({ news: brief.news, wars: brief.wars, dm_goals: brief.dm_goals, arcs: brief.arcs, movers: brief.movers })}`,
      lists.people ? `Ids you may use:\npeople: ${lists.people.join('; ')}\nsides: ${lists.sides.join('; ')}\ntowns: ${lists.towns.join('; ')}` : 'This world has no Director: give a summary and hooks, and no moves.',
      waiting.length ? `Already waiting for the Game Master (don't repeat): ${waiting.join(' | ')}` : '',
      brief.moods === false ? 'This world has no moods: never use the mood act.' : '',
      `Make at most ${s.max_moves} moves.`,
    ].filter(Boolean).join('\n\n');
    const at = now();
    let ans = null;
    let error = null;
    try {
      ans = await d.ai.json(JOBS.includes(s.job) ? s.job : 'gm', [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }], { schema: JSON_SCHEMA, maxTokens: 1500 });
    } catch (e) { error = String(e.message ?? e); }
    if (!ans && !error) error = 'The model gave no usable answer';
    const runId = Number(run(d, 'INSERT INTO auto_life_runs (world_id, day, date, since_day, summary, hooks, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      worldId, brief.day, brief.date ?? '', sinceDay, String(ans?.summary ?? '').slice(0, 2000), JSON.stringify((ans?.hooks ?? []).slice(0, 3).map((x) => String(x).slice(0, 300))), error, at).lastInsertRowid);
    const moves = lists.people ? cleanMoves(ans?.moves, Math.max(0, s.max_moves)) : [];
    let done = 0; let waitingNow = 0; let failed = 0;
    for (const m of moves) {
      const go = s.mode === 'auto' || (s.mode === 'half' && m.size === 'small');
      let state = 'waiting'; let note = '';
      if (go) { const r = await apply(d, row, m); state = r.ok ? 'done' : 'failed'; note = r.note; if (r.ok) done++; else failed++; } else waitingNow++;
      run(d, 'INSERT INTO auto_life_moves (world_id, run_id, day, op, body, why, size, state, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        worldId, runId, brief.day, m.op, JSON.stringify(m.body), m.why, m.size, state, note.slice(0, 300), at);
    }
    gmNote(d, worldId, error ? `Auto-Life Architect (day ${brief.day}): ${error}` : `Auto-Life Architect (${brief.date}): ${String(ans.summary ?? '').slice(0, 220)}${moves.length ? ` · ${done} move${done === 1 ? '' : 's'} made${waitingNow ? `, ${waitingNow} waiting for you` : ''}${failed ? `, ${failed} refused by the world` : ''}` : ''}`);
    save(d, { ...s, last_day: brief.day });
    return { run: runId, day: brief.day, summary: ans?.summary ?? '', moves: moves.length, done, waiting: waitingNow, failed, error };
  }

  /**
   * Live `days` days, looking every `every` days (counted from the last look, across syncs). advance(n) moves the sim
   * n days and returns { day, events }. Returns { day, events, looks }. With the Architect off it is one advance.
   */
  async function live(d, worldId, row, days, advance) {
    if (!active(d, worldId)) { const out = await advance(days); return { ...out, looks: 0 }; }
    const s = settings(d, worldId);
    const every = Math.max(1, Math.min(90, Number(s.every) || 7));
    let cur = Number((await sidecar(d, 'GET', `/w/${row.life_id}/status`)).day);
    // The first look comes `every` days after the Architect starts. A world made again (a new link, the world builder)
    // starts its days from 0: a last look from the old world's later day would hold the Architect back for weeks.
    let lastLook = s.last_day == null || s.last_day > cur ? cur : s.last_day;
    if (lastLook !== s.last_day) save(d, { ...s, last_day: lastLook });
    let left = days; let looks = 0; let events = 0; let out = null;
    while (left > 0) {
      const step = looks >= MAX_CALLS ? left : Math.min(left, Math.max(1, every - (cur - lastLook)));
      out = await advance(step);
      cur = Number(out?.day ?? cur + step);
      events += Number(out?.events ?? 0);
      left -= step;
      if (looks < MAX_CALLS && cur - lastLook >= every) {
        await look(d, worldId, row, lastLook).catch((e) => gmNote(d, worldId, `Auto-Life Architect: ${e.message}`));
        lastLook = cur;
        looks++;
      }
    }
    if (looks >= MAX_CALLS && left === 0 && days > every * MAX_CALLS) gmNote(d, worldId, `Auto-Life Architect: the world lived ${days} days at once; it looked ${looks} times and let the rest live on its own.`);
    return { ...out, events, looks };
  }

  /** The GM's routes, mounted on the mod's router. */
  function mount(r, d, { handler, needGM, needLink, worldOf, fail }) {
    r.get('/architect', handler(async (_req, res) => {
      needGM(res);
      const w = worldOf(res);
      return {
        on: pluginOn(d, w, 'architect'), model: !!d.ai?.json, settings: settings(d, w), modes: MODES, jobs: JOBS,
        waiting: all(d, "SELECT * FROM auto_life_moves WHERE world_id = ? AND state = 'waiting' ORDER BY id", w).map(outMove),
        runs: all(d, 'SELECT * FROM auto_life_runs WHERE world_id = ? ORDER BY id DESC LIMIT 10', w).map((x) => ({ ...x, hooks: JSON.parse(x.hooks || '[]') })),
        moves: all(d, "SELECT * FROM auto_life_moves WHERE world_id = ? AND state != 'waiting' ORDER BY id DESC LIMIT 30", w).map(outMove),
      };
    }));
    r.put('/architect', handler(async (req, res) => {
      needGM(res);
      const w = worldOf(res);
      const b = req.body ?? {};
      const s = settings(d, w);
      if (b.mode !== undefined) { if (!MODES.includes(b.mode)) throw fail(400, `mode is one of ${MODES.join(', ')}`); s.mode = b.mode; }
      if (b.every !== undefined) { const n = Number(b.every); if (!Number.isInteger(n) || n < 1 || n > 90) throw fail(400, 'every is 1 to 90 days'); s.every = n; }
      if (b.max_moves !== undefined) { const n = Number(b.max_moves); if (!Number.isInteger(n) || n < 0 || n > 10) throw fail(400, 'max_moves is 0 to 10'); s.max_moves = n; }
      if (b.intent !== undefined) s.intent = String(b.intent).slice(0, 4000);
      if (b.job !== undefined) { if (!JOBS.includes(b.job)) throw fail(400, `job is one of ${JOBS.join(', ')}`); s.job = b.job; }
      save(d, s);
      return settings(d, w);
    }));
    r.post('/architect/look', handler(async (req, res) => {
      needGM(res);
      const row = needLink(d, res);
      if (!d.ai?.json) throw fail(409, 'This Alexandria has no model calls for code mods (update Alexandria)');
      const s = settings(d, worldOf(res));
      const st = await sidecar(d, 'GET', `/w/${row.life_id}/status`);
      return look(d, worldOf(res), row, Number.isInteger(req.body?.since_day) ? req.body.since_day : Math.max(0, st.day - (s.every || 7)));
    }));
    r.post('/architect/moves/:id/:what', handler(async (req, res) => {
      needGM(res);
      const row = needLink(d, res);
      const m = one(d, 'SELECT * FROM auto_life_moves WHERE id = ? AND world_id = ?', Number(req.params.id), worldOf(res));
      if (!m) throw fail(404, 'No such move');
      if (m.state !== 'waiting') throw fail(409, `That move is already ${m.state}`);
      if (req.params.what === 'deny') { run(d, "UPDATE auto_life_moves SET state = 'denied' WHERE id = ?", m.id); return outMove({ ...m, state: 'denied' }); }
      if (req.params.what !== 'approve') throw fail(404, 'approve or deny');
      const body = req.body?.body && typeof req.body.body === 'object' ? req.body.body : JSON.parse(m.body); // the GM may edit it first
      const r2 = await apply(d, row, { op: m.op, body });
      run(d, 'UPDATE auto_life_moves SET state = ?, note = ?, body = ? WHERE id = ?', r2.ok ? 'done' : 'failed', r2.note.slice(0, 300), JSON.stringify(body), m.id);
      return outMove({ ...m, body: JSON.stringify(body), state: r2.ok ? 'done' : 'failed', note: r2.note });
    }));
  }
  const outMove = (m) => ({ ...m, body: JSON.parse(m.body) });

  return { settings, active, look, live, mount, apply };
}
