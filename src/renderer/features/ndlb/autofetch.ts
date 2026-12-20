/**
 * Auto-fetch for followed weekly shows.
 *
 * When a show you follow (the star on the DJ Sets page) reports a latest episode, the DJ Sets
 * page hands that episode to the bridge's mix download once. The episode id is remembered in
 * `ndlb:auto-fetch-done` (capped) so a reload does not fetch the same episode twice.
 *
 * The switch itself is `ndlb:auto-fetch` ('0' turns it off), toggled in Settings -> ndlb.
 */
const SWITCH_KEY = 'ndlb:auto-fetch';
const DONE_KEY = 'ndlb:auto-fetch-done';
const DONE_CAP = 300;

export const readAutoFetch = (): boolean => {
    try {
        return window.localStorage.getItem(SWITCH_KEY) !== '0';
    } catch {
        return true;
    }
};

export const writeAutoFetch = (on: boolean) => {
    try {
        window.localStorage.setItem(SWITCH_KEY, on ? '1' : '0');
    } catch {
        /* localStorage unavailable */
    }
};

export const readAutoFetchDone = (): string[] => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(DONE_KEY) || '[]');

        return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
};

export const writeAutoFetchDone = (ids: string[]) => {
    try {
        window.localStorage.setItem(DONE_KEY, JSON.stringify(ids.slice(-DONE_CAP)));
    } catch {
        /* localStorage unavailable */
    }
};
