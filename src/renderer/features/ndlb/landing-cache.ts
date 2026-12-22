/**
 * Discover landing snapshot: paint the landing from the last answers instead of asking the
 * bridge again (port of tempus ndlb.68 `NdlbLandingCache`, persisted here because Feishin has
 * localStorage and a query cache that survives a reload, while the Android cache died with the
 * process).
 *
 * Shape: a small localStorage snapshot per bridge base URL, holding the react-query KEY (JSON) ->
 * answer pairs with their timestamp. At mount the cached answers are hydrated into react-query
 * (`setQueryData`) so the first frame is full; the queries' own staleTime is the 5 min TTL, so
 * after the TTL react-query revalidates normally.
 *
 * Two rules from the audit (`104` on the Android side):
 *   - never store a `pending: true` (or `error`) answer — a stored pending answer turns the fast
 *     path into an empty "warming up" landing for the whole TTL;
 *   - a key with an `undefined` part is skipped: react-query hashes `undefined` and `null`
 *     differently, so a JSON round-trip would hydrate an entry nothing ever reads.
 */
import type { QueryClient } from '@tanstack/react-query';

export const LANDING_TTL_MS = 5 * 60 * 1000;

const STORE_KEY = 'ndlb:landing';
/** query keys kept per bridge (the landing's three queries plus a few seeds) */
const MAX_ENTRIES = 24;
/** bridge base URLs kept */
const MAX_BASES = 3;

interface SnapshotEntry {
    /** epoch ms when the answer arrived */
    at: number;
    /** the answer itself */
    data: unknown;
    /** JSON of the react-query key */
    key: string;
}

type Store = Record<string, SnapshotEntry[]>;

const readStore = (): Store => {
    try {
        const raw = window.localStorage.getItem(STORE_KEY);
        const parsed = JSON.parse(raw || '{}');

        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Store)
            : {};
    } catch {
        return {};
    }
};

const writeStore = (store: Store) => {
    try {
        window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch {
        /* localStorage unavailable or full: the snapshot is an optimisation, never a dependency */
    }
};

/** JSON of a query key, or null when a part cannot survive a round trip. */
const landingKeyOf = (key: unknown[]): null | string => {
    if (key.some((part) => part === undefined)) {
        return null;
    }

    try {
        return JSON.stringify(key);
    } catch {
        return null;
    }
};

/** Hydrate the react-query cache from the snapshot. Returns how many keys were filled in. */
export const hydrateLanding = (queryClient: QueryClient, baseUrl: string): number => {
    const rows = readStore()[baseUrl];

    if (!rows || rows.length === 0) {
        return 0;
    }

    const now = Date.now();
    let hydrated = 0;

    rows.forEach((row) => {
        if (!row || now - (row.at || 0) > LANDING_TTL_MS) {
            return;
        }

        try {
            const parsed = JSON.parse(row.key) as unknown[];

            // never overwrite an answer that is already in memory (the warm-up writes some of these
            // keys): setQueryData would stamp it fresh for another full TTL
            if (queryClient.getQueryData(parsed) === undefined) {
                queryClient.setQueryData(parsed, row.data);
                hydrated += 1;
            }
        } catch {
            /* one corrupt row must not cost the rest of the snapshot */
        }
    });

    return hydrated;
};

/** Write-through after a query answered: the same answer the user just saw. */
export const rememberLanding = (baseUrl: string, key: unknown[], data: unknown): boolean => {
    if (!baseUrl || !data || typeof data !== 'object') {
        return false;
    }

    const payload = data as { error?: string; pending?: boolean };

    if (payload.pending || payload.error) {
        return false;
    }

    const id = landingKeyOf(key);

    if (!id) {
        return false;
    }

    const store = readStore();
    const rows = (store[baseUrl] || []).filter((row) => row.key !== id);

    rows.unshift({ at: Date.now(), data, key: id });
    store[baseUrl] = rows.slice(0, MAX_ENTRIES);

    Object.keys(store)
        .sort((a, b) => (store[b]?.[0]?.at || 0) - (store[a]?.[0]?.at || 0))
        .slice(MAX_BASES)
        .forEach((stale) => {
            delete store[stale];
        });

    writeStore(store);

    return true;
};
