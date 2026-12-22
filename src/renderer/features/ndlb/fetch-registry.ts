/**
 * ONE in-flight fetch state per track, for the whole renderer process (port of tempus ndlb.60
 * `NdlbFetches`).
 *
 * The fetch state used to live in each caller: component state + a generation ref + an `alive`
 * predicate (the old `song-fetch.ts`). A fetch started in the Charts page was invisible on the
 * Discover artist page, in a tracklist panel and in the Remix window, and navigating away turned
 * a busy row back into a download icon while the lane was still working — "three labels, two
 * behaviours". Now one module-level map keyed by `norm artist|norm title` owns the job:
 *
 *   - one POST per key: a second tap joins the running job (tracklane dedupes an active job too);
 *   - one poll loop per key, owned by the REGISTRY: unmounting a row must not stop the job, so
 *     there is no `alive` predicate any more;
 *   - one status word everywhere — the lane's own (Queued… / Downloading… / Downloaded / the
 *     lane's error), never a label a component invented, so two screens cannot disagree;
 *   - the entry carries the Navidrome song id (`songId`) once the index catches up, so every row
 *     for that track flips to the golden play button at the same moment.
 */
import { useSyncExternalStore } from 'react';

import { type BridgeTarget, fetchTrackJob, requestTrack } from '/@/renderer/features/ndlb/bridge';
import { rememberOwnedSong } from '/@/renderer/features/ndlb/owned-cache';
import { queryClient } from '/@/renderer/lib/react-query';

export interface FetchProgress {
    label: string;
    /** Navidrome song id of the landed track (success): what the golden play button needs */
    songId?: string;
    state: 'error' | 'pending' | 'success';
}

const TRACK_POLL_MS = 2000;
const TRACK_POLL_LIMIT_MS = 11 * 60 * 1000;
const TRACK_POLL_MAX_FAILURES = 5;
/** how long to wait for Navidrome to index a landed file (songId) after the job said done */
const LANDED_SONG_WAIT_MS = 90 * 1000;

/** finished entries kept for the session (a past success still paints the golden play) */
const MAX_ENTRIES = 400;

