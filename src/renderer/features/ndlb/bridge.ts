import { firstCredit } from '/@/renderer/features/ndlb/credit';

/**
 * Client for the navidrome-lidarr-bridge (the Navidrome-side "missing albums" service).
 *
 * The bridge base URL is resolved from the user data the operator writes into Feishin's
 * electron-store under the key `ndlb` ({ baseUrl?, token?, enabled? }); when no baseUrl is
 * configured it falls back to the current Navidrome host on port 8687.
 *
 * POST /request is guarded by the bridge: an allowlisted Origin (the Navidrome panel origins)
 * OR the X-NDLB-Token header (a non-browser client, which is what this renderer is: its Origin
 * is `null` because the app loads from file://). A request with neither is refused with 403.
 */

export interface BridgeTarget {
    baseUrl: string;
    token?: string;
}

export interface MissingAlbum {
    cover?: string;
    id?: number;
    mbid?: string;
    requestable?: boolean;
    requested?: boolean;
    source?: string;
    title: string;
    type?: string;
    year?: string;
}

export interface MissingResponse {
    artist?: string;
    artistMbid?: null | string;
    held?: { title?: string; year?: string }[];
    hint?: string;
    missing?: MissingAlbum[];
    monitored?: boolean;
    owned?: number;
}

export interface NdlbConfig {
    baseUrl?: string;
    enabled?: boolean;
    token?: string;
}

const SETTINGS_KEY = 'ndlb';

export const deriveBridgeUrl = (serverUrl: string | undefined): null | string => {
    if (!serverUrl) {
        return null;
    }

    try {
        const url = new URL(serverUrl);

        // the bridge is plain HTTP on the LAN whatever scheme the music server uses
        return `http://${url.hostname}:8687`;
    } catch {
        return null;
    }
};

export const loadBridgeTarget = async (
    serverUrl: string | undefined,
): Promise<BridgeTarget | null> => {
    let stored: NdlbConfig | null = null;

    try {
        stored = (await window.api.localSettings.get(SETTINGS_KEY)) as NdlbConfig | null;
    } catch {
        stored = null;
    }

    if (!stored) {
        try {
            stored = JSON.parse(
                window.localStorage.getItem(SETTINGS_KEY) || 'null',
            ) as NdlbConfig | null;
        } catch {
            stored = null;
        }
    }

    if (stored?.enabled === false) {
        return null;
    }

    const baseUrl = (stored?.baseUrl || deriveBridgeUrl(serverUrl) || '').replace(/\/+$/, '');

    if (!baseUrl) {
        return null;
    }

    return { baseUrl, token: stored?.token || undefined };
};

const authHeaders = (target: BridgeTarget): Record<string, string> => {
    return target.token ? { 'X-NDLB-Token': target.token } : {};
};

/**
 * A bridge call that cannot leave a button spinning forever: the request gets its own timeout,
 * an outer AbortSignal (react-query's, a caller's) still cancels it, and a timeout surfaces as a
 * readable error instead of a bare AbortError. A cancelled parent keeps throwing AbortError so
 * react-query treats it as a cancelled query rather than a failure.
 */
const withBridgeTimeout = async <T>(
    timeoutMs: number,
    run: (signal: AbortSignal) => Promise<T>,
    outer?: AbortSignal,
    timeoutLabel = 'bridge request timed out',
): Promise<T> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const forward = () => controller.abort();

    if (outer) {
        if (outer.aborted) {
            controller.abort();
        } else {
            outer.addEventListener('abort', forward, { once: true });
        }
    }

    try {
        return await run(controller.signal);
    } catch (err) {
        if (err instanceof Error && err.name === 'AbortError' && !outer?.aborted) {
            throw new Error(timeoutLabel);
        }

        throw err;
    } finally {
        window.clearTimeout(timer);
        outer?.removeEventListener('abort', forward);
    }
};

/** A preview URL lookup is one bridge DB read: 10 s is generous, and matches the mpv command cap. */
const PREVIEW_TIMEOUT_MS = 10000;

/** /request and /tracklist both wait on a lane: long enough for a queue, short enough to fail. */
const LANE_READ_TIMEOUT_MS = 30000;
// A tracklist lookup can be a phone fetch (~15 s) + OpenAny (~25 s) + Deezer line enrichment
// (~8 s) on its first cold call; 30 s turned that into "bridge request timed out".
const TRACKLIST_TIMEOUT_MS = 120000;

const MISSING_CACHE_TTL_MS = 300000; // 5 min: the bridge caches /missing for 10 min anyway

const MISSING_LS_PREFIX = 'ndlb:missing:';

interface MissingCacheEntry {
    at: number;
    data: MissingResponse;
}

const missingCache = new Map<string, MissingCacheEntry>();

/** The last /missing answer for an artist survives a Feishin restart (localStorage), so a
 * revisit paints instantly and revalidates in the background instead of "Checking ...". */
const missingReadDisk = (key: string): MissingCacheEntry | null => {
    try {
        const raw = window.localStorage.getItem(MISSING_LS_PREFIX + key);

        if (!raw) {
            return null;
        }

        const parsed = JSON.parse(raw) as { at?: number; data?: MissingResponse };

        return parsed?.data ? { at: Number(parsed.at || 0), data: parsed.data } : null;
    } catch {
        return null;
    }
};

const missingWriteDisk = (key: string, entry: MissingCacheEntry): void => {
    try {
        window.localStorage.setItem(MISSING_LS_PREFIX + key, JSON.stringify(entry));
    } catch {
        // quota or a disabled storage: the in-memory cache still works for this session
    }
};

const missingDeleteDisk = (key: string): void => {
    try {
        window.localStorage.removeItem(MISSING_LS_PREFIX + key);
    } catch {
        // ignore
    }
};

export const fetchMissing = async (
    target: BridgeTarget,
    artistId: string,
    signal?: AbortSignal,
    opts?: { forceRefresh?: boolean },
): Promise<MissingResponse> => {
    const key = `${target.baseUrl}|${artistId}`;

    if (!opts?.forceRefresh) {
        const hit = missingCache.get(key);

        if (hit && Date.now() - hit.at < MISSING_CACHE_TTL_MS) {
            return hit.data;
        }
    }

    const res = await fetch(
        `${target.baseUrl}/missing?id=${encodeURIComponent(artistId)}${opts?.forceRefresh ? '&refresh=1' : ''}`,
        {
            headers: authHeaders(target),
            signal,
        },
    );

    if (!res.ok) {
        throw new Error(`bridge ${res.status}`);
    }

    const data = (await res.json()) as MissingResponse;

    missingCache.set(key, { at: Date.now(), data });
    missingWriteDisk(key, { at: Date.now(), data });

    return data;
};

export const invalidateMissingCache = (target: BridgeTarget, artistId: string): void => {
    // Called after a single-album request: the cached list for this artist is stale now.
    const key = `${target.baseUrl}|${artistId}`;
    missingCache.delete(key);
    missingDeleteDisk(key);
};

/**
 * Drop every cached /missing answer, in memory and on disk. The settings "Clear local markers"
 * row calls this: removing only the localStorage rows would leave the in-memory map serving the
 * old lists for up to MISSING_CACHE_TTL_MS (fetchMissing short-circuits on it).
 */
export const clearMissingCache = (): number => {
    let removed = 0;

    missingCache.clear();

    try {
        const keys: string[] = [];

        for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);

            if (key && key.startsWith(MISSING_LS_PREFIX)) {
                keys.push(key);
            }
        }

        keys.forEach((key) => {
            window.localStorage.removeItem(key);
            removed += 1;
        });
    } catch {
        /* localStorage unavailable: the in-memory cache is already cleared */
    }

    return removed;
};

