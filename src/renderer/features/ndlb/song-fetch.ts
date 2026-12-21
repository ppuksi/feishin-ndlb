import { type BridgeTarget, fetchTrackJob, requestTrack } from './bridge';
import { rememberOwnedSong } from './owned-cache';

/**
 * Shared single-lane fetch flow for Discover pages (top songs, album tracklists).
 *
 * requestTrack (bridge POST /track -> tracklane) then poll fetchTrackJob every 2 s until a
 * terminal state (done/failed/not_found/lane_unhealthy/interrupted or already). The caller passes
 * an `alive` predicate (a per-row generation counter) so a stale poll can never write state after
 * a newer click, an unmount or a route change.
 *
 * A finished job is not the end of the flow: tracklane answers `done` with the file path only,
 * and the bridge stamps `songId` once Navidrome's scan can see the new file (its index lags up to
 * a minute). Without that id a row can only print the useless "In library" badge, so the poll
 * keeps going for a bounded while after `done` and reports the id in `FetchProgress.songId` -
 * TrackRow and the remix window then switch the row to the golden play button.
 */
import { queryClient } from '/@/renderer/lib/react-query';

export interface FetchProgress {
    label: string;
    /** Navidrome song id of the landed track (success): what the golden play button needs */
    songId?: string;
    state: 'error' | 'pending' | 'success';
}

export const TRACK_POLL_MS = 2000;
export const TRACK_POLL_LIMIT_MS = 11 * 60 * 1000;
export const TRACK_POLL_MAX_FAILURES = 5;
/** how long to wait for Navidrome to index a landed file (songId) after the job said done */
export const LANDED_SONG_WAIT_MS = 90 * 1000;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export const fetchSingleTrack = async (
    target: BridgeTarget,
    artist: string,
    title: string,
    onProgress: (next: FetchProgress) => void,
    alive: () => boolean,
): Promise<void> => {
    type Job = {
        already?: boolean;
        error?: null | string;
        id?: string;
        songId?: string;
        status?: string;
    };

    const terminal = (res: Job): FetchProgress | null => {
        if (res.already || res.status === 'done') {
            return {
                label: res.already ? 'Already in library' : 'Downloaded',
                state: 'success',
            };
        }
        if (res.status === 'not_found') {
            // a zero-response search can mean the lane's Soulseek connection flapped
            return { label: 'No results, try again', state: 'error' };
        }
        if (res.status === 'lane_unhealthy') {
            return { label: 'Single lane is down', state: 'error' };
        }
        if (res.status === 'failed' || res.status === 'interrupted') {
            return { label: 'Fetch failed', state: 'error' };
        }
        return null;
    };

    onProgress({ label: 'Searching…', state: 'pending' });
    // a landed fetch: remember the id on this client and refresh the cached ndlb payloads so
    // the row (and the next visit of the page) reports the song as owned
    const landed = (progress: FetchProgress): FetchProgress => {
        if (progress.state === 'success' && progress.songId) {
            rememberOwnedSong(artist, title, progress.songId);
            void queryClient.invalidateQueries({ queryKey: ['ndlb', 'artist'] });
            void queryClient.invalidateQueries({ queryKey: ['ndlb', 'top-songs'] });
            void queryClient.invalidateQueries({ queryKey: ['ndlb', 'album'] });
        }

        return progress;
    };
    try {
        const first = await requestTrack(target, artist, title);
        if (!alive()) {
            return;
        }
        const started = Date.now();
        let doneSince = 0;
        let failures = 0;
        let done = terminal(first);
        if (done) {
            onProgress(first.songId ? landed({ ...done, songId: first.songId }) : done);
            if (first.songId || !first.id) {
                return;
            }
            // done, but the library index has not caught up: poll the same job for the songId
            doneSince = Date.now();
        }
        if (!first.id) {
            onProgress({ label: first.error || 'No job started', state: 'error' });
            return;
        }
        while (Date.now() - started < TRACK_POLL_LIMIT_MS) {
            await sleep(TRACK_POLL_MS);
            if (!alive()) {
                return;
            }
            try {
                const job = await fetchTrackJob(target, first.id);
                failures = 0;
                if (!alive()) {
                    return;
                }
                done = terminal(job);
                if (done) {
                    if (job.songId) {
                        onProgress(landed({ ...done, songId: job.songId }));
                        return;
                    }
                    if (!doneSince) {
                        doneSince = Date.now();
                    }
                    if (Date.now() - doneSince > LANDED_SONG_WAIT_MS) {
                        onProgress(done);
                        return;
                    }
                    onProgress({ label: 'Added, waiting for the library…', state: 'pending' });
                    continue;
                }
                const label =
                    job.status === 'downloading'
                        ? 'Downloading…'
                        : job.status === 'queued'
                          ? 'Queued…'
                          : 'Searching…';
                onProgress({ label, state: 'pending' });
            } catch (err) {
                failures += 1;
                if (failures >= TRACK_POLL_MAX_FAILURES) {
                    onProgress({
                        label: err instanceof Error ? err.message : 'Poll failed',
                        state: 'error',
                    });
                    return;
                }
            }
        }
        if (alive()) {
            onProgress({ label: 'Timed out', state: 'error' });
        }
    } catch (err) {
        if (alive()) {
            onProgress({
                label: err instanceof Error ? err.message : 'Fetch failed',
                state: 'error',
            });
        }
    }
};
