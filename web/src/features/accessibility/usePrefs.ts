import { useSyncExternalStore } from 'react';
import { onPrefs, prefsNow } from './look.ts';

/** This person's choices, as the page uses them now. */
export const usePrefs = () => useSyncExternalStore(onPrefs, prefsNow, prefsNow);
