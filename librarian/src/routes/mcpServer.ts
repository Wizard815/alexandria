// The librarian as an MCP server (Streamable HTTP, stateless, JSON replies).
//
// Connect an AI app to POST /mcp with a scribe key as the bearer token:
//  - a read key (players, or a GM who only wants lookups) lists read tools
//  - a GM's write key also lists write tools
// Every tool calls the librarian's own API with the caller's key, so the
// same visibility rules apply: a player's AI only ever sees what the player
// may see, and a read key cannot change anything even if a client tries.
import { Router, type Request, type Response } from 'express';
import type { Deps } from '../app.ts';
import { type Auth, resolveToken } from '../core/auth.ts';
import { one } from '../core/db.ts';
import { DEFAULT_SETTINGS } from '../core/policy.ts';
import { parseJson } from '../core/util.ts';

import type { McpTool } from '../features/types.ts';
import { partOffIn } from '../core/worldaddons.ts';
import { codeModMcpTools, featureMcpTools, packagedMcpTools } from '../features/registry.ts';
import { appliesTo, enabledMods } from '../features/mods/store.ts';
import { modMcpTools } from '../features/mods/mcptools.ts';
import type { DB } from '../core/db.ts';
import { VERSION } from '../version.ts';
import { baseUrl, claudeDesktopBundle } from './mcpBundle.ts';
import { PLAYERS_OFF, mayConnect } from '../features/appconnect/policy.ts';

type Tool = McpTool;

const enc = encodeURIComponent;
const S = (description: string) => ({ type: 'string', description });