/**
 * Synchronous cache read (no fetch): the Missing albums block calls this on mount so
 * revisiting an artist paints the list straight away instead of flashing "Checking the
 * library..." and refetching what the bridge has already answered. Any age: the component
 * always revalidates right after (the bridge answers from its own DB in milliseconds).
 */
export const peekMissing = (target: BridgeTarget, artistId: string): MissingResponse | null => {
    const key = `${target.baseUrl}|${artistId}`;
    const mem = missingCache.get(key);

    if (mem) {
        return mem.data;
    }

    const disk = missingReadDisk(key);

    if (disk) {
        missingCache.set(key, disk);

        return disk.data;
    }

    return null;
};

export const requestMissingAlbum = async (
    target: BridgeTarget,
    mbid: string,
    timeoutMs = LANE_READ_TIMEOUT_MS,
): Promise<{ albumId?: number; alreadyOwned?: boolean; requested?: string }> => {
    // This was the one POST without a cap: a stalled bridge left the tile on "Requesting..."
    // with its button disabled until the app was reloaded.
    return withBridgeTimeout(timeoutMs, async (signal) => {
        const res = await fetch(`${target.baseUrl}/request`, {
            body: JSON.stringify({ mbid }),
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(target),
            },
            method: 'POST',
            signal,
        });

        const data = (await res.json().catch(() => null)) as null | {
            albumId?: number;
            error?: string;
            requested?: string;
        };

        if (!res.ok) {
            throw new Error(data?.error || `bridge ${res.status}`);
        }

        return data ?? {};
    });
};

export interface DiscographyResponse {
    artist?: string;
    count?: number;
    failed?: { error?: string; title?: string }[];
    requested?: string[];
    skipped?: string[];
}

/**
 * POST /request-discography: the bridge asks Lidarr for every missing studio album of the artist
 * in one go (artist monitored once, each album monitored, one AlbumSearch command). Albums already
 * requested or not requestable come back in `skipped`; per-album failures in `failed`.
 */
export const requestDiscography = async (
    target: BridgeTarget,
    artistId: string,
    timeoutMs = 120000,
): Promise<DiscographyResponse> => {
    // A bulk grab can take minutes on a big discography (ensure_monitored per album, then the
    // search); without a cap a hung bridge would leave the button on "Grabbing..." forever.
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let data: (DiscographyResponse & { error?: string }) | null;

    try {
        res = await fetch(`${target.baseUrl}/request-discography`, {
            body: JSON.stringify({ id: artistId }),
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(target),
            },
            method: 'POST',
            signal: controller.signal,
        });
        // Read the body inside the same abort window: a bridge that sends headers and then
        // stalls would otherwise hang here with the timer already cleared.
        data = (await res.json().catch(() => null)) as
            | (DiscographyResponse & { error?: string })
            | null;
    } catch (err) {
        throw new Error(
            err instanceof Error && err.name === 'AbortError'
                ? 'bridge request timed out'
                : 'bridge unreachable',
        );
    } finally {
        window.clearTimeout(timer);
    }

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface DiscoverAlbum {
    albumId?: null | string;
    cover?: string;
    mbid: string;
    owned?: boolean;
    source?: string;
    title: string;
    type?: string;
    year?: string;
}

export interface DiscoverArtistDetail {
    albumCount?: number;
    artist: DiscoverArtistInfo;
    artistId?: null | string;
    cached?: boolean;
    discography?: DiscoverAlbum[];
    discographyCounts?: { album?: number; ep?: number; single?: number };
    discographyError?: boolean;
    discographySource?: string;
    error?: string;
    generatedAt?: number;
    matchedBy?: 'mbid' | 'name' | null;
    owned?: boolean;
    /** single + ep release groups (bridge/artist v2), newest first */
    singles?: DiscoverAlbum[];
}

export interface DiscoverArtistInfo {
    area?: string;
    begin?: string;
    bio?: null | string;
    country?: string;
    disambiguation?: string;
    end?: string;
    ended?: boolean;
    gender?: string;
    genres?: string[];
    image?: null | string;
    links?: { type: string; url: string }[];
    mbid: string;
    name: string;
    sortName?: string;
    tags?: string[];
    type?: string;
}

export interface DiscoverArtistRow {
    albumCount: number;
    albumCountInDb?: number;
    artistId: null | string;
    comment?: string;
    matchedBy?: 'mbid' | 'name' | null;
    mbid: string;
    name: string;
    nbFan?: null | number;
    newRelease?: boolean;
    owned: boolean;
    /** explore-engine explanation: shared tags / graph circle / listeners line */
    reason?: DiscoverReason | string;
    score: number;
    tier?: string;
}

export interface DiscoverReason {
    kind?: string;
    tags?: string[];
    text?: string;
}

export interface DiscoverResponse {
    algorithm?: string;
    artist: { id?: string; mbid?: null | string; name?: string };
    error?: string;
    generatedAt?: null | number;
    mode?: string;
    pending?: boolean;
    scoreScale?: string;
    similar: DiscoverArtistRow[];
    source?: string;
    stale?: boolean;
}

/** GET /artist?mbid= — MusicBrainz/Wikipedia/Deezer detail + discography, ownership fresh. */
export const fetchArtistDetail = async (
    target: BridgeTarget,
    mbid: string,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<DiscoverArtistDetail> => {
    const params = new URLSearchParams({ mbid });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/artist?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });

    const data = (await res.json().catch(() => null)) as DiscoverArtistDetail | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? { artist: { mbid, name: '' } };
};

/** Cached artist picture (bridge 302s to the Deezer image; 404 → the img onError fallback). */
export const artistImageUrl = (baseUrl: string, mbid: string, name?: string): string => {
    const params = new URLSearchParams({ mbid });

    if (name) {
        params.set('name', name);
    }

    return `${baseUrl}/artist-image?${params.toString()}`;
};

export interface DiscoverTopSong {
    album?: string;
    artist?: string;
    cover?: string;
    deezerId?: string;
    durationMs?: number;
    owned?: boolean;
    preview?: string;
    songId?: string;
    title: string;
}

/** GET /libpreview?id= — own-library 30 s preview: Navidrome mp3 64 kbps stream URL. */
export const fetchLibPreview = async (
    target: BridgeTarget,
    songId: string,
): Promise<null | string> => {
    const params = new URLSearchParams({ id: songId });

    // A preview is a button, not a data table: never let it hang. Any failure (timeout, 500,
    // offline) is the same answer to the caller, "no URL", and the button just stops.
    try {
        const data = await withBridgeTimeout(PREVIEW_TIMEOUT_MS, async (signal) => {
            const res = await fetch(`${target.baseUrl}/libpreview?${params.toString()}`, {
                headers: authHeaders(target),
                signal,
            });

            if (!res.ok) {
                return null;
            }

            return (await res.json().catch(() => null)) as null | { url?: string };
        });

        return data?.url || null;
    } catch {
        return null;
    }
};

/** GET /preview?deezerId= — fresh signed 30 s preview URL (Deezer URLs expire in ~15 min). */
export const fetchFreshPreview = async (
    target: BridgeTarget,
    deezerId: string,
): Promise<null | string> => {
    const params = new URLSearchParams({ deezerId });

    try {
        const data = await withBridgeTimeout(PREVIEW_TIMEOUT_MS, async (signal) => {
            const res = await fetch(`${target.baseUrl}/preview?${params.toString()}`, {
                headers: authHeaders(target),
                signal,
            });

            if (!res.ok) {
                return null;
            }

            return (await res.json().catch(() => null)) as null | { preview?: string };
        });

        return data?.preview || null;
    } catch {
        return null;
    }
};

