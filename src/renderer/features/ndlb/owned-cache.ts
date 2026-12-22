/**
 * Songs the single-song lane just fetched, remembered per client.
 *
 * The bridge's owned flags come from a per-artist map cached for 10 minutes and the artist
 * page / top-songs payloads are cached in the renderer, so a freshly fetched track came back
 * as "not owned" after leaving the page: the row showed the download button again and only a
 * second click (tracklane answering `already`) flipped it to the golden play. This map is
 * written the moment a fetch lands with a Navidrome song id and read by TrackRow, so the row
 * shows the real state at once and still shows it when the page is opened again.
 */
const STORE_KEY = 'ndlb:owned-songs';
const CAP = 300;

interface OwnedEntry {
    artist: string;
    at: number;
    songId: string;
}

type OwnedMap = Record<string, OwnedEntry>;

const norm = (value: string) =>
    (value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();

/**
 * A remembered song belongs to ONE bridge: a song id from an old bridge base URL is meaningless
 * on a new one (same class of bug the fetch registry's base-URL key prevents), so the base URL is
 * part of the key. A row that has not resolved its target yet (empty base URL) finds nothing,
 * which is the safe answer.
 */
const entryKey = (baseUrl: string, title: string) => `${norm(baseUrl)}|${norm(title)}`;

let rawSnapshot: null | string = null;
let snapshot: OwnedMap = {};

const readMap = (): OwnedMap => {
    try {
        const raw = window.localStorage.getItem(STORE_KEY) || '{}';

        if (raw !== rawSnapshot) {
            const parsed = JSON.parse(raw);

            snapshot = parsed && typeof parsed === 'object' ? (parsed as OwnedMap) : {};
            rawSnapshot = raw;
        }
    } catch {
        /* localStorage unreadable: keep whatever this session already has in memory */
    }

    return snapshot;
};

const writeMap = (map: OwnedMap) => {
    snapshot = map;

    try {
        rawSnapshot = JSON.stringify(map);
        window.localStorage.setItem(STORE_KEY, rawSnapshot);
    } catch {
        /* localStorage unavailable: the in-memory snapshot still serves this session */
    }
};

export function rememberOwnedSong(
    baseUrl: string,
    artist: string,
    title: string,
    songId: string,
): void {
    if (!songId || !title) {
        return;
    }

    const map = { ...readMap() };
    map[entryKey(baseUrl, title)] = { artist: artist || '', at: Date.now(), songId };

    const keys = Object.keys(map);

    if (keys.length > CAP) {
        keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0))
            .slice(0, keys.length - CAP)
            .forEach((key) => delete map[key]);
    }

    writeMap(map);
}

/** Same artist, allowing one name to contain the other ("Tiësto" vs "Tiësto & KSHMR"). */
const sameArtist = (a: string, b: string) => {
    const left = norm(a);
    const right = norm(b);

    if (!left || !right) {
        return false;
    }

    return left === right || left.includes(right) || right.includes(left);
};

export function lookupOwnedSong(baseUrl: string, artist: string, title: string): string {
    if (!title) {
        return '';
    }

    const entry = readMap()[entryKey(baseUrl, title)];

    if (!entry?.songId) {
        return '';
    }

    if (!artist) {
        return '';
    }

    return sameArtist(artist, entry.artist) ? entry.songId : '';
}
