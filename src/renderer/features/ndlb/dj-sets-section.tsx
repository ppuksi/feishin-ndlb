/**
 * DJ sets — the library's own sets (Navidrome albums) on top, then live matches from mixlane
 * (YouTube / Mixcloud / SoundCloud) with upload dates, sort chips, Show more and an
 * "In library" pill for sets already on the pool.
 *
 * Shared by the Discover artist view (ArtistCatalogueView) and the library Album Artist page
 * (album-artist-detail-content), so both pages show the same DJ sets block at the bottom.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchLibraryMixes,
    fetchMixes,
    fetchMixJob,
    loadBridgeTarget,
    type MixItem,
    requestMixDownload,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import {
    formatDur,
    mixDateLabel,
    type MixSort,
    sortMixes,
} from '/@/renderer/features/ndlb/mix-utils';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';

/** First page size, and the most the bridge/mixlane will return in one search. */
const MIX_PAGE = 8;
const MIX_MAX = 25;
/** A mix download that has not settled after 40 min stops being polled (mixlane retries a
 *  failed yt-dlp run 3 times: 30 s + 2 min + 10 min of pauses, plus the downloads themselves). */
const MIX_JOB_MAX_MS = 40 * 60 * 1000;

type MixJobState = {
    detail?: string;
    message?: string;
    state: 'done' | 'error' | 'idle' | 'running';
};
type MixSource = 'mixcloud' | 'soundcloud' | 'youtube';

