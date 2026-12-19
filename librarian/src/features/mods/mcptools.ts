// A rule file's own MCP tools (the kit 2 `tools` part): named shortcuts an AI app (Claude Desktop, Claude Code, any MCP
// client) gets while the rule is on in a world. Each one points at a part the rule already has (its counters, its
// lists, one of its actions, record actions or prompts), so a tool can never do more than the rule's own buttons, and
// every call still runs with the caller's own key: a player's app sees only what that player may see.
import type { McpTool } from '../types.ts';
import type { ModFile, Who } from './format.ts';

export type ModToolDo =
  | { read: 'counters' }
  | { read: 'records'; kind: string }
  | { action: string }
  | { recordAction: string }
  | { prompt: string };
export type ModTool = { name: string; description: string } & ModToolDo;

export const MAX_TOOLS = 8;
const NAME = /^[a-z][a-z0-9_]{1,29}$/;
const enc = encodeURIComponent;

/** Check a rule's `tools` part against the parts it points at. Runs after actions and the data system are read. */
export function checkModTools(raw: unknown, mod: ModFile, err: (s: string) => void): ModTool[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) { err('tools must be a list of { name, description, and one of read, action, recordAction, prompt }'); return []; }
  if (raw.length > MAX_TOOLS) err(`tools holds at most ${MAX_TOOLS} entries`);
  const out: ModTool[] = [];
  const seen = new Set<string>();
  raw.slice(0, MAX_TOOLS).forEach((t: any, i: number) => {
    const at = `tools[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) { err(`${at} must be { name, description, ... }`); return; }
    const name = typeof t.name === 'string' && NAME.test(t.name) ? t.name : (err(`${at}.name must be a short tool name: lowercase letters, digits and _ (like "hero_points")`), '');
    if (name && seen.has(name)) err(`${at}.name "${name}" is used twice`);
    seen.add(name);
    const description = typeof t.description === 'string' && t.description.trim() ? t.description.trim().slice(0, 600) : (err(`${at}.description is required: say what the tool gives and when to use it`), '');
    const how = ['read', 'action', 'recordAction', 'prompt'].filter((k) => t[k] !== undefined);
    if (how.length !== 1) { err(`${at} needs exactly one of read, action, recordAction or prompt`); return; }
    const base = { name, description };
    if (t.read !== undefined) {
      if (t.read === 'counters') {
        if (!mod.resources.length) err(`${at}: read "counters" needs the rule to have resources`);
        out.push({ ...base, read: 'counters' });
      } else if (t.read === 'records') {
        const kind = typeof t.kind === 'string' ? t.kind : '';
        if (!mod.system.records.some((k) => k.id === kind)) err(`${at}.kind must be one of this rule's record kinds${mod.system.records.length ? ` (${mod.system.records.map((k) => k.id).join(', ')})` : ': add a "records" part'}`);
        out.push({ ...base, read: 'records', kind });
      } else err(`${at}.read must be "counters" or "records"`);
    } else if (t.action !== undefined) {
      if (!mod.actions.some((a) => a.id === t.action)) err(`${at}.action "${String(t.action)}" is not one of this rule's actions`);
      out.push({ ...base, action: String(t.action) });
    } else if (t.recordAction !== undefined) {
      if (!mod.system.recordActions.some((a) => a.id === t.recordAction)) err(`${at}.recordAction "${String(t.recordAction)}" is not one of this rule's record actions`);
      out.push({ ...base, recordAction: String(t.recordAction) });
    } else {
      if (!mod.system.prompts.some((p) => p.id === t.prompt)) err(`${at}.prompt "${String(t.prompt)}" is not one of this rule's prompts`);
      out.push({ ...base, prompt: String(t.prompt) });
    }
    const extra = Object.keys(t).filter((k) => !['name', 'description', 'read', 'kind', 'action', 'recordAction', 'prompt'].includes(k));
    if (extra.length) err(`${at}: "${extra[0]}" is not part of a tool`);
  });
  return out;
}

/** The name an AI app sees: the rule's id and the tool's name, so two rules can never clash with each other or a core tool. */
export const modToolName = (modId: string, name: string) => `mod_${modId.replace(/-/g, '_')}__${name}`.slice(0, 64);