const CORE_TOOLS: Tool[] = [
  { name: 'world_info', description: 'This world: name, your role and its settings.', props: {}, call: () => ({ method: 'GET', path: '' }) },
  { name: 'list_members', description: 'People in this world and their characters.', props: {}, call: () => ({ method: 'GET', path: '/members' }) },
  { name: 'list_pages', description: 'Library pages you can see.', props: {}, call: () => ({ method: 'GET', path: '/library/pages' }) },
  { name: 'read_page', description: 'Read one library page by id or path.', props: { page: S('Page id or path') }, required: ['page'], call: (a) => ({ method: 'GET', path: `/library/pages/${enc(a.page)}` }) },
  { name: 'search_library', description: 'Full-text search of the library pages you can see.', props: { query: S('Words to search for') }, required: ['query'], call: (a) => ({ method: 'GET', path: `/library/search?q=${enc(a.query)}` }) },
  { name: 'list_relations', description: 'Relations and family links you can see.', props: {}, call: () => ({ method: 'GET', path: '/library/relations' }) },
  { name: 'list_people', description: 'NPCs the party has met: what they said, recalls, your notes.', props: {}, call: () => ({ method: 'GET', path: '/people' }) },
  { name: 'get_live', description: 'The live session: who is here, party pouch, your coin, combat as you may see it.', props: {}, call: () => ({ method: 'GET', path: '/live' }) },
  { name: 'list_calendar', description: 'Upcoming real-life session days with RSVPs.', props: {}, call: () => ({ method: 'GET', path: '/calendar' }) },
  { name: 'list_requests', description: 'Change requests and questions you can see.', props: {}, call: () => ({ method: 'GET', path: '/requests' }) },
  { name: 'whats_new', gmOnly: true, description: "GM: what the GM added to this world lately, newest first: house rules (mods) added or turned on, items added to the item database, templates and guides imported or made, game modules and spells imported. Use it for \"what's new\", \"what did I add\", or to catch up on new things before a session.", props: { days: { type: 'integer', description: 'How far back (default 30)' } }, call: (a) => ({ method: 'GET', path: `/whats-new${a?.days ? `?days=${Number(a.days)}` : ''}` }) },
  { name: 'get_inventory', description: "What someone carries, with their coin: 'me', 'party', or (GM) a player by character name or account id, or 'all' for every player and the party at once (add q to find one item, e.g. who has the healing potions).", props: { owner: S("'me', 'party', 'all' (GM), or a player's character name or account id"), q: S("With 'all': only items whose name or note has these words") }, call: (a) => ({ method: 'GET', path: `/inventory?owner=${enc(a.owner ?? 'me')}${a.q ? `&q=${enc(a.q)}` : ''}` }) },
  { name: 'ask_broker_quote', description: "Ask the world's information broker what an answer would cost and how long it takes. Quote only: it never charges or asks.", props: { question: S('The question'), length: { type: 'string', enum: ['short', 'full'] } }, required: ['question'], call: (a) => ({ method: 'GET', path: `/broker/quote?question=${enc(a.question)}&length=${enc(a.length ?? 'short')}` }) },
  { name: 'list_broker_requests', description: 'Questions put to the information broker (yours; the GM sees all) and answers that are ready.', props: {}, call: () => ({ method: 'GET', path: '/broker' }) },
  { name: 'broker_pay_options', description: "What you can pay the information broker with once a price is set: your own coin or the party pouch (both balances), and whether the GM allows the party pouch. Read only: paying is done in the app, where you choose the purse.", props: {}, call: () => ({ method: 'GET', path: '/broker/pay-options' }) },
  { name: 'list_broker_offers', description: "Special offers from the information broker (paid ones include the information). The GM sees all offers.", props: {}, call: () => ({ method: 'GET', path: '/broker/offers' }) },
  { name: 'list_transfers', description: 'Coin and items given between players and the party (yours and the party\'s; the GM sees all).', props: {}, call: () => ({ method: 'GET', path: '/inventory/transfers' }) },

  { name: 'save_page', write: true, description: 'Create or replace a library page. Markdown may start with frontmatter. Pages are GM-only unless visibility is party.', props: { path: S('Page path, e.g. people/Odda'), markdown: S('Page Markdown'), visibility: { type: 'string', enum: ['gm', 'party'] } }, required: ['path', 'markdown'], call: (a) => ({ method: 'PUT', path: '/library/pages', body: { path: a.path, markdown: a.markdown, visibility: a.visibility } }) },
  { name: 'add_person', write: true, description: 'Add an NPC to the People list.', props: { name: S('Name'), role: S('Role'), attitude: S('Attitude'), kind: { type: 'string', enum: ['ally', 'neutral', 'rival'] }, visibility: { type: 'string', enum: ['gm', 'party'] } }, required: ['name'], call: (a) => ({ method: 'POST', path: '/people', body: a }) },
  { name: 'add_quote', write: true, description: 'Record something an NPC said.', props: { personId: S('Person id, or their name'), text: S('What they said'), said: S('When, e.g. Session 14'), visibility: { type: 'string', enum: ['gm', 'party'] } }, required: ['personId', 'text'], call: (a) => ({ method: 'POST', path: `/people/${enc(a.personId)}/quotes`, body: a }) },
  { name: 'schedule_session', write: true, description: 'Put a real-life game night on the calendar.', props: { title: S('Title'), startsAt: S('ISO date and time'), endsAt: S('ISO date and time'), location: S('Where') }, required: ['title', 'startsAt', 'endsAt'], call: (a) => ({ method: 'POST', path: '/calendar', body: a }) },
  { name: 'send_quick_event', write: true, description: 'Send a quick event to players: a check or save they all roll (e.g. everyone rolls Perception), a recall, a choice, a vote or a reaction.', props: { kind: S('recall, notice, save, read, group, contest, choice, vote, reaction, twist, or passive (no roll: only players whose passive skill score, default Perception, meets dc see the prompt)'), title: S('Title'), prompt: S('What players see'), options: { type: 'array', items: { type: 'string' } }, skill: S('Skill'), dc: { type: 'integer' }, successText: S('Shown on success'), failText: S('Shown on failure'), timerS: { type: 'integer' } }, required: ['kind', 'title', 'prompt'], call: (a) => ({ method: 'POST', path: '/quick-events', body: a }) },
  { name: 'add_item', write: true, description: "Give an item to 'party' or a player's account id.", props: { owner: S("'party' or an account id"), name: S('Item'), qty: { type: 'integer' }, note: S('Note the owner sees'), gmNote: S('Note only the GM sees'), reason: S("Why. Optional: for the party pouch it defaults to 'via the assistant'; give one when giving to a player if the world asks for a reason"), quiet: { type: 'boolean', description: 'GM only: true to not tell the player (a secret for the story). No reason needed then.' } }, required: ['owner', 'name'], call: (a) => ({ method: 'POST', path: '/inventory', body: a.reason || a.owner !== 'party' ? a : { ...a, reason: 'via the assistant' } }) },
  { name: 'add_coin', write: true, description: "Add or take coin (in copper) from 'party' or a player.", props: { owner: S("'party' or an account id"), amountCp: { type: 'integer' }, note: S('Why') }, required: ['owner', 'amountCp'], call: (a) => ({ method: 'POST', path: '/live/ledger', body: a }) },
  { name: 'decide_request', write: true, description: 'Accept or reject a change request; optionally apply it to its page.', props: { id: S('Request id'), decision: { type: 'string', enum: ['accepted', 'rejected'] }, reply: S('Reply'), apply: { type: 'object' } }, required: ['id', 'decision'], call: (a) => ({ method: 'POST', path: `/requests/${enc(a.id)}/decide`, body: { decision: a.decision, reply: a.reply, apply: a.apply } }) },
  { name: 'send_broker_offer', write: true, description: "GM: send a special broker offer: information for a price, to 'party' or player account ids. It waits on their broker page until paid, declined, or the end of the given number of game sessions.", props: { title: S('What the information is about'), teaser: S('What the broker says to tempt them'), info: S('The information they get when they pay'), priceCp: { type: 'integer' }, targets: { type: 'array', items: { type: 'string' } }, expiresSessions: { type: 'integer' }, fallbackHours: { type: 'integer' } }, required: ['title', 'info', 'priceCp'], call: (a) => ({ method: 'POST', path: '/broker/offers', body: a }) },
  { name: 'add_broker_note', write: true, description: 'GM: give the broker a fact it may sell (it never makes things up). Ties to a page optionally; knowledge sets the price tier.', props: { topic: S('What it is about'), text: S('The fact, as the broker would tell it'), knowledge: { type: 'string', enum: ['common', 'local', 'deep'] }, pageId: S('Library page id (optional)') }, required: ['topic', 'text'], call: (a) => ({ method: 'POST', path: '/broker/notes', body: a }) },
  { name: 'broker_answer', write: true, description: "GM: answer a broker question. For a guarded secret ('pricing'), set a price (copper), wait and the answer; for a waiting one, edit the answer.", props: { id: S('Broker request id'), answer: S('The answer, in the broker\'s words'), costCp: { type: 'integer' }, waitAmount: { type: 'integer' }, waitUnit: { type: 'string', enum: ['minutes', 'hours', 'days'] }, clock: { type: 'string', enum: ['real', 'game'] } }, required: ['id', 'answer'], call: (a) => (a.costCp !== undefined ? { method: 'POST', path: `/broker/${enc(a.id)}/price`, body: a } : { method: 'PATCH', path: `/broker/${enc(a.id)}`, body: { answer: a.answer } }) },
];

