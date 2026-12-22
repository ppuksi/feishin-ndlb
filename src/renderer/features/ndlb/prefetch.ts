/**
 * +5 s "track settled" warm-up (port of tempus ndlb.68/.69 `NdlbPrefetch`), only for the CHEAP
 * per-artist pieces: the Similar songs rail (bottom of the Discover landing), the remixes of the
 * playing track and the playing artist's page. The heavy Discover seed stays LATCHED (v22 rule), so
 * nothing here ever re-seeds the landing page: these warm-ups only fill query-cache keys the pages
 * already use.
 *
 * Invariants (the two the Android audit cared about):
 *   - the 5 s timer re-arms ONLY for a DIFFERENT track key, and is ignored when the same track is
 *     observed again: the player re-emits metadata on play/pause, which would otherwise push the
 *     timer forward forever. The same-track guard EXPIREs after the landing TTL, so a track that
 *     plays for an hour re-warms once instead of never;
 *   - a newer track supersedes an older run between steps (`token`), so skipping through a queue
 *     costs at most one aborted request.
 */
import {
    fetchArtistById,
    fetchMissing,
    fetchRemixes,
    fetchSimilarSongs,
    fetchTopSongs,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { LANDING_TTL_MS } from '/@/renderer/features/ndlb/landing-cache';
import { queryClient } from '/@/renderer/lib/react-query';
import { useAuthStore, usePlayerStoreBase } from '/@/renderer/store';

/** how long a track must have been playing before its warm-up starts */
const SETTLE_MS = 5000;
const TOP_SONGS_LIMIT = 20;

interface NowPlaying {
    artistId: string;
    artistName: string;
    key: string;
    title: string;
}

let watching = false;
let timer: null | number = null;
let lastKey = '';
let lastWarmAt = 0;
let token = 0;

const nowPlayingOf = (song?: {
    albumArtists?: { id?: string; name?: string }[];
    artistName?: string;
    artists?: { id?: string; name?: string }[];
    name?: string;
}): NowPlaying => {
    const artist = song?.albumArtists?.[0] || song?.artists?.[0];
    const artistId = artist?.id || '';
    const artistName = song?.artistName || artist?.name || '';
    const title = song?.name || '';

    return { artistId, artistName, key: `${artistId}|${title}|${artistName}`, title };
};

/** Warm every cheap answer for one playing track, in order, one request at a time. */
const warm = async (myToken: number, song: NowPlaying) => {
    const serverUrl = useAuthStore.getState().currentServer?.url;
    const target = await loadBridgeTarget(serverUrl);

    if (!target || myToken !== token) {
        return;
    }

    const base = target.baseUrl;

    // 1. the Similar songs rail on the Discover landing
    if (song.artistId) {
        try {
            const res = await fetchSimilarSongs(target, song.artistId, 20);

            if (myToken !== token) {
                return;
            }
            if (!res.pending && !res.error) {
                queryClient.setQueryData(['ndlb', 'similar-songs', base, song.artistId], res);
            }
        } catch {
            /* a warm-up failure is never a user-visible error */
        }
    }
    if (myToken !== token) {
        return;
    }

    // 2. the remix answers of the playing track (the same query key RemixWindow uses)
    if (song.title && song.artistName) {
        try {
            const res = await fetchRemixes(target, song.title, song.artistName, 20);

            if (myToken !== token) {
                return;
            }
            if (!res.pending && !res.error) {
                queryClient.setQueryData(
                    ['ndlb', 'remixes', base, song.title, song.artistName],
                    res,
                );
            }
        } catch {
            /* ignore */
        }
    }
    if (myToken !== token) {
        return;
    }

    // 3. the playing artist's page: detail, top songs and the missing-albums list
    if (song.artistId) {
        try {
            const res = (await fetchArtistById(target, song.artistId)) as {
                artist?: { mbid?: string; name?: string };
                pending?: boolean;
            };

            if (myToken !== token) {
                return;
            }
            if (!res.pending) {
                queryClient.setQueryData(['ndlb', 'artist', base, `nd:${song.artistId}`, 0], res);
                const name = res.artist?.name || song.artistName;
                const mbid = res.artist?.mbid || '';

                if (name) {
                    try {
                        const songs = await fetchTopSongs(target, mbid, name, TOP_SONGS_LIMIT);

                        if (myToken !== token) {
                            return;
                        }
                        if (!songs.pending && !songs.error) {
                            queryClient.setQueryData(
                                ['ndlb', 'top-songs', base, mbid || name, name],
                                songs,
                            );
                        }
                    } catch {
                        /* ignore */
                    }
                }
            }
        } catch {
            /* ignore */
        }

        if (myToken !== token) {
            return;
        }
        // the missing-albums list: cheap, and only meaningful with a real artist id (an empty id
        // would ask the bridge GET /missing?id= and write a junk cache row)
        try {
            await fetchMissing(target, song.artistId);
        } catch {
            /* ignore */
        }
    }
};

const onTrack = (song?: Parameters<typeof nowPlayingOf>[0]) => {
    const next = nowPlayingOf(song);

    if (!next.title) {
        return;
    }

    const now = Date.now();

    // the same track observed again (the player re-emits metadata on play/pause) must not push
    // the timer: neither while this track's own 5 s timer is armed (`timer !== null`, the warm has
    // not stamped `lastWarmAt` yet) nor inside the TTL after a warm. A track that keeps playing
    // for an hour re-warms once the TTL has passed.
    if (next.key === lastKey && (timer !== null || now - lastWarmAt < LANDING_TTL_MS)) {
        return;
    }

    lastKey = next.key;
    if (timer !== null) {
        window.clearTimeout(timer);
    }
    const myToken = ++token;
    timer = window.setTimeout(() => {
        timer = null;
        lastWarmAt = Date.now();
        void warm(myToken, next);
    }, SETTLE_MS);
};

/** Start watching the player once for the whole app (called from the player bar). */
export const startNdlbPrefetch = () => {
    if (watching) {
        return;
    }

    watching = true;
    usePlayerStoreBase.subscribe(
        (state) => state.getCurrentSong(),
        (song) => onTrack(song),
    );
};
