/**
 * Full-mix search results in the DJ-sets row layout.
 *
 * The Charts page used to draw its own "Full mixes" card grid (external links, no download, no
 * sort) while the artist page's DJ sets block was a row list with source chips, sort chips,
 * Download / In library and Show more. The owner asked for the artist-page format everywhere,
 * so this is that same block for any search string (a chart genre, a festival, a show name).
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchMixes,
    fetchMixJob,
    fetchTracklist,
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
    splitColumns,
} from '/@/renderer/features/ndlb/mix-utils';
import {
    MIX_SOURCES,
    type MixSourceName,
    readMixedBag,
    readMixSource,
    writeMixSource,
} from '/@/renderer/features/ndlb/mixed-bag';
import { TracklistPanel, type TracklistState } from '/@/renderer/features/ndlb/tracklist-panel';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Select } from '/@/shared/components/select/select';
import { Spinner } from '/@/shared/components/spinner/spinner';

const MIX_PAGE = 8;
const MIX_MAX = 25;
const MIX_JOB_MAX_MS = 40 * 60 * 1000;

interface MixesSectionProps {
    /** artist/label tag passed to the download request (so the row lands under the right name) */
    artist?: string;
    /** initial sort chip (defaults to 'top') */
    defaultSort?: MixSort;
    /** the search string sent to mixlane / Mixcloud */
    query: string;
    /** section title, default "DJ mixes"; may be a function of the number of results */
    title?: ((count: number) => string) | string;
}
type MixJobState = {
    detail?: string;
    message?: string;
    state: 'done' | 'error' | 'idle' | 'running';
};