const normKey = (value: string) =>
    (value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();

/**
 * Registry key for one track on ONE bridge: base URL + folded artist + folded title. The base URL
 * is part of the key on purpose: a bridge change (Settings -> ndlb baseUrl) must not let an entry
 * from the old bridge answer for the new one (a stale success would block the new lane job and
 * paint a play button for a song id the new server never had).
 */
const fetchKey = (baseUrl: string, artist: string, title: string) =>
    `${normKey(baseUrl)}|${normKey(artist)}|${normKey(title)}`;

interface Entry {
    artist: string;
    key: string;
    progress: FetchProgress;
    startedAt: number;
    title: string;
}

type Job = {
    already?: boolean;
    error?: null | string;
    id?: string;
    songId?: string;
    status?: string;
};

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();

const emit = () => {
    listeners.forEach((listener) => listener());
};

const put = (entry: Entry, next: FetchProgress) => {
    entry.progress = next;
    emit();
};

const trim = () => {
    if (entries.size <= MAX_ENTRIES) {
        return;
    }

    const finished = [...entries.values()]
        .filter((entry) => entry.progress.state !== 'pending')
        .sort((a, b) => a.startedAt - b.startedAt);

    while (entries.size > MAX_ENTRIES && finished.length > 0) {
        const oldest = finished.shift();

        if (oldest && entries.get(oldest.key) === oldest) {
            entries.delete(oldest.key);
        }
    }
};

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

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

/** A landed fetch: remember the id on this client and refresh the cached ndlb payloads so the
 * row (and the next visit of the page) reports the song as owned. */
const landed = (
    baseUrl: string,
    artist: string,
    title: string,
    progress: FetchProgress,
): FetchProgress => {
    if (progress.state === 'success' && progress.songId) {
        rememberOwnedSong(baseUrl, artist, title, progress.songId);
        void queryClient.invalidateQueries({ queryKey: ['ndlb', 'artist'] });
        void queryClient.invalidateQueries({ queryKey: ['ndlb', 'top-songs'] });
        void queryClient.invalidateQueries({ queryKey: ['ndlb', 'album'] });
    }

    return progress;
};

/**
 * One job: POST /track -> tracklane, then poll GET /track/<id> every 2 s until a terminal state.
 * A finished job is not the end of the flow: tracklane answers `done` with the file path only,
 * and the bridge stamps `songId` once Navidrome's scan can see the new file (its index lags up
 * to a minute), so the poll keeps going for a bounded while after `done` and reports the id.
 */
const runJob = async (target: BridgeTarget, entry: Entry): Promise<void> => {
    const { artist, title } = entry;
    const report = (next: FetchProgress) => put(entry, landed(target.baseUrl, artist, title, next));

    try {
        const first = await requestTrack(target, artist, title);
        const started = Date.now();
        let doneSince = 0;
        let failures = 0;
        let done = terminal(first);

        if (done) {
            if (first.songId) {
                report({ ...done, songId: first.songId });
                return;
            }
            if (!first.id) {
                report(done);
                return;
            }
            // done, but the library index has not caught up: poll the same job for the songId
            doneSince = Date.now();
        }
        if (!first.id) {
            report({ label: first.error || 'No job started', state: 'error' });
            return;
        }
        while (Date.now() - started < TRACK_POLL_LIMIT_MS) {
            await sleep(TRACK_POLL_MS);
            try {
                const job = await fetchTrackJob(target, first.id);
                failures = 0;
                done = terminal(job);
                if (done) {
                    if (job.songId) {
                        report({ ...done, songId: job.songId });
                        return;
                    }
                    if (!doneSince) {
                        doneSince = Date.now();
                    }
                    if (Date.now() - doneSince > LANDED_SONG_WAIT_MS) {
                        report(done);
                        return;
                    }
                    report({ label: 'Added, waiting for the library…', state: 'pending' });
                    continue;
                }
                const label =
                    job.status === 'downloading'
                        ? 'Downloading…'
                        : job.status === 'queued'
                          ? 'Queued…'
                          : 'Searching…';
                report({ label, state: 'pending' });
            } catch (err) {
                failures += 1;
                if (failures >= TRACK_POLL_MAX_FAILURES) {
                    put(entry, {
                        label: err instanceof Error ? err.message : 'Poll failed',
                        state: 'error',
                    });
                    return;
                }
            }
        }
        put(entry, { label: 'Timed out', state: 'error' });
    } catch (err) {
        put(entry, {
            label: err instanceof Error ? err.message : 'Fetch failed',
            state: 'error',
        });
    }
};

/**
 * Start (or join) the fetch for one track. Returns when the job reaches a terminal state; a
 * second call for a track that is already running or already landed is a no-op — never a
 * second POST.
 */
export const startFetch = (target: BridgeTarget, artist: string, title: string): Promise<void> => {
    const key = fetchKey(target.baseUrl, artist, title);
    const existing = entries.get(key);

    if (existing && existing.progress.state !== 'error') {
        return Promise.resolve();
    }

    const entry: Entry = {
        artist,
        key,
        progress: { label: 'Searching…', state: 'pending' },
        startedAt: Date.now(),
        title,
    };

    entries.set(key, entry);
    trim();
    emit();

    return runJob(target, entry);
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);

    return () => {
        listeners.delete(listener);
    };
};

/** Subscribe a row to the registry entry for one track: the same answer on every screen. */
export const useFetchState = (
    baseUrl: string,
    artist: string,
    title: string,
): FetchProgress | undefined => {
    const key = fetchKey(baseUrl || '', artist, title);

    return useSyncExternalStore(
        subscribe,
        () => entries.get(key)?.progress,
        () => undefined,
    );
};
