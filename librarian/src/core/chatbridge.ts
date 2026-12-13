// The chat bridge: how an addon talks through an outside chat app (today the Discord bot) without importing it.
// The bot registers a poster; addons register slash commands and channel rollers. Either side may be missing:
// with no bot, bridgePost does nothing; with no addon, the bot has only its own commands.
import type { Deps } from '../app.ts';
import type { Role } from './policy.ts';

/** Who typed a bridged command: the linked account, its role checked by the bot on every call. */
export interface BridgeCaller { worldId: string; accountId: string; role: Role; name: string; channelId: string; opt: (name: string) => unknown }
export interface BridgeReply { content: string; ephemeral?: boolean }
/** A slash command an addon adds. `def` is the Discord command shape ({ name, description, options }). */
export interface BridgeCommand { def: { name: string; description: string; options?: unknown[] }; run: (d: Deps, c: BridgeCaller) => Promise<BridgeReply> | BridgeReply }
/** A roller claims /roll in channels it owns (a play-by-post scene), or returns null to leave it to the table chat. */
export type BridgeRoller = (d: Deps, c: BridgeCaller, dice: string) => Promise<BridgeReply | null> | BridgeReply | null;
export type BridgePoster = (d: Deps, worldId: string, channel: string, content: string) => Promise<string | null>;
export type BridgeRemover = (d: Deps, worldId: string, channel: string, messageId: string) => Promise<void>;

const commands: BridgeCommand[] = [];
const rollers: BridgeRoller[] = [];
let poster: BridgePoster | null = null;
let remover: BridgeRemover | null = null;

export function addBridgeCommand(c: BridgeCommand) { if (!commands.some((x) => x.def.name === c.def.name)) commands.push(c); }
export const bridgeCommands = (): readonly BridgeCommand[] => commands;
export function addBridgeRoller(r: BridgeRoller) { if (!rollers.includes(r)) rollers.push(r); }
/** The first roller that claims this /roll, or null. A roller that throws passes its error on (a bad roll is the caller's). */
export async function bridgeRoll(d: Deps, c: BridgeCaller, dice: string): Promise<BridgeReply | null> {
  for (const r of rollers) { const out = await r(d, c, dice); if (out) return out; }
  return null;
}

/** The bot sets these when it loads. */
export function setBridgePoster(p: BridgePoster, r?: BridgeRemover) { poster = p; remover = r ?? null; }
/** Post in an outside channel. Resolves to the outside message id, or null when no bot can post there. Never throws. */
export async function bridgePost(d: Deps, worldId: string, channel: string, content: string): Promise<string | null> {
  if (!poster) return null;
  try { return await poster(d, worldId, channel, content); } catch { return null; }
}
export async function bridgeRemove(d: Deps, worldId: string, channel: string, messageId: string): Promise<void> {
  if (!remover) return;
  try { await remover(d, worldId, channel, messageId); } catch { /* already gone */ }
}
