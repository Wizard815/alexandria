// What a notification is, and where alerts come from. Notifications are the Base System's delivery pipe (push,
// devices, each person's on/off per kind); the alerts themselves come from addons, which register a source here
// (the phone glance gives "your turn", quick events, game night, replies and requests).
import type { Response } from 'express';
import type { Deps } from '../../app.ts';

export interface Alert { id: string; kind: 'turn' | 'quick' | 'night' | 'reply' | 'request'; title: string; body: string; path: string; actions?: { id: string; label: string }[]; buzz?: boolean }

/** Alerts for the person and world in `res` (locals.w), as the world is right now. */
export type AlertSource = (d: Deps, res: Response) => Alert[];
const sources: AlertSource[] = [];
export function addAlertSource(f: AlertSource) { if (!sources.includes(f)) sources.push(f); }
export const alertsNow = (d: Deps, res: Response): Alert[] => sources.flatMap((f) => { try { return f(d, res) ?? []; } catch { return []; } });
