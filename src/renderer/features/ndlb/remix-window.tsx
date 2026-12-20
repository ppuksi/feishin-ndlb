/**
 * Remix window — the desktop counterpart of Tempus' NdlbRemixDialog (the owner's "Remix window"
 * that pops over the page and lists the remix variants of one track).
 *
 * Data: bridge `GET /remixes?title=&artist=` (merged MusicBrainz / iTunes / Deezer / mixlane
 * rows, musicdb-first). That search is textual, so rows are filtered on the BASE title
 * (brackets dropped, lowercased): a variant with the same base title survives, a different song
 * does not. Each row has a 30 s preview, a golden R (fetch the variant into the library through
 * the single-song lane) or an "In library" badge.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchFreshPreview,
    fetchLibPreview,
    fetchRemixes,
    loadBridgeTarget,
    type RemixItem,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Spinner } from '/@/shared/components/spinner/spinner';

export interface RemixTarget {
    artist: string;
    title: string;
}

/** A long track is a DJ set / continuous mix, not a song with remixes: no golden R for it. */
export const REMIX_MAX_TRACK_MS = 15 * 60 * 1000;

/** True when a track is short enough to be worth a remix lookup (unknown length counts as yes). */
export const remixEligible = (durationMs?: null | number): boolean =>
    !durationMs || durationMs < REMIX_MAX_TRACK_MS;

type RemixSort = 'az' | 'library' | 'newest' | 'short';

const REMIX_SORTS: [RemixSort, string, string][] = [
    ['library', 'Library first', 'Owned variants first, then by source'],
    ['newest', 'Newest', 'Newest release year first (rows without a year sink)'],
    ['az', 'A–Z', 'Title, alphabetical'],
    ['short', 'Shortest', 'Shortest variant first'],
];

const sortRemixes = (rows: RemixItem[], sort: RemixSort): RemixItem[] => {
    const rank = (r: RemixItem): number => (r.owned ? 0 : r.preview ? 1 : 2);
    const list = [...rows];

    if (sort === 'az') {
        return list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    }
    if (sort === 'short') {
        return list.sort(
            (a, b) =>
                rank(a) - rank(b) ||
                (a.durationMs || 0) - (b.durationMs || 0) ||
                (a.title || '').localeCompare(b.title || ''),
        );
    }
    if (sort === 'newest') {
        return list.sort(
            (a, b) =>
                rank(a) - rank(b) ||
                (b.year || '').localeCompare(a.year || '') ||
                (a.title || '').localeCompare(b.title || ''),
        );
    }

    return list.sort((a, b) => rank(a) - rank(b) || (a.title || '').localeCompare(b.title || ''));
};

/** Lowercase, accent-folded, punctuation-free key. */
const normKey = (value: string): string =>
    (value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

/** Base title: the part before a bracketed note ("Song (Club Mix)" -> "song"). */
const baseTitle = (title: string): string =>
    normKey((title || '').replace(/[([].[^)\]]*[)\]]/g, ' '));

/** Golden R button: opens the Remix window, or fetches one variant into the library. */
export const RemixRButton = ({
    label,
    onOpen,
    title,
}: {
    label?: string;
    onOpen: () => void;
    title?: string;
}) => (
    <button
        aria-label={label || `Remixes of ${title || 'this track'}`}
        className={styles.rButton}
        onClick={onOpen}
        title={label || `Remixes of ${title || 'this track'}`}
        type="button"
    >
        R
    </button>
);

/** Keep only real variants of THIS track (mirrors the Android dialog's filter). */
const keepVariant = (item: RemixItem, artist: string, title: string): boolean => {
    const wanted = baseTitle(title);
    const found = baseTitle(item.title || '');
    if (!wanted || !found) {
        return false;
    }
    if (found === wanted) {
        return true;
    }
    const src = normKey(artist);
    const rowArtist = normKey(item.artist || '');

    return (
        found.startsWith(wanted) &&
        Boolean(src) &&
        rowArtist.includes(src.split(' ')[0] || '\u0000')
    );
};