/**
 * 30 s preview for a track we only know by NAME (album tracklist rows, discography single rows):
 * Deezer track search on "<artist> <title>" and the first hit's preview URL. Used by the preview
 * button of rows that carry no preview/deezerId of their own; never throws (a failed lookup is
 * simply "no preview").
 */
export const fetchNamePreview = async (
    target: BridgeTarget,
    artist: string,
    title: string,
): Promise<null | string> => {
    const query = `${artist} ${title}`.trim();

    if (!query) {
        return null;
    }

    try {
        const res = await searchTracks(target, query, 4);
        const items = res.items ?? [];
        const wanted = title.trim().toLowerCase();
        const hit =
            items.find((it) => (it.title || '').trim().toLowerCase() === wanted) || items[0];

        if (!hit) {
            return null;
        }
        if (hit.preview) {
            return hit.preview;
        }

        return hit.deezerId ? await fetchFreshPreview(target, hit.deezerId) : null;
    } catch {
        return null;
    }
};

export interface MoverItem {
    artist?: string;
    change?: 'new' | number;
    cover?: string;
    deezerId?: string;
    label?: string;
    owned?: boolean;
    prevRank?: null | number;
    rank?: number;
    songId?: string;
    title?: string;
}

export interface MoversResponse {
    against?: string;
    count?: number;
    date?: string;
    down?: number;
    enough?: boolean;
    error?: string;
    genre?: string;
    gone?: number;
    items?: MoverItem[];
    label?: string;
    message?: string;
    new?: number;
    trackedDays?: number;
    up?: number;
}