export const MixesSection = ({
    artist,
    defaultSort = 'top',
    query,
    title = 'DJ mixes',
}: MixesSectionProps) => {
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [mixSource, setMixSource] = useState<MixSourceName>(() => readMixSource());
    const [bag] = useState(() => readMixedBag());
    const [mixSort, setMixSort] = useState<MixSort>(defaultSort);
    const [mixLimit, setMixLimit] = useState(MIX_PAGE);
    const [mixJobs, setMixJobs] = useState<Record<string, MixJobState>>({});
    const [tlOpen, setTlOpen] = useState<Record<string, boolean>>({});
    const [tlStates, setTlStates] = useState<Record<string, TracklistState>>({});
    const mixBusy = useRef<Record<string, boolean>>({});
    const mixStartedAt = useRef<Record<string, number>>({});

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
    }, [query, mixSource]);

    const mixesQuery = useQuery({
        enabled: !!target && !!query,
        queryFn: ({ signal }) =>
            fetchMixes(target as BridgeTarget, query, mixLimit, {
                perSource: mixSource === 'mixed' ? bag.perSource : undefined,
                signal,
                source: mixSource,
                sources: mixSource === 'mixed' ? bag.engines.join(',') : undefined,
            }),
        queryKey: [
            'ndlb',
            'mixes',
            target?.baseUrl,
            query,
            mixSource,
            mixSource === 'mixed' ? bag.engines.join(',') : '',
            mixSource === 'mixed' ? bag.perSource : 0,
            mixLimit,
        ],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const runningIds = useMemo(
        () =>
            Object.entries(mixJobs)
                .filter(([, st]) => st.state === 'running')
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
                    artist: artist || mix.channel || '',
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
        [artist, target],
    );

    const toggleTracklist = useCallback(
        async (
            videoId: string,
            hint?: { artist?: string; durationSec?: number; title?: string },
        ) => {
            if (!videoId || !target) {
                return;
            }
            const opening = !tlOpen[videoId];
            setTlOpen((prev) => ({ ...prev, [videoId]: opening }));
            if (!opening || tlStates[videoId]) {
                return;
            }
            setTlStates((prev) => ({ ...prev, [videoId]: { state: 'loading' } }));
            try {
                const data = await fetchTracklist(target, {
                    artist: hint?.artist,
                    durationSec: hint?.durationSec,
                    title: hint?.title,
                    videoId,
                });
                setTlStates((prev) => ({ ...prev, [videoId]: { data, state: 'done' } }));
            } catch (err) {
                setTlStates((prev) => ({
                    ...prev,
                    [videoId]: {
                        error: err instanceof Error ? err.message : 'lookup failed',
                        state: 'error',
                    },
                }));
            }
        },
        [target, tlOpen, tlStates],
    );

    const rawAll = mixesQuery.data?.items ?? [];
    const mixes = sortMixes(rawAll, mixSort);
    const visible = mixes.slice(0, mixLimit);
    const heading = typeof title === 'function' ? title(mixes.length) : title;
    // the bridge sends `total` when it holds more rows than this page got back; without it (older
    // bridge / mixcloud) fall back to "a full page came back, so there may be more"
    const totalKnown = typeof mixesQuery.data?.total === 'number';
    const totalFound = mixesQuery.data?.total ?? rawAll.length;
    const canShowMore =
        mixLimit < MIX_MAX && (totalKnown ? totalFound > rawAll.length : rawAll.length >= mixLimit);

    return (
        <section className={`${styles.section} ${styles.mixSection}`}>
            <div className={styles.sectionTitle}>
                <span>{heading}</span>
                <div className={styles.mixActions}>
                    <Select
                        data={MIX_SOURCES.map((s) => ({ label: s.label, value: s.id }))}
                        onChange={(value) => {
                            if (!value) {
                                return;
                            }
                            setMixSource(value as MixSourceName);
                            writeMixSource(value as MixSourceName);
                            setMixLimit(MIX_PAGE);
                        }}
                        size="xs"
                        value={mixSource}
                        width={140}
                    />
                </div>
            </div>

            {mixSource === 'mixed' && mixesQuery.data?.engines ? (
                <div className={styles.engineStrip}>
                    {Object.entries(mixesQuery.data.engines).map(([id, state]) => (
                        <span
                            className={`${styles.enginePill} ${
                                state === 'ok'
                                    ? styles.engineOk
                                    : state === 'error'
                                      ? styles.engineError
                                      : styles.engineEmpty
                            }`}
                            key={id}
                            title={
                                state === 'ok'
                                    ? 'answered'
                                    : state === 'empty'
                                      ? 'no rows for this query'
                                      : 'failed; the rest of the merge is unaffected'
                            }
                        >
                            {MIX_SOURCES.find((s) => s.id === id)?.label || id}
                        </span>
                    ))}
                    {typeof mixesQuery.data.perSource === 'number' ? (
                        <span className={styles.engineNote}>
                            top {mixesQuery.data.perSource} each
                        </span>
                    ) : null}
                </div>
            ) : null}

            <div className={styles.chipRow}>
                {(
                    [
                        ['top', 'Top (popular + fresh)'],
                        ['newest', 'Newest'],
                        ['plays', 'Most played'],
                    ] as [MixSort, string][]
                ).map(([key, label]) => (
                    <button
                        className={`${styles.chip} ${mixSort === key ? styles.chipActive : ''}`}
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
                    Mixes lookup failed:{' '}
                    {mixesQuery.error instanceof Error
                        ? mixesQuery.error.message
                        : mixesQuery.data?.error || 'unknown'}
                </div>
            ) : visible.length === 0 ? (
                <div className={styles.empty}>No mixes found for this query.</div>
            ) : (
                <div className={styles.twoCol}>
                    {splitColumns(visible).map((col, ci) => (
                        <div className={styles.mixList} key={`mixcol-${ci}`}>
                            {col.map((mix) => {
                                const job = mix.id ? mixJobs[mix.id] : undefined;
                                const state = job?.state ?? 'idle';
                                const inLibrary = !!mix.inLibrary || state === 'done';

                                // rows from musicdb carry no `source`; the active source chip decides
                                const canTracklist =
                                    !!mix.id &&
                                    (mix.source
                                        ? mix.source === 'youtube'
                                        : mixSource === 'youtube');

                                return (
                                    <div key={mix.id || mix.title}>
                                        <div className={styles.mixRow}>
                                            {mix.thumbnail ? (
                                                <img
                                                    alt=""
                                                    className={styles.mixRowThumb}
                                                    onError={(e) => {
                                                        (
                                                            e.currentTarget as HTMLImageElement
                                                        ).style.display = 'none';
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
                                                    <span
                                                        className={styles.mixRowTitle}
                                                        title={mix.title}
                                                    >
                                                        {mix.title}
                                                    </span>
                                                )}
                                                <span
                                                    className={styles.mixRowMeta}
                                                    title={mix.title}
                                                >
                                                    {[
                                                        mixDateLabel(mix),
                                                        mix.channel,
                                                        formatDur(mix.durationSec),
                                                        mix.views ? `${mix.views} plays` : '',
                                                    ]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </span>
                                            </div>
                                            <span className={styles.mixRowSlot}>
                                                {canTracklist ? (
                                                    <Button
                                                        onClick={() =>
                                                            toggleTracklist(mix.id as string, {
                                                                artist: mix.channel || artist,
                                                                durationSec: mix.durationSec,
                                                                title: mix.title,
                                                            })
                                                        }
                                                        size="xs"
                                                        variant="subtle"
                                                    >
                                                        {tlOpen[mix.id as string]
                                                            ? 'Hide tracks'
                                                            : 'Tracklist'}
                                                    </Button>
                                                ) : null}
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
                                                        {job?.message
                                                            ? `Downloading… ${job.message}`
                                                            : 'Downloading…'}
                                                    </span>
                                                ) : mix.source === 'podcast' ||
                                                  mix.source === 'itunes' ? (
                                                    // podcast / Apple Podcasts rows carry a direct audio
                                                    // URL; mixlane cannot fetch them, so the row offers
                                                    // the episode instead
                                                    mix.audioUrl ? (
                                                        <a
                                                            className={styles.textLink}
                                                            href={mix.audioUrl}
                                                            rel="noreferrer"
                                                            target="_blank"
                                                        >
                                                            Listen
                                                        </a>
                                                    ) : null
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
                                                    <span className={styles.requestError}>
                                                        {job.message}
                                                    </span>
                                                ) : null}
                                            </span>
                                        </div>
                                        {canTracklist &&
                                        tlOpen[mix.id as string] &&
                                        tlStates[mix.id as string] ? (
                                            <TracklistPanel state={tlStates[mix.id as string]} />
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    ))}
                </div>
            )}

            {canShowMore ? (
                <div>
                    <Button
                        disabled={mixesQuery.isFetching}
                        onClick={() => setMixLimit((prev) => Math.min(MIX_MAX, prev + MIX_PAGE))}
                        size="xs"
                        variant="subtle"
                    >
                        {mixesQuery.isFetching
                            ? 'Loading…'
                            : totalKnown
                              ? `Show more (${totalFound} found)`
                              : 'Show more'}
                    </Button>
                </div>
            ) : null}
        </section>
    );
};

export default MixesSection;