export const DjSetsSection = ({ artistName }: { artistName: string }) => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [mixSource, setMixSource] = useState<MixSource>('youtube');
    /** Active tab: the library's own sets ("owned") or a live search source. */
    const [mixTab, setMixTab] = useState<'owned' | MixSource>('youtube');
    const [mixSort, setMixSort] = useState<MixSort>('top');
    const [mixLimit, setMixLimit] = useState(MIX_PAGE);
    const [mixJobs, setMixJobs] = useState<Record<string, MixJobState>>({});
    const mixBusy = useRef<Record<string, boolean>>({});
    const mixStartedAt = useRef<Record<string, number>>({});

    const name = (artistName || '').trim();

    useEffect(() => {
        let cancelled = false;

        loadBridgeTarget(serverUrl).then((resolved) => {
            if (!cancelled) {
                setTarget(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [serverUrl]);

    useEffect(() => {
        setMixJobs({});
        setMixLimit(MIX_PAGE);
        mixBusy.current = {};
    }, [name]);

    useEffect(() => {
        return () => {
            mixBusy.current = {};
        };
    }, []);

    const libraryMixesQuery = useQuery({
        enabled: !!target && !!name,
        queryFn: ({ signal }) => fetchLibraryMixes(target as BridgeTarget, name, 10, { signal }),
        queryKey: ['ndlb', 'lib-mixes', target?.baseUrl, name],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const mixesQuery = useQuery({
        enabled: !!target && !!name && mixTab !== 'owned',
        queryFn: ({ signal }) =>
            fetchMixes(target as BridgeTarget, `${name} dj set`, mixLimit, {
                signal,
                source: mixSource,
            }),
        queryKey: ['ndlb', 'artist-mixes', target?.baseUrl, name, mixSource, mixLimit],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    // Poll running mix downloads (one job per video id) until each settles.
    const runningIds = useMemo(
        () =>
            Object.entries(mixJobs)
                .filter(([, s]) => s.state === 'running')
                .map(([id]) => id),
        [mixJobs],
    );

    useEffect(() => {
        if (!target || runningIds.length === 0) {
            return undefined;
        }

        let cancelled = false;
        const timer = window.setInterval(async () => {
            for (const id of runningIds) {
                const startedAt = mixStartedAt.current[id] || Date.now();
                if (Date.now() - startedAt > MIX_JOB_MAX_MS) {
                    setMixJobs((prev) => ({
                        ...prev,
                        [id]: {
                            message: 'still downloading - open the library later to check',
                            state: 'error' as const,
                        },
                    }));
                    continue;
                }
                try {
                    const job = await fetchMixJob(target, id);
                    if (cancelled) {
                        return;
                    }
                    if (job.status === 'done') {
                        setMixJobs((prev) => ({ ...prev, [id]: { state: 'done' } }));
                    } else if (job.status === 'retrying') {
                        // mixlane retries a failed yt-dlp run itself (30 s / 2 min / 10 min) and
                        // says why: the row stays "downloading" with the attempt count instead of
                        // turning into a Retry button the owner has to press.
                        setMixJobs((prev) => ({
                            ...prev,
                            [id]: {
                                detail: job.error || '',
                                message: `retry ${job.attempt ?? 1}/${
                                    job.attempts ?? 4
                                } in ${job.retryIn ?? 0}s`,
                                state: 'running',
                            },
                        }));
                    } else if (job.status === 'running') {
                        setMixJobs((prev) => ({
                            ...prev,
                            [id]: {
                                detail: job.error || '',
                                message:
                                    job.attempt && job.attempt > 1
                                        ? `attempt ${job.attempt}/${job.attempts ?? 4}`
                                        : undefined,
                                state: 'running',
                            },
                        }));
                    } else if (job.status === 'error') {
                        setMixJobs((prev) => ({
                            ...prev,
                            [id]: { message: job.error || 'download failed', state: 'error' },
                        }));
                    }
                } catch (err) {
                    if (!cancelled) {
                        setMixJobs((prev) => ({
                            ...prev,
                            [id]: {
                                message: err instanceof Error ? err.message : 'bridge error',
                                state: 'error',
                            },
                        }));
                    }
                }
            }
        }, 4000);

        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [runningIds, target]);

    const downloadMix = useCallback(
        async (mix: MixItem) => {
            if (!target || !mix.id || mixBusy.current[mix.id]) {
                return;
            }
            mixBusy.current[mix.id] = true;
            mixStartedAt.current[mix.id] = Date.now();
            setMixJobs((prev) => ({ ...prev, [mix.id as string]: { state: 'running' } }));
            try {
                const res = await requestMixDownload(target, mix.id, {
                    artist: name || mix.channel || '',
                    title: mix.title,
                    url: mix.downloadUrl || mix.url,
                });
                if (res.status === 'done') {
                    setMixJobs((prev) => ({ ...prev, [mix.id as string]: { state: 'done' } }));
                } else if (res.status === 'error') {
                    setMixJobs((prev) => ({
                        ...prev,
                        [mix.id as string]: {
                            message: res.error || 'download failed',
                            state: 'error',
                        },
                    }));
                }
            } catch (err) {
                setMixJobs((prev) => ({
                    ...prev,
                    [mix.id as string]: {
                        message: err instanceof Error ? err.message : 'download failed',
                        state: 'error',
                    },
                }));
            } finally {
                mixBusy.current[mix.id] = false;
            }
        },
        [name, target],
    );

    if (!name) {
        return null;
    }

    const libraryMixes = libraryMixesQuery.data?.items ?? [];
    const liveMixesRaw = mixesQuery.data?.items ?? [];
    const liveMixes = sortMixes(liveMixesRaw, mixSort);
    const canShowMore = liveMixesRaw.length >= mixLimit && mixLimit < MIX_MAX;

    const renderMixRow = (mix: MixItem) => {
        const job = mix.id ? mixJobs[mix.id] : undefined;
        const state = job?.state ?? 'idle';
        const dateLabel = mixDateLabel(mix);
        const inLibrary = !!mix.inLibrary || state === 'done';

        return (
            <div className={styles.mixRow} key={mix.id || mix.title}>
                {mix.thumbnail ? (
                    <img
                        alt=""
                        className={styles.mixRowThumb}
                        onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                        }}
                        src={mix.thumbnail}
                    />
                ) : null}
                <div className={styles.mixRowCols}>
                    {mix.url ? (
                        <a
                            className={`${styles.mixRowTitle} ${styles.textLink}`}
                            href={mix.url}
                            rel="noreferrer"
                            target="_blank"
                            title={mix.title}
                        >
                            {mix.title}
                        </a>
                    ) : (
                        <span className={styles.mixRowTitle} title={mix.title}>
                            {mix.title}
                        </span>
                    )}
                    <span className={styles.mixRowMeta} title={mix.title}>
                        {[
                            dateLabel,
                            mix.channel,
                            formatDur(mix.durationSec),
                            mix.views ? `${mix.views} plays` : '',
                        ]
                            .filter(Boolean)
                            .join(' · ')}
                    </span>
                </div>
                <span className={styles.mixRowSlot}>
                    {inLibrary ? (
                        mix.libraryAlbumId && serverId ? (
                            <LibraryAlbumPlayButton
                                albumId={mix.libraryAlbumId}
                                serverId={serverId}
                                title={mix.title}
                            />
                        ) : (
                            <Badge variant="default">In library</Badge>
                        )
                    ) : state === 'running' ? (
                        <span
                            className={styles.requestNote}
                            title={job?.detail || job?.message || ''}
                        >
                            {job?.message ? `Downloading… ${job.message}` : 'Downloading…'}
                        </span>
                    ) : (
                        <Button
                            disabled={!mix.id}
                            onClick={() => downloadMix(mix)}
                            size="xs"
                            variant="subtle"
                        >
                            {state === 'error' ? 'Retry' : 'Download'}
                        </Button>
                    )}
                    {state === 'error' && job?.message ? (
                        <span className={styles.requestError}>{job.message}</span>
                    ) : null}
                </span>
            </div>
        );
    };

    const liveTab = mixTab === 'owned' ? null : mixTab;

    return (
        <section className={`${styles.section} ${styles.mixSection}`}>
            <div className={styles.sectionTitle}>
                <span>DJ sets</span>
                <span className={styles.source}>
                    {liveTab === null
                        ? `${libraryMixes.length} in your library`
                        : liveTab === 'youtube'
                          ? 'YouTube search via mixlane'
                          : liveTab === 'mixcloud'
                            ? 'Mixcloud search'
                            : 'SoundCloud search via yt-dlp'}
                </span>
                <div className={styles.mixActions}>
                    <button
                        className={mixTab === 'owned' ? styles.chipActive : styles.chip}
                        onClick={() => setMixTab('owned')}
                        title="DJ sets you own (in your library)"
                        type="button"
                    >
                        Owned{libraryMixes.length > 0 ? ` (${libraryMixes.length})` : ''}
                    </button>
                    {(['youtube', 'mixcloud', 'soundcloud'] as const).map((src) => (
                        <button
                            className={mixTab === src ? styles.chipActive : styles.chip}
                            key={src}
                            onClick={() => {
                                setMixSource(src);
                                setMixTab(src);
                                setMixLimit(MIX_PAGE);
                            }}
                            type="button"
                        >
                            {src === 'youtube'
                                ? 'YouTube'
                                : src === 'mixcloud'
                                  ? 'Mixcloud'
                                  : 'SoundCloud'}
                        </button>
                    ))}
                </div>
            </div>

            {liveTab === null ? (
                libraryMixesQuery.isLoading ? (
                    <Spinner container size={22} />
                ) : libraryMixes.length === 0 ? (
                    <div className={styles.empty}>
                        No DJ sets of this artist in your library yet.
                    </div>
                ) : (
                    <div className={styles.mixList}>
                        {libraryMixes.map((m) => (
                            <div className={styles.mixRow} key={m.albumId || m.name}>
                                <div className={styles.mixRowCols}>
                                    {m.albumId ? (
                                        <button
                                            className={`${styles.mixRowTitle} ${styles.textLink}`}
                                            onClick={() =>
                                                navigate(
                                                    generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                                                        albumId: m.albumId as string,
                                                    }),
                                                )
                                            }
                                            title={`Open ${m.name}`}
                                            type="button"
                                        >
                                            {m.name}
                                        </button>
                                    ) : (
                                        <span className={styles.mixRowTitle} title={m.name}>
                                            {m.name}
                                        </span>
                                    )}
                                    <span className={styles.mixRowMeta}>
                                        {[
                                            m.year,
                                            formatDur(m.durationSec),
                                            `${m.songCount ?? 0} track${
                                                (m.songCount ?? 0) === 1 ? '' : 's'
                                            }`,
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </span>
                                </div>
                                <span className={styles.mixRowSlot}>
                                    <LibraryAlbumPlayButton
                                        albumId={m.albumId}
                                        serverId={serverId}
                                        title={m.name}
                                    />
                                </span>
                            </div>
                        ))}
                    </div>
                )
            ) : (
                <>
                    <div className={styles.chipRow}>
                        {(
                            [
                                ['top', 'Top (popular + fresh)'],
                                ['newest', 'Newest'],
                                ['plays', 'Most played'],
                            ] as [MixSort, string][]
                        ).map(([key, label]) => (
                            <button
                                className={`${styles.chip} ${
                                    mixSort === key ? styles.chipActive : ''
                                }`}
                                key={key}
                                onClick={() => setMixSort(key)}
                                type="button"
                            >
                                {label}
                            </button>
                        ))}
                    </div>

                    {mixesQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : mixesQuery.error || mixesQuery.data?.error ? (
                        <div className={styles.info}>
                            DJ set search failed:{' '}
                            {mixesQuery.error instanceof Error
                                ? mixesQuery.error.message
                                : mixesQuery.data?.error || 'unknown'}
                        </div>
                    ) : liveMixes.length === 0 ? (
                        <div className={styles.empty}>No full sets found for this artist.</div>
                    ) : (
                        <div className={styles.mixList}>{liveMixes.map(renderMixRow)}</div>
                    )}

                    {canShowMore ? (
                        <div>
                            <Button
                                disabled={mixesQuery.isFetching}
                                onClick={() => setMixLimit(MIX_MAX)}
                                size="xs"
                                variant="subtle"
                            >
                                {mixesQuery.isFetching
                                    ? 'Loading…'
                                    : `Show more (${liveMixesRaw.length} found)`}
                            </Button>
                        </div>
                    ) : null}
                </>
            )}
        </section>
    );
};

export default DjSetsSection;
