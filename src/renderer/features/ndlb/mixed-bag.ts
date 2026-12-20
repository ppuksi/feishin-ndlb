export interface MixedBag {
    engines: MixSourceName[];
    perSource: number;
}

/**
 * Mixed-bag settings for the DJ-set search: which engines the "Mixed bag" source asks
 * (top N per engine, fused by the bridge with reciprocal rank fusion).
 *
 * Stored per client in localStorage under `ndlb:mixed-bag`; the DJ Sets page reads it when
 * source = 'mixed' and passes the list and the per-engine count on every /mixes call.
 */
export type MixSourceName =
    | 'hearthis'
    | 'house-mixes'
    | 'itunes'
    | 'mixcloud'
    | 'mixed'
    | 'nts'
    | 'podcast'
    | 'soundcloud'
    | 'youtube';

export const MIX_SOURCES: Array<{ id: MixSourceName; label: string }> = [
    { id: 'youtube', label: 'YouTube' },
    { id: 'mixcloud', label: 'Mixcloud' },
    { id: 'soundcloud', label: 'SoundCloud' },
    { id: 'podcast', label: 'Podcast RSS' },
    { id: 'itunes', label: 'Apple Podcasts' },
    { id: 'hearthis', label: 'hearthis.at' },
    { id: 'nts', label: 'NTS Radio' },
    { id: 'house-mixes', label: 'House-Mixes' },
    { id: 'mixed', label: 'Mixed bag' },
];

export const MIX_ENGINES: Array<{ id: Exclude<MixSourceName, 'mixed'>; label: string }> = [
    { id: 'youtube', label: 'YouTube' },
    { id: 'mixcloud', label: 'Mixcloud' },
    { id: 'soundcloud', label: 'SoundCloud' },
    { id: 'podcast', label: 'Podcast RSS' },
    { id: 'itunes', label: 'Apple Podcasts' },
    { id: 'hearthis', label: 'hearthis.at' },
    { id: 'nts', label: 'NTS Radio' },
    { id: 'house-mixes', label: 'House-Mixes' },
];

const BAG_KEY = 'ndlb:mixed-bag';
const SOURCE_KEY = 'ndlb:mix-source';

export const defaultBag = (): MixedBag => ({
    engines: MIX_ENGINES.map((e) => e.id),
    perSource: 4,
});

export const readMixedBag = (): MixedBag => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(BAG_KEY) || 'null');
        const engines = Array.isArray(raw?.engines)
            ? (raw.engines.filter((x: unknown) =>
                  MIX_ENGINES.some((e) => e.id === x),
              ) as MixSourceName[])
            : [];
        const perSource = Number(raw?.perSource);

        return {
            engines: engines.length ? engines : defaultBag().engines,
            perSource: perSource >= 1 && perSource <= 25 ? perSource : 4,
        };
    } catch {
        return defaultBag();
    }
};

export const writeMixedBag = (bag: MixedBag) => {
    try {
        window.localStorage.setItem(BAG_KEY, JSON.stringify(bag));
    } catch {
        /* localStorage unavailable */
    }
};

export const readMixSource = (): MixSourceName => {
    try {
        const raw = window.localStorage.getItem(SOURCE_KEY);

        if (raw && MIX_SOURCES.some((s) => s.id === raw)) {
            return raw as MixSourceName;
        }
    } catch {
        /* ignore */
    }

    return 'youtube';
};

export const writeMixSource = (source: MixSourceName) => {
    try {
        window.localStorage.setItem(SOURCE_KEY, source);
    } catch {
        /* ignore */
    }
};
