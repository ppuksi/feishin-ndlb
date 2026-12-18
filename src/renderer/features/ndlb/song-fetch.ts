/**
 * Shared single-lane fetch flow for Discover pages (top songs, album tracklists).
 *
 * requestTrack (bridge POST /track -> tracklane) then poll fetchTrackJob every 2 s until a
 * terminal state (done/failed/not_found/lane_unhealthy/interrupted or already). The caller passes
 * an `alive` predicate (a per-row generation counter) so a stale poll can never write state after
 * a newer click, an unmount or a route change.
 */
import { type BridgeTarget, fetchTrackJob, requestTrack } from './bridge';

export interface FetchProgress {
    label: string;
    state: 'error' | 'pending' | 'success';
}

export const TRACK_POLL_MS = 2000;
export const TRACK_POLL_LIMIT_MS = 11 * 60 * 1000;
export const TRACK_POLL_MAX_FAILURES = 5;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export const fetchSingleTrack = async (
    target: BridgeTarget,
    artist: string,
    title: string,
    onProgress: (next: FetchProgress) => void,
    alive: () => boolean,
): Promise<void> => {
    type Job = { already?: boolean; error?: null | string; id?: string; status?: string };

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
    try {
        const first = await requestTrack(target, artist, title);
        if (!alive()) {
            return;
        }
        let done = terminal(first);
        if (done) {
            onProgress(done);
            return;
        }
        if (!first.id) {
            onProgress({ label: first.error || 'No job started', state: 'error' });
            return;
        }
        const started = Date.now();
        let failures = 0;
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
                    onProgress(done);
                    return;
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
