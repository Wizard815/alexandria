// Things other features show on the players' screen (the TV), over the stage: a feature calls addScreenLayer from its
// own web index, and PlayerScreen draws each one. A layer must fetch only player-safe routes, like the screen itself.
import type { ComponentType } from 'react';

const layers: ComponentType[] = [];
export function addScreenLayer(c: ComponentType) { if (!layers.includes(c)) layers.push(c); }
export const screenLayers = (): readonly ComponentType[] => layers;