export const RemixWindow = ({ artist, onClose, title }: RemixTarget & { onClose: () => void }) => {
    const server = useCurrentServer();
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [jobs, setJobs] = useState<Record<string, FetchProgress>>({});
    const [sort, setSort] = useState<RemixSort>('library');
    const busy = useRef<Record<string, boolean>>({});
    const alive = useRef(true);

    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    useEffect(() => {
        let cancelled = false;

        loadBridgeTarget(server?.url).then((resolved) => {
            if (!cancelled) {
                setTarget(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [server?.url]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);

        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const remixQuery = useQuery({
        enabled: !!target && !!title,
        queryFn: ({ signal }) =>
            fetchRemixes(target as BridgeTarget, title, artist, 20, { signal }),
        queryKey: ['ndlb', 'remixes', target?.baseUrl, title, artist],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const fetchRemix = useCallback(
        async (item: RemixItem) => {
            if (!target) {
                return;
            }
            const key = `${item.title}|${item.artist}`;
            if (busy.current[key]) {
                return;
            }
            busy.current[key] = true;
            setJobs((prev) => ({ ...prev, [key]: { label: 'Starting…', state: 'pending' } }));
            try {
                await fetchSingleTrack(
                    target,
                    artist,
                    item.title,
                    (next) => {
                        if (alive.current) {
                            setJobs((prev) => ({ ...prev, [key]: next }));
                        }
                    },
                    () => alive.current,
                );
            } catch (err) {
                if (alive.current) {
                    setJobs((prev) => ({
                        ...prev,
                        [key]: {
                            label: err instanceof Error ? err.message : 'fetch failed',
                            state: 'error',
                        },
                    }));
                }
            } finally {
                busy.current[key] = false;
            }
        },
        [artist, target],
    );

    const items = sortRemixes(
        (remixQuery.data?.items ?? [])
            .filter((it) => keepVariant(it, artist, title))
            .map((it) => {
                // a variant fetched in this window is owned even though the cached query is older
                const job = jobs[`${it.title}|${it.artist}`];

                return job?.state === 'success' && job.songId
                    ? { ...it, owned: true, songId: it.songId || job.songId }
                    : it;
            }),
        sort,
    );

    return (
        <div
            aria-label={`Remixes of ${title}`}
            aria-modal="true"
            className={styles.remixOverlay}
            onClick={onClose}
            role="dialog"
        >
            <div className={styles.remixWindow} onClick={(e) => e.stopPropagation()}>
                <div className={styles.remixHeader}>
                    <div className={styles.remixHeaderText}>
                        <span className={styles.remixHeaderTitle}>Remixes</span>
                        <span className={styles.remixHeaderSub}>
                            {title}
                            {artist ? ` · ${artist}` : ''}
                        </span>
                    </div>
                    <button
                        aria-label="Close remixes"
                        className={styles.remixClose}
                        onClick={onClose}
                        type="button"
                    >
                        ✕
                    </button>
                </div>
                <div className={styles.remixBody}>
                    {target === undefined || remixQuery.isLoading ? (
                        <Spinner container size={20} />
                    ) : target === null ? (
                        <span className={styles.empty}>No bridge configured.</span>
                    ) : remixQuery.error || remixQuery.data?.error ? (
                        <span className={styles.requestError}>
                            Remixes lookup failed:{' '}
                            {remixQuery.error instanceof Error
                                ? remixQuery.error.message
                                : remixQuery.data?.error}
                        </span>
                    ) : items.length === 0 ? (
                        <span className={styles.empty}>No remixes found for this track.</span>
                    ) : (
                        <>
                            <div className={styles.chipRow}>
                                {REMIX_SORTS.map(([key, label, hint]) => (
                                    <button
                                        className={`${styles.chip} ${
                                            sort === key ? styles.chipActive : ''
                                        }`}
                                        key={key}
                                        onClick={() => setSort(key)}
                                        title={hint}
                                        type="button"
                                    >
                                        {label}
                                    </button>
                                ))}
                                <span className={styles.source}>
                                    {items.length} variant{items.length === 1 ? '' : 's'}
                                </span>
                            </div>
                            <div className={styles.remixRows}>
                                {items.map((rx) => {
                                    const key = `${rx.title}|${rx.artist}`;
                                    const job = jobs[key];
                                    const pending = job?.state === 'pending';
                                    const done = job?.state === 'success';
                                    // an owned variant carries its songId (bridge, live): golden
                                    // play. Just fetched: the job's songId. The badge is only for
                                    // an owned row with no id at all.
                                    const songId = rx.songId || (done ? job?.songId : '') || '';
                                    const ownedNow = Boolean(rx.owned || done);

                                    return (
                                        <div className={styles.remixDialogRow} key={key}>
                                            <div className={styles.songCols}>
                                                <span className={styles.songName} title={rx.title}>
                                                    {rx.title}
                                                </span>
                                                <span className={styles.songMeta}>
                                                    {[
                                                        rx.artist || artist,
                                                        rx.album,
                                                        rx.durationMs
                                                            ? `${Math.floor(rx.durationMs / 60000)}:${String(
                                                                  Math.floor(
                                                                      (rx.durationMs % 60000) /
                                                                          1000,
                                                                  ),
                                                              ).padStart(2, '0')}`
                                                            : '',
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </span>
                                            </div>
                                            <PreviewButton
                                                lazy={
                                                    target
                                                        ? songId
                                                            ? () => fetchLibPreview(target, songId)
                                                            : rx.deezerId
                                                              ? () =>
                                                                    fetchFreshPreview(
                                                                        target,
                                                                        rx.deezerId as string,
                                                                    )
                                                              : undefined
                                                        : undefined
                                                }
                                                title={rx.title}
                                                url={rx.preview}
                                            />
                                            {ownedNow ? (
                                                songId && server?.id ? (
                                                    <LibraryPlayButton
                                                        serverId={server.id}
                                                        songId={songId}
                                                        title={rx.title}
                                                    />
                                                ) : (
                                                    <Badge variant="default">In library</Badge>
                                                )
                                            ) : (
                                                <RemixRButton
                                                    label={`Fetch ${rx.title} into the library`}
                                                    onOpen={() => fetchRemix(rx)}
                                                    title={rx.title}
                                                />
                                            )}
                                            {pending ? (
                                                <span className={styles.requestNote}>
                                                    {job?.label || 'Fetching…'}
                                                </span>
                                            ) : null}
                                            {job?.state === 'error' ? (
                                                <span className={styles.requestError}>
                                                    {job.label}
                                                </span>
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default RemixWindow;
