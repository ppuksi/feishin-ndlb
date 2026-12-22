/**
 * "Clear local markers" — the way out when the library changed behind the app (port of tempus
 * Settings -> Clear fetched markers).
 *
 * Feishin remembers things on this client only: the fetched songs (`ndlb:owned-songs`, so a row
 * stays golden after a page change), the cached missing-album lists (`ndlb:missing:<bridge>|
 * <artistId>`, in the localStorage rows AND in bridge.ts's in-memory map) and the Discover landing
 * snapshot (`ndlb:landing`). They are all hints about the library, so when an album is deleted or
 * re-indexed they can be wrong and nothing in the UI offers to drop them. This clears those three
 * stores and NOTHING else: the bridge config (`ndlb`), the discover tags, the mixed bag and the
 * gigs view are user settings and stay.
 *
 * The in-memory copies matter: `clearMissingCache()` drops the /missing map too (fetchMissing
 * short-circuits on it, so removing only the localStorage rows would keep serving the old list for
 * up to its 5 min TTL). The settings handler additionally invalidates the `['ndlb']` react-query
 * entries so a cached landing answer cannot survive either.
 */
import { clearMissingCache } from '/@/renderer/features/ndlb/bridge';

const MARKER_PREFIXES = ['ndlb:landing', 'ndlb:owned-songs'];

export const clearLocalMarkers = (): number => {
    let removed = 0;

    try {
        const keys: string[] = [];

        for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);

            if (key && MARKER_PREFIXES.some((prefix) => key.startsWith(prefix))) {
                keys.push(key);
            }
        }

        keys.forEach((key) => {
            window.localStorage.removeItem(key);
            removed += 1;
        });
    } catch {
        /* localStorage unavailable: nothing was stored, nothing to clear */
    }

    removed += clearMissingCache();

    return removed;
};