/** Who may use a tool that runs an action: the GM's (write key), a player's own, or both. */
const whoFlags = (by: Who): Pick<McpTool, 'write' | 'gmOnly' | 'playerOnly'> =>
  by === 'gm' ? { write: true, gmOnly: true } : by === 'any' ? { write: true } : { playerOnly: true };

/** A rule's tools as MCP tools (the same shape every built-in part uses). */
export function modMcpTools(mod: ModFile): McpTool[] {
  const tools = (mod as ModFile & { tools?: ModTool[] }).tools ?? [];
  const id = enc(mod.id);
  const tag = (d: string) => `${d} (house rule: ${mod.name})`;
  return tools.map((t): McpTool | null => {
    const name = modToolName(mod.id, t.name);
    if ('read' in t && t.read === 'counters') {
      return { name, description: tag(t.description), props: {}, call: () => ({ method: 'GET', path: '/mods/counters' }) };
    }
    if ('read' in t && t.read === 'records') {
      return {
        name, description: tag(t.description), props: { player: { type: 'string', description: "GM: only this player's (account id)" } },
        call: (a) => ({ method: 'GET', path: `/mods/${id}/records?${new URLSearchParams(Object.entries({ kind: t.kind, player: a?.player }).filter(([, v]) => v) as [string, string][]).toString()}` }),
      };
    }
    if ('action' in t) {
      const act = mod.actions.find((a) => a.id === t.action);
      if (!act) return null;
      const props: Record<string, any> = { note: { type: 'string', description: act.askReason ? 'Why (logged and shown to the player)' : 'Optional note for the log' } };
      if (act.by === 'gm' || act.by === 'any') props.player = { type: 'string', description: 'Player account id or character name' };
      if (act.effect?.reroll) {
        props.rollId = { type: 'string', description: 'The chat roll to reroll (default: the latest that fits)' };
        props.atTable = { type: 'boolean', description: 'The roll was made with real dice' };
      }
      if (act.resource === '*') props.resource = { type: 'string', enum: mod.resources.map((r) => r.id), description: 'Which counter' };
      return {
        name, description: tag(t.description), ...whoFlags(act.by), props, required: act.by === 'gm' ? ['player'] : [],
        call: (a) => ({ method: 'POST', path: `/mods/${id}/act`, body: { action: act.id, player: a?.player, resource: a?.resource, note: a?.note, rollId: a?.rollId, atTable: a?.atTable } }),
      };
    }
    if ('recordAction' in t) {
      const ra = mod.system.recordActions.find((a) => a.id === t.recordAction);
      const kind = mod.system.records.find((k) => k.id === ra?.record);
      if (!ra || !kind) return null;
      const props: Record<string, any> = { note: { type: 'string', description: 'Optional note for the log' } };
      if (ra.do !== 'create') props.recordId = { type: 'string', description: `Which ${kind.label.toLowerCase()} (its id, from the list)` };
      if (ra.ask.length) {
        props.values = {
          type: 'object', description: `Fields: ${ra.ask.map((f) => kind.fields[f]?.label ?? f).join(', ')}`,
          properties: Object.fromEntries(ra.ask.map((f) => {
            const fd = kind.fields[f];
            return [f, fd?.type === 'int' ? { type: 'integer' } : fd?.type === 'bool' ? { type: 'boolean' } : fd?.type === 'enum' ? { type: 'string', enum: fd.values } : { type: 'string', description: fd?.label }];
          })),
        };
      }
      if (ra.amount === 'ask') props.amount = { type: 'number', description: 'How much (negative takes away)' };
      if ((ra.by === 'gm' || ra.by === 'any') && kind.owned && ra.do === 'create') props.player = { type: 'string', description: 'Whose (account id or name)' };
      return {
        name, description: tag(t.description), ...whoFlags(ra.by), props, required: ra.do === 'create' ? [] : ['recordId'],
        call: (a) => ({ method: 'POST', path: `/mods/${id}/records/${enc(ra.id)}`, body: { recordId: a?.recordId, player: a?.player, values: a?.values, amount: a?.amount, note: a?.note } }),
      };
    }
    if ('prompt' in t) {
      return { name, description: tag(t.description), write: true, gmOnly: true, props: {}, call: () => ({ method: 'POST', path: `/mods/${id}/prompts/${enc(t.prompt)}`, body: {} }) };
    }
    return null;
  }).filter((x): x is McpTool => !!x);
}
