/**
 * Mix (DJ set) date + ordering helpers shared by the DJ sets section (artist view) and the
 * Charts page's full-mixes grid.
 *
 * Dates arrive in two shapes: Mixcloud sends epoch seconds in `created` (created_time), mixlane
 * (YouTube/SoundCloud) sends a YYYY-MM-DD `uploadDate`. Both are normalised here so the UI can
 * show a date next to the play/download action and sort by popularity x freshness.
 */
import { type MixItem } from '/@/renderer/features/ndlb/bridge';

/** 1:23:45 / 4:05 duration label for a mix row. */
export const formatDur = (sec?: number): string => {
    if (!sec || sec <= 0) {
        return '';
    }
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);

    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${m}:${String(s).padStart(2, '0')}`;
};

export type MixSort = 'newest' | 'plays' | 'top';

/** Raw date token for a mix: `created` (Mixcloud) or `uploadDate` (mixlane). */
const mixRawDate = (mix: MixItem): string => (mix.created || mix.uploadDate || '').trim();

/** Epoch milliseconds for a mix's date, 0 when unknown. */
export const mixDateMs = (mix: MixItem): number => {
    const raw = mixRawDate(mix);

    if (!raw) {
        return 0;
    }
    if (/^\d+$/.test(raw)) {
        const n = Number(raw);

        return n > 1e12 ? n : n * 1000;
    }
    const t = Date.parse(raw);

    return Number.isNaN(t) ? 0 : t;
};

/** YYYY-MM-DD label for a mix's date, '' when unknown. */
export const mixDateLabel = (mix: MixItem): string => {
    const raw = mixRawDate(mix);

    if (!raw) {
        return '';
    }
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
        return raw.slice(0, 10);
    }
    const ms = mixDateMs(mix);

    return ms > 0 ? new Date(ms).toISOString().slice(0, 10) : '';
};

/** Default order: popularity (log plays) combined with freshness (1 year half-life). */
const mixScore = (mix: MixItem, nowMs: number): number => {
    const plays = Math.log10((mix.views || 0) + 1) / 7;
    const t = mixDateMs(mix);
    const fresh = t > 0 ? Math.exp(-Math.max(0, nowMs - t) / (365 * 24 * 3600 * 1000)) : 0;

    return plays * 0.6 + fresh * 0.4;
};

/**
 * Split a long row list into two parallel columns for a wide screen (the owner's "put the lists
 * in 2 columns" ask). Ranks stay readable down-then-across: column 1 holds the first half, column
 * 2 the second, so a 1..50 chart reads 1..25 left and 26..50 right. Short lists (< 8 rows) stay a
 * single column; the CSS drops back to one column on a narrow window anyway.
 */
export const splitColumns = <T,>(items: T[]): T[][] => {
    if (items.length < 8) {
        return [items];
    }
    const half = Math.ceil(items.length / 2);

    return [items.slice(0, half), items.slice(half)];
};

/**
 * Sort mixes. 'top' keeps the search order when no row carries a date yet (relevance is better
 * than a blind shuffle), otherwise ranks by popularity x freshness.
 */
export const sortMixes = (items: MixItem[], sort: MixSort): MixItem[] => {
    if (sort === 'plays') {
        return [...items].sort((a, b) => (b.views || 0) - (a.views || 0));
    }
    if (sort === 'newest') {
        return [...items].sort((a, b) => mixDateMs(b) - mixDateMs(a));
    }
    if (!items.some((m) => mixDateMs(m) > 0)) {
        return items;
    }
    const nowMs = Date.now();

    return [...items].sort((a, b) => mixScore(b, nowMs) - mixScore(a, nowMs));
};