/** GET /movers?genre= — rank changes between the last two daily chart snapshots. */
export const fetchMovers = async (
    target: BridgeTarget,
    genre = 'beatport-top',
    opts?: { signal?: AbortSignal },
): Promise<MoversResponse> => {
    const params = new URLSearchParams({ genre });

    const res = await fetch(`${target.baseUrl}/movers?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as MoversResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data || {};
};

export interface ChartItem {
    album?: string;
    artist?: string;
    cover?: string;
    deezerId?: string;
    durationMs?: number;
    owned?: boolean;
    preview?: string;
    rank?: number;
    songId?: string;
    title: string;
}

export interface ChartsResponse {
    cached?: boolean;
    count?: number;
    error?: string;
    generatedAt?: number;
    genre?: string;
    items?: ChartItem[];
    label?: string;
    note?: string;
    /** the bridge has never fetched this genre yet and is doing it in the background */
    pending?: boolean;
    playlist?: null | { id?: string; nbTracks?: number; title?: string };
    source?: string;
    stale?: boolean;
}

/** GET /charts?genre=<key>[&limit=50] — Deezer genre chart or curated genre Top-100 playlist. */
export const fetchCharts = async (
    target: BridgeTarget,
    genre: string,
    limit = 50,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<ChartsResponse> => {
    const params = new URLSearchParams({ genre, limit: String(limit) });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/charts?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as ChartsResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface RemixesResponse {
    count?: number;
    error?: string;
    items?: RemixItem[];
    /** the bridge fills a cold answer in the background; poll until it clears */
    pending?: boolean;
    title?: string;
}

export interface RemixItem {
    album?: string;
    artist?: string;
    cover?: string;
    deezerId?: string;
    durationMs?: number;
    owned?: boolean;
    preview?: string;
    /** Navidrome song id of the owned variant: the golden play needs it (no id -> no play) */
    songId?: string;
    source?: string;
    title: string;
    year?: string;
}

/**
 * GET /remixes?title=&artist=&limit=10[&refresh=1] — remix/extended variants of a track.
 *
 * The artist param is a SEARCH query, so it is built from the FIRST credit only (credit.ts):
 * sending a joined credit line ("Armin van Buuren • Avalan") matched nothing while the endpoint
 * itself was healthy. The caller keeps the full credit for its own row filtering.
 * `refresh=1` forces the bridge's synchronous multi-source fan-out (the Remix window's reload).
 */
export const fetchRemixes = async (
    target: BridgeTarget,
    title: string,
    artist: string,
    limit = 10,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<RemixesResponse> => {
    const params = new URLSearchParams({
        artist: firstCredit(artist),
        limit: String(limit),
        title,
    });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/remixes?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as null | RemixesResponse;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface MixesResponse {
    asked?: string[];
    count?: number;
    /** mixed-bag only: per-engine status, `ok` | `empty` | `error` */
    engines?: Record<string, string>;
    error?: string;
    items?: MixItem[];
    perSource?: number;
    query?: string;
    /** how many rows the bridge holds for this query (only sent when it is more than `count`) */
    total?: number;
}

export interface MixItem {
    /** direct audio URL (podcast RSS rows); other engines leave it empty */
    audioUrl?: string;
    channel?: string;
    created?: string;
    /** yt-dlp page/stream URL for rows whose id is not a YouTube id (house-mixes stream) */
    downloadUrl?: string;
    durationSec?: number;
    /** podcast feed id for a podcast row */
    feed?: string;
    id?: string;
    /** already on the library side: the file is on the pool or a matching album is owned */
    inLibrary?: boolean;
    /** Navidrome album id for a row the bridge found in the library (golden library play) */
    libraryAlbumId?: string;
    source?: string;
    /** engines that returned this row (mixed-bag rows only) */
    sources?: string[];
    tags?: string[];
    thumbnail?: string;
    title?: string;
    /** mixlane upload date (YYYY-MM-DD), present for YouTube/SoundCloud rows */
    uploadDate?: string;
    url?: string;
    views?: number;
}

/** GET /mixes?q=&limit=12 — full mixes (host mixlane: yt-dlp search, >= 10 min). */
export const fetchMixes = async (
    target: BridgeTarget,
    q: string,
    limit = 12,
    opts?: {
        perSource?: number;
        signal?: AbortSignal;
        source?:
            | 'hearthis'
            | 'house-mixes'
            | 'itunes'
            | 'mixcloud'
            | 'mixed'
            | 'nts'
            | 'podcast'
            | 'soundcloud'
            | 'youtube';
        sources?: string;
    },
): Promise<MixesResponse> => {
    const params = new URLSearchParams({
        limit: String(limit),
        q,
        source: opts?.source || 'youtube',
    });

    if (opts?.sources) {
        params.set('sources', opts.sources);
    }
    if (opts?.perSource) {
        params.set('perSource', String(opts.perSource));
    }

    const res = await fetch(`${target.baseUrl}/mixes?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as MixesResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface DiscoverTopSongs {
    artist?: { mbid?: string; name?: string };
    cached?: boolean;
    count?: number;
    error?: string;
    generatedAt?: number;
    pending?: boolean;
    songs?: DiscoverTopSong[];
    source?: string;
}

/** GET /top-songs?mbid=&name=&limit= — Deezer top tracks with fresh owned flags. */
export const fetchTopSongs = async (
    target: BridgeTarget,
    mbid: string,
    name: string,
    limit = 20,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<DiscoverTopSongs> => {
    const params = new URLSearchParams({ limit: String(limit), name });

    if (mbid) {
        params.set('mbid', mbid);
    }

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/top-songs?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as DiscoverTopSongs | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface DiscoverAlbumDetail {
    album: DiscoverAlbumFull;
    albumId?: null | string;
    artist?: { mbid?: string; name?: string };
    cached?: boolean;
    error?: string;
    generatedAt?: number;
    owned?: boolean;
    partial?: boolean;
}

export interface DiscoverAlbumFull {
    albumId?: null | string;
    artistMbid?: string;
    artistName?: string;
    cover?: string;
    date?: string;
    label?: string;
    lengthMs?: number;
    mbid: string;
    owned?: boolean;
    releaseDate?: string;
    releaseId?: string;
    releaseTitle?: string;
    secondaryTypes?: string[];
    tags?: string[];
    title: string;
    trackCount?: number;
    tracks?: DiscoverTrack[];
    type?: string;
    year?: string;
}

export interface DiscoverTrack {
    lengthMs?: number;
    owned?: boolean;
    position?: string;
    /** Navidrome songId when the library holds this track (golden play on the album page) */
    songId?: string;
    title: string;
}

/** GET /release-group?mbid= — MusicBrainz album detail, tracklist and fresh ownership. */
export const fetchAlbumDetail = async (
    target: BridgeTarget,
    rgMbid: string,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<DiscoverAlbumDetail> => {
    const params = new URLSearchParams({ mbid: rgMbid });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/release-group?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as
        | (DiscoverAlbumDetail & { error?: string })
        | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? { album: { mbid: rgMbid, title: '' } };
};

export interface RequestArtistResponse {
    artist?: string;
    count?: number;
    error?: string;
    failed?: { error?: string; title?: string }[];
    lidarrArtistId?: number;
    requested?: string[];
    skipped?: string[];
}

const DISCOVER_CACHE_TTL_MS = 300000; // 5 min; the bridge keeps the ListenBrainz rows 7 days

const discoverCache = new Map<string, { at: number; data: DiscoverResponse }>();

/**
 * GET /discover: similar artists for `artistId`, or (no id) for a random owned artist the
 * bridge picks. The bridge answers from its ListenBrainz cache instantly; this map only spares
 * the round trip on quick back-and-forth navigation. A random seed is never cached here.
 */
export type DiscoverMode = 'adventurous' | 'balanced' | 'conservative';

export const fetchDiscover = async (
    target: BridgeTarget,
    artistId?: string,
    opts?: {
        mode?: DiscoverMode;
        nonce?: number;
        refresh?: boolean;
        signal?: AbortSignal;
    },
): Promise<DiscoverResponse> => {
    const cacheKey = artistId
        ? `${target.baseUrl}|${artistId}|${opts?.mode || ''}|${opts?.nonce || 0}`
        : null;

    if (cacheKey && !opts?.refresh) {
        const hit = discoverCache.get(cacheKey);

        if (hit && Date.now() - hit.at < DISCOVER_CACHE_TTL_MS) {
            return hit.data;
        }
    }

    const params = new URLSearchParams();

    if (artistId) {
        params.set('artist', artistId);
    }

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    if (opts?.mode) {
        params.set('mode', opts.mode);
    }

    if (opts?.nonce) {
        params.set('nonce', String(opts.nonce));
    }

    const query = params.toString();
    const res = await fetch(`${target.baseUrl}/discover${query ? `?${query}` : ''}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });

    if (!res.ok) {
        throw new Error(`bridge ${res.status}`);
    }

    const data = (await res.json()) as DiscoverResponse;

    // never cache a pending answer (the bridge holds the rows seconds later) or a provider error
    if (cacheKey && !data.error && !data.pending) {
        discoverCache.set(cacheKey, { at: Date.now(), data });
    }

    return data;
};

/** POST /request-artist: add a Discover artist to Lidarr and grab its missing studio albums. */
export const requestArtist = async (
    target: BridgeTarget,
    mbid: string,
    timeoutMs = 180000,
): Promise<RequestArtistResponse> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let data: null | (RequestArtistResponse & { error?: string });

    try {
        res = await fetch(`${target.baseUrl}/request-artist`, {
            body: JSON.stringify({ mbid }),
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(target),
            },
            method: 'POST',
            signal: controller.signal,
        });
        data = (await res.json().catch(() => null)) as
            | null
            | (RequestArtistResponse & { error?: string });
    } catch (err) {
        throw new Error(
            err instanceof Error && err.name === 'AbortError'
                ? 'bridge request timed out'
                : 'bridge unreachable',
        );
    } finally {
        window.clearTimeout(timer);
    }

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export const coverArtUrl = (album: MissingAlbum): string | undefined => {
    if (album.cover && /^https?:\/\//i.test(album.cover)) {
        return album.cover;
    }

    if (album.mbid) {
        return `https://coverartarchive.org/release-group/${album.mbid}/front-250`;
    }

    return undefined;
};

/**
 * Cover art through the bridge: CAA front-<size> with a Deezer / iTunes fallback, fetched once
 * and served from the bridge's disk cache after that (CAA redirects to archive.org and answered
 * in 4-11 s here, and has nothing at all for many release groups).
 */
export const bridgeCoverUrl = (
    target: BridgeTarget | null | undefined,
    album: { artist?: string; mbid?: string; title?: string },
    size: 250 | 500 = 250,
): string | undefined => {
    if (!album.mbid) {
        return undefined;
    }

    if (!target) {
        return `https://coverartarchive.org/release-group/${album.mbid}/front-${size}`;
    }

    const params = new URLSearchParams({ rg: album.mbid, size: String(size) });

    if (album.artist) {
        params.set('artist', album.artist);
    }

    if (album.title) {
        params.set('title', album.title);
    }

    return `${target.baseUrl}/cover?${params.toString()}`;
};

export interface TrackRequestResponse {
    already?: boolean;
    artist?: string;
    candidates?: number;
    error?: null | string;
    id?: string;
    path?: null | string;
    responses?: number;
    /** Navidrome song id of the landed file (the bridge stamps it once the library indexes it) */
    songId?: string;
    status?:
        | 'done'
        | 'downloading'
        | 'failed'
        | 'interrupted'
        | 'lane_unhealthy'
        | 'not_found'
        | 'queued'
        | 'searching';
    title?: string;
}

/**
 * POST /track {artist,title} -> the bridge proxies to the Soulseek tracklane.
 *
 * 202 = job accepted (poll fetchTrackJob until a terminal status); 200 = a terminal status
 * already (e.g. `done` + `already: true` when the single is in the library); 503 = the lane is
 * unconnectable (its Soulseek port-forward is down - NOT "the song is not there"); 502 =
 * tracklane / the guest is down. A 503 throws with the lane's own error text.
 */
export const requestTrack = async (
    target: BridgeTarget,
    artist: string,
    title: string,
    timeoutMs = 30000,
): Promise<TrackRequestResponse> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let data: null | (TrackRequestResponse & { error?: string });

    try {
        res = await fetch(`${target.baseUrl}/track`, {
            body: JSON.stringify({ artist, title }),
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(target),
            },
            method: 'POST',
            signal: controller.signal,
        });
        data = (await res.json().catch(() => null)) as
            | null
            | (TrackRequestResponse & { error?: string });
    } catch (err) {
        throw new Error(
            err instanceof Error && err.name === 'AbortError'
                ? 'bridge request timed out'
                : 'bridge unreachable',
        );
    } finally {
        window.clearTimeout(timer);
    }

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/** GET /track/<job id> -> the job's current state. A 200 can itself be `lane_unhealthy`. */
export const fetchTrackJob = async (
    target: BridgeTarget,
    id: string,
): Promise<TrackRequestResponse> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20000);
    let res: Response;
    try {
        res = await fetch(`${target.baseUrl}/track/${encodeURIComponent(id)}`, {
            headers: authHeaders(target),
            signal: controller.signal,
        });
    } finally {
        window.clearTimeout(timer);
    }

    const data = (await res.json().catch(() => null)) as
        | null
        | (TrackRequestResponse & { error?: string });

    // a 503 carries the lane's own error text ("slskd is unconnectable ...") - surface that
    // instead of a bare status code
    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/* --- Discover v10 lookups: name -> artist, library mixes, mix download, track search --------- */

export interface ArtistCandidate {
    albumsInCommon?: number;
    area?: string;
    country?: string;
    disambiguation?: string;
    mbid: string;
    name: string;
    score: number;
    type?: string;
}

export interface ArtistSearchResponse {
    artists?: ArtistCandidate[];
    cached?: boolean;
    error?: string;
    pending?: boolean;
    query?: string;
}

/** GET /search?q= — MusicBrainz artist search (name -> mbid candidates). */
export const searchArtists = async (
    target: BridgeTarget,
    q: string,
    limit = 5,
    opts?: { signal?: AbortSignal },
): Promise<ArtistSearchResponse> => {
    const params = new URLSearchParams({ limit: String(limit), q });

    const res = await fetch(`${target.baseUrl}/search?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as ArtistSearchResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface LibraryMix {
    albumId?: string;
    cover?: string;
    durationSec?: number;
    name?: string;
    songCount?: number;
    year?: number | string;
}

export interface LibraryMixesResponse {
    artist?: string;
    count?: number;
    error?: string;
    items?: LibraryMix[];
}

/** GET /lib-mixes?artist= — DJ sets already in the Navidrome library under this artist. */
export const fetchLibraryMixes = async (
    target: BridgeTarget,
    artist: string,
    limit = 10,
    opts?: { signal?: AbortSignal },
): Promise<LibraryMixesResponse> => {
    const params = new URLSearchParams({ artist, limit: String(limit) });

    const res = await fetch(`${target.baseUrl}/lib-mixes?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as LibraryMixesResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface MixJob {
    /** 1-based yt-dlp run number / total runs (mixlane retries a failed download itself) */
    attempt?: number;
    attempts?: number;
    error?: string;
    id?: string;
    path?: string;
    /** seconds until the next attempt while status is 'retrying' */
    retryIn?: number;
    status?: 'done' | 'error' | 'retrying' | 'running' | 'unknown';
    tag?: unknown;
}

/** POST /mix-fetch {id} — download one YouTube mix into the Navidrome mixes folder. */
export const requestMixDownload = async (
    target: BridgeTarget,
    id: string,
    opts?: { artist?: string; timeoutMs?: number; title?: string; url?: string },
): Promise<MixJob> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), opts?.timeoutMs ?? 30000);
    let res: Response;
    let data: (MixJob & { error?: string }) | null;

    try {
        res = await fetch(`${target.baseUrl}/mix-fetch`, {
            body: JSON.stringify({
                artist: opts?.artist || '',
                id,
                title: opts?.title || '',
                url: opts?.url || '',
            }),
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(target),
            },
            method: 'POST',
            signal: controller.signal,
        });
        data = (await res.json().catch(() => null)) as (MixJob & { error?: string }) | null;
    } catch (err) {
        throw new Error(
            err instanceof Error && err.name === 'AbortError'
                ? 'bridge request timed out'
                : 'bridge unreachable',
        );
    } finally {
        window.clearTimeout(timer);
    }

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/** GET /mix-job?id= — state of a mix download (running | done | error). */
export const fetchMixJob = async (target: BridgeTarget, id: string): Promise<MixJob> => {
    const params = new URLSearchParams({ id });
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 20000);
    let res: Response;

    try {
        res = await fetch(`${target.baseUrl}/mix-job?${params.toString()}`, {
            headers: authHeaders(target),
            signal: controller.signal,
        });
    } finally {
        window.clearTimeout(timer);
    }

    const data = (await res.json().catch(() => null)) as MixJob | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface DiscoverSearchTrack {
    album?: string;
    artist?: string;
    cover?: string;
    deezerId?: string;
    durationMs?: number;
    owned?: boolean;
    preview?: string;
    songId?: string;
    source?: string;
    title: string;
}

export interface TrackSearchResponse {
    count?: number;
    error?: string;
    items?: DiscoverSearchTrack[];
    query?: string;
}

/** GET /search-tracks?q= — Deezer track search with ownership flags (title search). */
export const searchTracks = async (
    target: BridgeTarget,
    q: string,
    limit = 30,
    opts?: { signal?: AbortSignal },
): Promise<TrackSearchResponse> => {
    const params = new URLSearchParams({ limit: String(limit), q });

    const res = await fetch(`${target.baseUrl}/search-tracks?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as null | TrackSearchResponse;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface DiscoverArtistByIdDetail extends DiscoverArtistDetail {
    candidates?: ArtistCandidate[];
    libraryId?: string;
    libraryName?: string;
    resolved?: boolean;
    resolvedBy?: string;
}

/** GET /artist?id=<navidrome artist id> — library artist resolved to a MusicBrainz artist. */
export const fetchArtistById = async (
    target: BridgeTarget,
    artistId: string,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<DiscoverArtistByIdDetail> => {
    const params = new URLSearchParams({ id: artistId });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/artist?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as DiscoverArtistByIdDetail | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? { artist: { mbid: '', name: '' } };
};

export interface GenreArtist {
    albumCount?: number;
    area?: string;
    country?: string;
    disambiguation?: string;
    mbid: string;
    name: string;
    owned?: boolean;
    score?: number;
    tags?: string[];
    type?: string;
}

export interface GenreResponse {
    artists?: GenreArtist[];
    count?: number;
    error?: string;
    pending?: boolean;
    rows?: GenreRow[];
    source?: string;
    tag?: string;
}

export interface GenreRow {
    album?: string;
    artist?: string;
    cover?: string;
    deezerId?: string;
    mbid?: string;
    owned?: boolean;
    preview?: string;
    title?: string;
}

/** GET /genre?tag= — genre dive: artists (and rows) for a MusicBrainz tag. */
export const fetchGenre = async (
    target: BridgeTarget,
    tag: string,
    limit = 30,
    opts?: { signal?: AbortSignal },
): Promise<GenreResponse> => {
    const params = new URLSearchParams({ limit: String(limit), tag });

    const res = await fetch(`${target.baseUrl}/genre?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as GenreResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/* ---------------------------------------------------------------------------------------------
 * v11 explore engine: similar albums (album page) + genre hub (tag page).
 * Shapes: docs/vera-discovery-engine-20261219.md §7 (musicdb -> bridge proxies).
 * ------------------------------------------------------------------------------------------- */

export interface SimilarAlbumItem {
    albumId?: null | string;
    artist?: string;
    artistMbid?: string;
    cover?: string;
    owned?: boolean;
    reason?: string;
    rgMbid: string;
    score?: number;
    title: string;
    type?: string;
    year?: string;
}

export interface SimilarAlbumsResponse {
    error?: string;
    items: SimilarAlbumItem[];
    pending?: boolean;
    seed?: { artist?: string; artistMbid?: string; rgMbid?: string; title?: string; year?: string };
}

export const fetchSimilarAlbums = async (
    target: BridgeTarget,
    rgMbid: string,
    opts?: { limit?: number; mode?: DiscoverMode; nonce?: number; signal?: AbortSignal },
): Promise<SimilarAlbumsResponse> => {
    const params = new URLSearchParams({ rg: rgMbid });

    if (opts?.limit) {
        params.set('limit', String(opts.limit));
    }

    if (opts?.mode) {
        params.set('mode', opts.mode);
    }

    if (opts?.nonce) {
        params.set('nonce', String(opts.nonce));
    }

    const res = await fetch(`${target.baseUrl}/similar-albums?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });

    if (!res.ok) {
        throw new Error(`bridge ${res.status}`);
    }

    return ((await res.json()) ?? { items: [] }) as SimilarAlbumsResponse;
};

export interface GenreHubMover {
    artist?: string;
    change?: string;
    cover?: string;
    deezerId?: string;
    label?: string;
    owned?: boolean;
    prevRank?: null | number;
    rank?: number;
    songId?: string;
    title?: string;
}

export interface GenreHubNewRelease {
    albumId?: null | string;
    artist?: string;
    artistMbid?: string;
    firstRelease?: string;
    owned?: boolean;
    rgMbid?: string;
    title?: string;
    year?: string;
}

export interface GenreHubResponse {
    artists?: {
        albumCount?: number;
        mbid?: string;
        name?: string;
        owned?: boolean;
        reason?: string;
    }[];
    cached?: boolean;
    error?: string;
    hot?: {
        movers?: GenreHubMover[];
        /** bridge-owned internal prose: never render it in the UI */
        note?: string;
        rising?: GenreHubMover[];
    };
    new?: GenreHubNewRelease[];
    /** bridge-owned internal prose: never render it in the UI */
    note?: string;
    pending?: boolean;
    similar_genres?: { co?: number; lift?: number; tag?: string }[];
    tag?: string;
}

export const fetchGenreHub = async (
    target: BridgeTarget,
    tag: string,
    opts?: { limit?: number; signal?: AbortSignal },
): Promise<GenreHubResponse> => {
    const params = new URLSearchParams({ tag });

    if (opts?.limit) {
        params.set('limit', String(opts.limit));
    }

    const res = await fetch(`${target.baseUrl}/genre-hub?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });

    if (!res.ok) {
        throw new Error(`bridge ${res.status}`);
    }

    return ((await res.json()) ?? {}) as GenreHubResponse;
};

/** One row of GET /similar-songs — a fresh (not owned) track from a neighbouring artist. */
export interface SimilarSongRow {
    album?: string;
    artist?: string;
    cover?: string;
    deezerId?: string;
    durationMs?: number;
    owned?: boolean;
    preview?: string;
    similarMbid?: string;
    similarTo?: string;
    songId?: string;
    source?: string;
    title: string;
}

export interface SimilarSongsResponse {
    artist?: { id?: string; mbid?: string; name?: string };
    cached?: boolean;
    count?: number;
    error?: string;
    generatedAt?: number;
    items?: SimilarSongRow[];
    neighbours?: string[];
    /** the bridge is still walking the explore graph: poll, do not treat as empty */
    pending?: boolean;
    source?: string;
    via?: string;
}

/**
 * GET /similar-songs?artist=<nd id> — fresh songs from the seed's neighbours (explore engine's
 * similar artists, their Deezer top tracks, library-owned tracks filtered out). This replaced
 * Navidrome's getSimilarSongs2, which could only return songs already in the library.
 */
export const fetchSimilarSongs = async (
    target: BridgeTarget,
    artistId: string,
    limit = 20,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<SimilarSongsResponse> => {
    const params = new URLSearchParams({ artist: artistId, limit: String(limit) });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/similar-songs?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as null | SimilarSongsResponse;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? { items: [] };
};

export interface LatestAlbumRow {
    artist?: string;
    artistMbid?: string;
    cover?: string;
    date?: string;
    mbid: string;
    title: string;
}

/** New pieces of GET /latest — what the store learned or saw released most recently. */
export interface LatestArtistRow {
    artistId?: null | string;
    country?: string;
    genres?: string[];
    image?: string;
    mbid: string;
    name: string;
    owned?: boolean;
}

export interface LatestResponse {
    albums?: LatestAlbumRow[];
    artists?: LatestArtistRow[];
    cached?: boolean;
    error?: string;
    generatedAt?: number;
    songs?: LatestSongRow[];
}

export interface LatestSongRow {
    artist?: string;
    cover?: string;
    /** Deezer track id (bridge lookup) — lets the preview button re-mint a fresh URL */
    deezerId?: string;
    durationMs?: number;
    genre?: string;
    link?: string;
    preview?: string;
    published?: string;
    source?: string;
    title: string;
}

/** GET /latest?limit= — new artists (by enrich time), new albums (by release date), feed tracks. */
export const fetchLatest = async (
    target: BridgeTarget,
    limit = 12,
    opts?: { signal?: AbortSignal },
): Promise<LatestResponse> => {
    const params = new URLSearchParams({ limit: String(limit) });
    const res = await fetch(`${target.baseUrl}/latest?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as LatestResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/** One owned DJ set row of GET /dj-sets. */
export interface DjSetRow {
    albumId: string;
    artist?: string;
    cover?: string;
    /** when the album entered the library (ISO timestamp from Navidrome) */
    created?: string;
    durationSec?: number;
    name: string;
    songCount?: number;
    why?: string;
    year?: number | string;
}

export interface DjSetsResponse {
    cached?: boolean;
    count?: number;
    error?: string;
    generatedAt?: number;
    items?: DjSetRow[];
    note?: string;
    pending?: boolean;
    refreshing?: boolean;
    total?: number;
}

/** GET /dj-sets — every DJ set the library holds (bridge scans albums, DB-cached 12 h). */
export const fetchDjSets = async (
    target: BridgeTarget,
    limit = 200,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<DjSetsResponse> => {
    const params = new URLSearchParams({ limit: String(limit) });

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/dj-sets?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as DjSetsResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface RecentAlbumRow {
    albumId: string;
    artist?: string;
    artistId?: string;
    created?: string;
    duration?: number;
    songCount?: number;
    title: string;
    year?: number | string;
}

export interface RecentResponse {
    albums?: RecentAlbumRow[];
    cached?: boolean;
    error?: string;
    generatedAt?: number;
    tracks?: RecentTrackRow[];
}

export interface RecentTrackRow {
    album?: string;
    albumId?: string;
    artist?: string;
    durationMs?: number;
    owned?: boolean;
    songId?: string;
    title: string;
}

/** GET /recent — newest albums added to the library plus their tracks (collective view). */
export const fetchRecentAdditions = async (
    target: BridgeTarget,
    limit = 12,
    opts?: { signal?: AbortSignal },
): Promise<RecentResponse> => {
    const params = new URLSearchParams({ limit: String(limit) });
    const res = await fetch(`${target.baseUrl}/recent?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as null | RecentResponse;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/** One followed weekly show: latest episode online vs the newest episode you own. */
export interface ShowFollowItem {
    behind?: null | number;
    key: string;
    label: string;
    latest?: null | {
        channel?: string;
        durationSec?: number | string;
        episode?: number;
        id?: string;
        title?: string;
        uploadDate?: string;
        url?: string;
        views?: number | string;
    };
    /** newest upload date across all search results, even when no episode number matched */
    latestDate?: null | string;
    latestTitle?: null | string;
    ownedMax?: null | number;
    query?: string;
    user?: boolean;
}

export interface ShowsResponse {
    cached?: boolean;
    error?: string;
    generatedAt?: number;
    items?: ShowFollowItem[];
    note?: string;
    pending?: boolean;
    refreshing?: boolean;
}

/** GET /shows — weekly shows: latest episode number online + the newest you own (DB ~6 h). */
export const fetchShows = async (
    target: BridgeTarget,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<ShowsResponse> => {
    const params = new URLSearchParams();

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/shows?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as null | ShowsResponse;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/** An artist adjacent to the artists whose DJ sets the library holds. */
export interface AdjacentArtist {
    deezerId?: string;
    /** the owned set artist this suggestion came from */
    from?: string;
    image?: string;
    name: string;
}

export interface AdjacentArtistsResponse {
    cached?: boolean;
    error?: string;
    generatedAt?: number;
    items?: AdjacentArtist[];
    note?: string;
    pending?: boolean;
    refreshing?: boolean;
    seeds?: string[];
}

/** GET /adjacent-artists — artists next to the ones you own DJ sets from (DB ~24 h). */
export const fetchAdjacentArtists = async (
    target: BridgeTarget,
    opts?: { refresh?: boolean; signal?: AbortSignal },
): Promise<AdjacentArtistsResponse> => {
    const params = new URLSearchParams();

    if (opts?.refresh) {
        params.set('refresh', '1');
    }

    const res = await fetch(`${target.baseUrl}/adjacent-artists?${params.toString()}`, {
        headers: authHeaders(target),
        signal: opts?.signal,
    });
    const data = (await res.json().catch(() => null)) as AdjacentArtistsResponse | null;

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

export interface TracklistLine {
    album?: string;
    artist?: string;
    /** Deezer enrichment (1001Tracklists / description lines): cover, preview, id */
    cover?: string;
    deezerId?: string;
    durationMs?: number;
    durationSec?: number;
    label?: string;
    n?: number;
    /** true when the library holds the track (source "library" lines, or a matched line) */
    owned?: boolean;
    preview?: string;
    songId?: string;
    time?: string;
    title?: string;
}

export interface TracklistResponse {
    albumId?: string;
    artist?: string;
    cached?: boolean;
    error?: string;
    lines?: TracklistLine[];
    name?: string;
    note?: string;
    /** "library" (Navidrome tracks) | "1001tracklists" (API) | "youtube" (description) | "none" */
    source?: string;
    /** 1001Tracklists: the matched tracklist's own title */
    title?: string;
    url?: string;
    videoId?: string;
}

/** GET /tracklist?albumId= | ?videoId= — what is actually in the mix (DB 7 d). */
export const fetchTracklist = async (
    target: BridgeTarget,
    opts: {
        albumId?: string;
        /** optional hints: without them the bridge can only read the video description */
        artist?: string;
        durationSec?: number;
        signal?: AbortSignal;
        timeoutMs?: number;
        title?: string;
        videoId?: string;
    },
): Promise<TracklistResponse> => {
    const params = new URLSearchParams();

    if (opts.albumId) {
        params.set('albumId', opts.albumId);
    }

    if (opts.videoId) {
        params.set('videoId', opts.videoId);
    }

    if (opts.title) {
        params.set('title', opts.title);
    }

    if (opts.artist) {
        params.set('artist', opts.artist);
    }

    if (opts.durationSec) {
        params.set('durationSec', String(Math.round(opts.durationSec)));
    }

    // The bridge may have to read a YouTube page for this one (yt-dlp): a timeout turns a hung
    // lookup into a visible "Tracklist lookup failed" instead of a permanent spinner.
    return withBridgeTimeout(
        opts.timeoutMs ?? TRACKLIST_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${target.baseUrl}/tracklist?${params.toString()}`, {
                headers: authHeaders(target),
                signal,
            });
            const data = (await res.json().catch(() => null)) as null | TracklistResponse;

            if (!res.ok) {
                throw new Error(data?.error || `bridge ${res.status}`);
            }

            return data ?? {};
        },
        opts.signal,
    );
};

/* ---------------------------------------------------------------------------------------------
 * Gigs & Festivals — its own service, not the bridge. No token. The base URL comes from the
 * `ndlb` settings record (`gigsApiBase`); when it is empty the Gigs page is hidden.
 * ------------------------------------------------------------------------------------------- */

export interface GigsConfig {
    gigsApiBase?: string;
}

export const loadGigsBase = async (): Promise<string> => {
    let stored: (GigsConfig & NdlbConfig) | null = null;

    try {
        stored = (await window.api.localSettings.get(SETTINGS_KEY)) as
            | (GigsConfig & NdlbConfig)
            | null;
    } catch {
        stored = null;
    }

    if (!stored) {
        try {
            stored = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || 'null') as
                | (GigsConfig & NdlbConfig)
                | null;
        } catch {
            stored = null;
        }
    }

    return (stored?.gigsApiBase || '').replace(/\/+$/, '');
};

export interface GigEvent {
    allDay?: boolean;
    description?: null | string;
    distanceKm?: null | number;
    end?: null | string;
    id: string;
    image?: null | string;
    kind?: string;
    lineup?: GigLineupArtist[];
    lineupCount?: number;
    links?: { event?: null | string; site?: null | string; tickets?: GigTicket[] };
    match?: GigMatch;
    sources?: GigSource[];
    start: string;
    title: string;
    venue?: GigVenue;
}

export interface GigLineupArtist {
    adjacent: boolean;
    artistId?: null | string;
    mbid?: null | string;
    name: string;
    owned: boolean;
}

export interface GigLocation {
    id?: number;
    label: string;
    lat: number;
    lon: number;
}

export interface GigMatch {
    adjacent: string[];
    genres: string[];
    owned: string[];
    score: number;
}

export interface GigSource {
    fetchedAt?: string;
    source: string;
    url?: null | string;
}

export interface GigsQuery {
    country?: string;
    from?: string;
    kind?: string;
    label?: string;
    lat?: number;
    limit?: number;
    loc?: number | string;
    lon?: number;
    match?: boolean;
    offset?: number;
    q?: string;
    radiusKm?: number;
    refresh?: boolean;
    sort?: 'date' | 'distance' | 'match';
    to?: string;
}

/** GET /gigs/locations — saved search locations plus the service's configured home. */
export const fetchGigLocations = async (
    base: string,
    opts?: { signal?: AbortSignal },
): Promise<{ home?: GigLocation; locations: GigLocation[] }> => {
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${base}/gigs/locations`, { signal });
            const data = (await res.json().catch(() => null)) as null | {
                home?: GigLocation;
                locations?: GigLocation[];
            };

            if (!res.ok) {
                throw new Error((data as null | { error?: string })?.error || `gigs ${res.status}`);
            }

            return { home: data?.home, locations: data?.locations ?? [] };
        },
        opts?.signal,
        GIGS_TIMEOUT_LABEL,
    );
};

export interface GigsResponse {
    cached?: boolean;
    count?: number;
    error?: string;
    events?: GigEvent[];
    generatedAt?: number;
    home?: { label?: string; lat: number; lon: number; source?: string };
    pending?: boolean;
    sections?: { festivals?: string[]; soon?: string[] };
    total?: number;
}

export interface GigTicket {
    currency?: string;
    priceMax?: null | number;
    priceMin?: null | number;
    soldOut?: boolean;
    url: string;
    vendor?: string;
}

export interface GigVenue {
    address?: null | string;
    city?: null | string;
    country?: null | string;
    lat?: null | number;
    lon?: null | number;
    name?: null | string;
    slug?: null | string;
}

/** The gigs service answers from its own DB (0.03 s warm); a hung host must not spin forever. */
const GIGS_TIMEOUT_MS = 15000;
export const GIGS_TIMEOUT_LABEL = 'event source timed out';

export const fetchGigs = async (
    base: string,
    query: GigsQuery = {},
    opts?: { signal?: AbortSignal },
): Promise<GigsResponse> => {
    const params = new URLSearchParams();

    Object.entries(query).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '' || value === false) {
            return;
        }

        params.set(key, value === true ? '1' : String(value));
    });

    // Same discipline as every bridge call: own timeout, outer signal forwarded, readable error —
    // a gigs host that accepts the connection and then stalls used to spin the page forever (the
    // probe on 2026-12-20 06:00 sat on the spinner at t+45 s with no answer and no error).
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${base}/gigs/events?${params.toString()}`, { signal });
            const data = (await res.json().catch(() => null)) as GigsResponse | null;

            if (!res.ok) {
                throw new Error(data?.error || `gigs ${res.status}`);
            }

            return data ?? {};
        },
        opts?.signal,
        GIGS_TIMEOUT_LABEL,
    );
};

/** GET /gigs/event?id= — one event with description; null when the id is gone (404). */
export const fetchGigEvent = async (
    base: string,
    id: string,
    opts?: { signal?: AbortSignal },
): Promise<GigEvent | null> => {
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${base}/gigs/event?id=${encodeURIComponent(id)}`, {
                signal,
            });

            if (res.status === 404) {
                return null;
            }

            const data = (await res.json().catch(() => null)) as GigEvent | null;

            if (!res.ok) {
                const err = data as unknown as null | { error?: string };
                throw new Error(err?.error || `gigs ${res.status}`);
            }

            return data;
        },
        opts?.signal,
        GIGS_TIMEOUT_LABEL,
    );
};

export const gigsIcsUrl = (base: string, id: string): string =>
    `${base}/gigs/ics?id=${encodeURIComponent(id)}`;

/** POST /follow — add a weekly show to the bridge's follow list (or remove one with `remove`). */
export const followShow = async (
    target: BridgeTarget,
    body: { label?: string; pattern?: string; query?: string; remove?: string },
    opts?: { timeoutMs?: number },
): Promise<{ ok?: boolean; shows?: Array<{ key: string; label: string; query: string }> }> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), opts?.timeoutMs ?? 15000);
    let res: Response;

    try {
        res = await fetch(`${target.baseUrl}/follow`, {
            body: JSON.stringify(body),
            headers: {
                'Content-Type': 'application/json',
                ...authHeaders(target),
            },
            method: 'POST',
            signal: controller.signal,
        });
    } catch (err) {
        throw new Error(
            err instanceof Error && err.name === 'AbortError'
                ? 'bridge request timed out'
                : 'bridge unreachable',
        );
    } finally {
        window.clearTimeout(timer);
    }

    const data = (await res.json().catch(() => null)) as null | {
        error?: string;
        ok?: boolean;
        shows?: Array<{ key: string; label: string; query: string }>;
    };

    if (!res.ok) {
        throw new Error(data?.error || `bridge ${res.status}`);
    }

    return data ?? {};
};

