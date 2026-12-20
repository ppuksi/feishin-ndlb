/**
 * Default view for the Gigs & Festivals page (list or calendar).
 *
 * Stored per client in localStorage under `ndlb:gigs-view`. The page opens in this view when
 * the URL carries no `view` param, and the View dropdown on the page writes it back, so the
 * last chosen view sticks across reloads, page switches and Back from a detail.
 */
export type GigsView = 'cal' | 'list';

const GIGS_VIEW_KEY = 'ndlb:gigs-view';

export const readGigsView = (): GigsView => {
    try {
        return window.localStorage.getItem(GIGS_VIEW_KEY) === 'cal' ? 'cal' : 'list';
    } catch {
        return 'list';
    }
};

export const writeGigsView = (view: GigsView) => {
    try {
        window.localStorage.setItem(GIGS_VIEW_KEY, view);
    } catch {
        /* localStorage unavailable: the URL param still carries the view for this visit */
    }
};