/** Every MCP tool of Alexandria itself: the core ones plus those its built-in parts add. */
export const allTools = (): Tool[] => [...CORE_TOOLS, ...featureMcpTools()];
/** The tools a caller may use: write tools only for a GM's write access. */
export const toolsFor = (canWrite: boolean): Tool[] => allTools().filter((t) => allowed(t, canWrite));
const allowed = (t: Tool, canWrite: boolean) => (!t.write || canWrite) && !(t.playerOnly && canWrite);

/**
 * Tools that mods and plugins add in one world, on top of allTools(): those of an addon package that is on there, an approved code mod's tools while one of its
 * house rules is on there (or always, for a code mod that ships none), and a rule file's own `tools` while it is on
 * and applies to this person. A name already taken (a core tool, an earlier mod) is skipped, so a mod can never
 * replace a tool Alexandria has.
 */
export function worldModTools(db: DB, worldId: string, accountId: string | null, role: 'gm' | 'player'): Tool[] {
  const taken = new Set(allTools().map((t) => t.name));
  const out: Tool[] = [];
  const add = (t: Tool) => { if (!taken.has(t.name)) { taken.add(t.name); out.push(t); } };
  let on: ReturnType<typeof enabledMods> = [];
  try { on = enabledMods(db, worldId); } catch { /* no mods table yet */ }
  const onIds = new Set(on.map((m) => m.mod.id));
  for (const f of packagedMcpTools()) if (!partOffIn(db, worldId, f.id)) f.tools.forEach(add);
  for (const c of codeModMcpTools()) if (!c.rules.length || c.rules.some((r) => onIds.has(r))) c.tools.forEach(add);
  for (const m of on) {
    if (!m.mod.tools?.length) continue;
    if (role === 'player' && (m.mod.audience === 'gm' || !appliesTo(db, worldId, m, accountId))) continue;
    for (const t of modMcpTools(m.mod)) add(m.mod.audience === 'gm' ? { ...t, gmOnly: true } : t);
  }
  return out;
}