/** POST /gigs/locations {label,lat,lon} — save a search origin; answers the refreshed list. */
export const addGigLocation = async (
    base: string,
    loc: { label: string; lat: number; lon: number },
    opts?: { signal?: AbortSignal },
): Promise<{ locations?: GigLocation[] }> => {
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${base}/gigs/locations`, {
                body: JSON.stringify(loc),
                headers: { 'Content-Type': 'application/json' },
                method: 'POST',
                signal,
            });
            const data = (await res.json().catch(() => null)) as null | {
                error?: string;
                locations?: GigLocation[];
            };

            if (!res.ok) {
                throw new Error(data?.error || `gigs ${res.status}`);
            }

            return { locations: data?.locations ?? [] };
        },
        opts?.signal,
        GIGS_TIMEOUT_LABEL,
    );
};

/** DELETE /gigs/locations?id= — drop a saved origin. */
export const deleteGigLocation = async (
    base: string,
    id: number,
    opts?: { signal?: AbortSignal },
): Promise<{ locations?: GigLocation[] }> => {
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${base}/gigs/locations?id=${encodeURIComponent(id)}`, {
                method: 'DELETE',
                signal,
            });
            const data = (await res.json().catch(() => null)) as null | {
                error?: string;
                locations?: GigLocation[];
            };

            if (!res.ok) {
                throw new Error(data?.error || `gigs ${res.status}`);
            }

            return { locations: data?.locations ?? [] };
        },
        opts?.signal,
        GIGS_TIMEOUT_LABEL,
    );
};

