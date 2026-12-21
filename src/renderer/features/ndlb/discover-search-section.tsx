/**
 * DiscoverSearchSection — what else exists for this query beyond the library.
 *
 * The library search only knows what Navidrome holds ("Everlasting" showed 3 rows). This block
 * sits above the library results on the Songs search tab and lists what is *fetchable*:
 * Deezer tracks with that name (bridge `/search-tracks`) and remix / extended variants
 * (bridge `/remixes`). Rows preview through the existing preview button and the non-owned ones
 * carry the Fetch button (single-song lane) - the same actions as the Charts and artist pages.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchFreshPreview,
    fetchLibPreview,
    fetchRemixes,
    loadBridgeTarget,
    searchArtists,
    searchTracks,
} from '/@/renderer/features/ndlb/bridge';
import { FetchButton, InLibraryMark } from '/@/renderer/features/ndlb/fetch-button';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import { lookupOwnedSong } from '/@/renderer/features/ndlb/owned-cache';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { useDebounced } from '/@/renderer/features/ndlb/use-debounced';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { ServerType } from '/@/shared/types/domain-types';

interface DiscoverRow {
    album?: string;
    artist?: string;
    deezerId?: string;
    owned?: boolean;
    preview?: string;
    songId?: string;
    title: string;
}

export const DiscoverSearchSection = ({ query }: { query: string }) => {
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const navigate = useNavigate();
    const deferred = useDebounced(query, 350);
    const q = (deferred || '').trim();

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [open, setOpen] = useState(false);
    const [rowStates, setRowStates] = useState<Record<string, FetchProgress>>({});
    const busy = useRef<Record<string, boolean>>({});
    const generations = useRef<Record<string, number>>({});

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
        return () => {
            busy.current = {};
            generations.current = {};
        };
    }, []);

    useEffect(() => {
        setRowStates({});
        busy.current = {};
        generations.current = {};
    }, [q]);

    const canQuery = !!target && q.length >= 2 && server?.type === ServerType.NAVIDROME;

    const tracksQuery = useQuery({
        enabled: canQuery,
        queryFn: ({ signal }) => searchTracks(target as BridgeTarget, q, 30, { signal }),
        queryKey: ['ndlb', 'search-tracks', target?.baseUrl, q],
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    const remixesQuery = useQuery({
        enabled: canQuery,
        queryFn: ({ signal }) => fetchRemixes(target as BridgeTarget, q, '', 15, { signal }),
        queryKey: ['ndlb', 'search-remixes', target?.baseUrl, q],
        // the bridge fills a cold remix answer in the background: poll while it says pending
        refetchInterval: (query) =>
            (query.state.data as undefined | { pending?: boolean })?.pending ? 2500 : false,
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    const artistsQuery = useQuery({
        enabled: canQuery,
        queryFn: ({ signal }) => searchArtists(target as BridgeTarget, q, 5, { signal }),
        queryKey: ['ndlb', 'search-artists', target?.baseUrl, q],
        refetchInterval: (query) =>
            (query.state.data as undefined | { pending?: boolean })?.pending ? 2500 : false,
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    const fetchRow = useCallback(
        async (rowKey: string, artist: string, title: string) => {
            if (!target || busy.current[rowKey]) {
                return;
            }
            busy.current[rowKey] = true;
            const generation = (generations.current[rowKey] ?? 0) + 1;
            generations.current[rowKey] = generation;
            const alive = () => generations.current[rowKey] === generation;
            try {
                await fetchSingleTrack(
                    target,
                    artist,
                    title,
                    (next) => {
                        if (alive()) {
                            setRowStates((prev) => ({ ...prev, [rowKey]: next }));
                        }
                    },
                    alive,
                );
            } finally {
                busy.current[rowKey] = false;
            }
        },
        [target],
    );

    if (server?.type !== ServerType.NAVIDROME || target === undefined || target === null) {
        return null;
    }

    if (q.length < 2) {
        return null;
    }

    const tracks: DiscoverRow[] = tracksQuery.data?.items ?? [];
    const remixes: DiscoverRow[] = remixesQuery.data?.items ?? [];
    const artists = artistsQuery.data?.artists ?? [];
    const missingTracks = tracks.filter((t) => !t.owned).length;
    const total = tracks.length + remixes.length + artists.length;

    if (tracksQuery.error && remixesQuery.error) {
        return null;
    }

    const renderRow = (row: DiscoverRow, rowKey: string) => {
        const state = rowStates[rowKey];
        const pending = state?.state === 'pending';
        const done = state?.state === 'success';
        const fetchedSongId = done ? state?.songId || '' : '';
        const knownSongId = fetchedSongId || row.songId;
        const playSongId = knownSongId || lookupOwnedSong(row.artist || '', row.title) || '';
        const ownedNow = Boolean(row.owned || playSongId);

        return (
            <div className={styles.songRowStatic} key={rowKey}>
                <div className={styles.songCols}>
                    <span className={styles.songName} title={row.title}>
                        {row.title}
                    </span>
                    <span className={styles.songMeta}>
                        {row.artist ? (
                            <button
                                className={styles.textLink}
                                onClick={() =>
                                    navigate(
                                        `${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(
                                            row.artist as string,
                                        )}`,
                                    )
                                }
                                title={`Open ${row.artist}`}
                                type="button"
                            >
                                {row.artist}
                            </button>
                        ) : null}
                        {row.artist && row.album ? ' · ' : ''}
                        {row.album || ''}
                    </span>
                </div>
                <PreviewButton
                    lazy={
                        playSongId
                            ? () => fetchLibPreview(target, playSongId)
                            : row.deezerId
                              ? () => fetchFreshPreview(target, row.deezerId as string)
                              : undefined
                    }
                    maxSeconds={playSongId ? 30 : undefined}
                    title={row.title}
                    url={row.preview}
                />
                {ownedNow ? (
                    playSongId ? (
                        <LibraryPlayButton
                            serverId={server?.id}
                            songId={playSongId}
                            title={row.title}
                        />
                    ) : (
                        <InLibraryMark />
                    )
                ) : (
                    <>
                        <FetchButton
                            busy={pending}
                            disabled={!row.artist}
                            done={done}
                            hint={`Download ${row.title}`}
                            onClick={() => fetchRow(rowKey, row.artist || '', row.title)}
                        />
                        {state?.state === 'error' ? (
                            <span className={styles.requestError}>{state.label}</span>
                        ) : null}
                    </>
                )}
            </div>
        );
    };

    return (
        <section className={`${styles.section} ${styles.searchDiscover}`}>
            <div className={styles.sectionTitle}>
                <span>Discover · not in your library</span>
                <span className={styles.source}>
                    {tracksQuery.isLoading || remixesQuery.isLoading
                        ? 'searching Deezer, iTunes, mixlane…'
                        : `${tracks.length} tracks (${missingTracks} to fetch) · ${remixes.length} remixes outside your library`}
                </span>
                <div className={styles.mixActions}>
                    <Button onClick={() => setOpen((v) => !v)} size="xs" variant="subtle">
                        {open ? 'Hide' : `Show (${total})`}
                    </Button>
                </div>
            </div>
            {open ? (
                <div className={styles.searchDiscoverBody}>
                    {tracksQuery.isLoading ? (
                        <div className={styles.info}>Looking for tracks…</div>
                    ) : tracksQuery.error ? (
                        <div className={styles.info}>
                            Track lookup failed:{' '}
                            {tracksQuery.error instanceof Error
                                ? tracksQuery.error.message
                                : 'unknown'}{' '}
                            <Button
                                onClick={() => tracksQuery.refetch()}
                                size="xs"
                                variant="subtle"
                            >
                                Retry
                            </Button>
                        </div>
                    ) : tracks.length === 0 ? (
                        <div className={styles.empty}>No tracks found outside your library.</div>
                    ) : (
                        <div className={styles.songList}>
                            {tracks.map((row, i) =>
                                renderRow(row, `t:${row.title}|${row.artist}|${i}`),
                            )}
                        </div>
                    )}
                    {remixes.length > 0 ? (
                        <>
                            <div className={styles.sectionTitle}>
                                <span>Remixes &amp; versions</span>
                                <span className={styles.source}>{remixes.length} rows</span>
                            </div>
                            <div className={styles.songList}>
                                {remixes.map((row, i) =>
                                    renderRow(row, `r:${row.title}|${row.artist}|${i}`),
                                )}
                            </div>
                        </>
                    ) : remixesQuery.error ? (
                        <div className={styles.info}>
                            Remix lookup failed:{' '}
                            {remixesQuery.error instanceof Error
                                ? remixesQuery.error.message
                                : 'unknown'}
                        </div>
                    ) : remixesQuery.data?.pending && remixes.length === 0 ? (
                        <div className={styles.info}>Searching remixes…</div>
                    ) : !remixesQuery.isLoading ? (
                        <div className={styles.empty}>No remixes found for this title.</div>
                    ) : null}
                    {artists.length > 0 ? (
                        <>
                            <div className={styles.sectionTitle}>
                                <span>Artists named “{q}”</span>
                                <span className={styles.source}>via MusicBrainz</span>
                            </div>
                            <div className={styles.songList}>
                                {artists.map((a) => (
                                    <div className={styles.songRowStatic} key={a.mbid}>
                                        <div className={styles.songCols}>
                                            <span className={styles.songName}>{a.name}</span>
                                            <span className={styles.songMeta}>
                                                {[a.disambiguation, a.type, a.country]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </span>
                                        </div>
                                        <Button
                                            onClick={() =>
                                                navigate(
                                                    generatePath(AppRoute.DISCOVER_ARTIST, {
                                                        mbid: a.mbid,
                                                    }),
                                                )
                                            }
                                            size="xs"
                                            variant="subtle"
                                        >
                                            Open
                                        </Button>
                                    </div>
                                ))}
                            </div>
                        </>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
};

export default DiscoverSearchSection;
