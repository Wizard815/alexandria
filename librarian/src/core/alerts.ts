// Alerts other features add to the glance (features/glance), so a notification (page, Android, web push) can say
// "your turn" for more than combat, e.g. a tavern game. Kept free of feature imports, like core/panels.ts. A source
// returns only what this viewer may see; one that throws is skipped. Each alert needs a stable id, so it shows once.
export interface ExtraAlert { id: string; kind: 'turn' | 'quick' | 'night' | 'reply' | 'request'; title: string; body: string; path: string }
export type AlertSource = (d: any, worldId: string, worldSlug: string, accountId: string, isGM: boolean) => ExtraAlert[];

const sources: AlertSource[] = [];
export function addAlertSource(fn: AlertSource): void { sources.push(fn); }
export function extraAlerts(d: any, worldId: string, worldSlug: string, accountId: string, isGM: boolean): ExtraAlert[] {
  const out: ExtraAlert[] = [];
  for (const s of sources) { try { out.push(...s(d, worldId, worldSlug, accountId, isGM)); } catch { /* one broken source */ } }
  return out;
}