export interface MixFeed {
    default?: boolean;
    id: string;
    label: string;
    url: string;
}

/** GET /mix-feeds — the podcast engine's feeds (defaults flagged). */
export const fetchMixFeeds = async (
    target: BridgeTarget,
    opts?: { signal?: AbortSignal },
): Promise<{ feeds: MixFeed[] }> => {
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${target.baseUrl}/mix-feeds`, {
                headers: authHeaders(target),
                signal,
            });
            const data = (await res.json().catch(() => null)) as null | {
                error?: string;
                feeds?: MixFeed[];
            };

            if (!res.ok) {
                throw new Error(data?.error || `bridge ${res.status}`);
            }

            return { feeds: data?.feeds ?? [] };
        },
        opts?.signal,
        'mix feeds timed out',
    );
};

/** POST /mix-feeds {add:{label,url}} | {remove:"<id or url>"} */
export const updateMixFeeds = async (
    target: BridgeTarget,
    body: { add?: { label?: string; url: string }; remove?: string },
    opts?: { signal?: AbortSignal },
): Promise<{ feeds?: MixFeed[] }> => {
    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${target.baseUrl}/mix-feeds`, {
                body: JSON.stringify(body),
                headers: {
                    'Content-Type': 'application/json',
                    ...authHeaders(target),
                },
                method: 'POST',
                signal,
            });
            const data = (await res.json().catch(() => null)) as null | {
                error?: string;
                feeds?: MixFeed[];
            };

            if (!res.ok) {
                throw new Error(data?.error || `bridge ${res.status}`);
            }

            return { feeds: data?.feeds };
        },
        opts?.signal,
        'mix feeds update timed out',
    );
};

export interface FestivalLookupMatch {
    city?: string;
    country?: string;
    start: string;
    title?: string;
    url?: string;
    venue?: string;
}

/** GET /gigs/festival-lookup?names=a,b,c — dates for named festivals (gofestivals index, TM). */
export const fetchFestivalLookup = async (
    base: string,
    names: string[],
    opts?: { signal?: AbortSignal },
): Promise<{ matches?: Record<string, FestivalLookupMatch>; missing?: string[] }> => {
    // '|' so a festival label may itself contain a comma (the server accepts both '|' and ',')
    const params = new URLSearchParams({ names: names.join('|') });

    return withBridgeTimeout(
        GIGS_TIMEOUT_MS,
        async (signal) => {
            const res = await fetch(`${base}/gigs/festival-lookup?${params.toString()}`, {
                signal,
            });
            const data = (await res.json().catch(() => null)) as null | {
                error?: string;
                matches?: Record<string, FestivalLookupMatch>;
                missing?: string[];
            };

            if (!res.ok) {
                throw new Error(data?.error || `gigs ${res.status}`);
            }

            return data ?? {};
        },
        opts?.signal,
        GIGS_TIMEOUT_LABEL,
    );
};