/** toolsFor plus this world's mod and plugin tools. */
export const toolsForWorld = (db: DB, worldId: string, accountId: string | null, role: 'gm' | 'player', canWrite: boolean): Tool[] =>
  [...toolsFor(canWrite), ...worldModTools(db, worldId, accountId, role).filter((t) => allowed(t, canWrite))];

export default function mcpServerRoutes(d: Deps) {
  const r = Router();

  r.get('/', (_req, res) => res.status(405).json({ error: 'Use POST with JSON-RPC (MCP Streamable HTTP)' }));
  // The Claude Desktop extension (an MCP bundle): no key inside, the person pastes theirs when installing it.
  r.get('/claude-desktop.mcpb', (req, res, next) => { claudeDesktopBundle(req, res).catch(next); });
  r.delete('/', (_req, res) => res.status(204).end());

  r.post('/', async (req: Request, res: Response) => {
    const h = req.headers.authorization ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    const auth: Auth | null = token ? resolveToken(d.db, token) : null;
    const rpcError = (id: unknown, code: number, message: string, status = 200) => res.status(status).json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    if (!auth || auth.via !== 'scribe_key' || !auth.keyWorldId) {
      // Tells an OAuth-capable app (Claude's custom connectors and others) where to ask for a connection.
      res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${baseUrl(req)}/.well-known/oauth-protected-resource"`);
      return rpcError(req.body?.id, -32001, 'Use a scribe key made for one world', 401);
    }
    const m = one<{ role: string }>(d.db, 'SELECT role FROM members WHERE world_id = ? AND account_id = ?', auth.keyWorldId, auth.account.id);
    if (!m) return rpcError(req.body?.id, -32001, 'This key no longer has a world', 401);
    if (!mayConnect(d.db, auth.keyWorldId, m.role)) return rpcError(req.body?.id, -32001, PLAYERS_OFF, 403);
    const canWrite = auth.access === 'write' && m.role === 'gm';
    const ws = { ...DEFAULT_SETTINGS, ...parseJson(one<{ settings: string }>(d.db, 'SELECT settings FROM worlds WHERE id = ?', auth.keyWorldId)?.settings ?? '{}', {}) };
    const role = m.role === 'gm' ? 'gm' : 'player';
    const tools = toolsForWorld(d.db, auth.keyWorldId, auth.account.id, role, canWrite).filter((t) => (!t.playerOnly || m.role === 'player') && (!t.gmOnly || m.role === 'gm') && (m.role !== 'player' || !t.playerWhen || t.playerWhen(ws)) && !t.selfAction);

    const msg = req.body;
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg?.id, -32600, 'Invalid request', 400);
    if (msg.id === undefined) return res.status(202).end(); // notification

    const ok = (result: unknown) => res.json({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        return ok({
          protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-03-26',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'alexandria', title: 'Alexandria', version: VERSION },
          instructions: canWrite
            ? 'Alexandria librarian, GM access. You can read everything in this world and make changes. Pages are GM-only unless saved with visibility party.'
            : 'Alexandria librarian, read-only. You see only what this player may see. Nothing can be changed with this key.',
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.props, required: t.required ?? [] }, annotations: { readOnlyHint: !t.write } })) });
      case 'tools/call': {
        const tool = tools.find((t) => t.name === msg.params?.name);
        if (!tool) return rpcError(msg.id, -32602, canWrite ? 'Unknown tool' : 'Unknown tool, or a write tool and this key is read-only');
        const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
        for (const k of tool.required ?? []) if (args[k] === undefined) return ok({ isError: true, content: [{ type: 'text', text: `Missing ${k}` }] });
        const c = tool.call(args);
        const base = `http://127.0.0.1:${req.socket.localPort}/api/worlds/${enc(auth.keyWorldId)}`;
        try {
          const up = await d.fetch(base + c.path, { method: c.method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Alexandria-Caller': 'model' }, body: c.body === undefined ? undefined : JSON.stringify(c.body) });
          const text = await up.text();
          return ok({ isError: !up.ok, content: [{ type: 'text', text }] });
        } catch (err: any) {
          return ok({ isError: true, content: [{ type: 'text', text: `Librarian call failed: ${String(err.message).slice(0, 200)}` }] });
        }
      }
      default:
        return rpcError(msg.id, -32601, 'Method not found');
    }
  });
  return r;
}
