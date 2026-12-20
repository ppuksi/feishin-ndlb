/**
 * Discover album page (/discover/album/:rgMbid).
 *
 * Data: bridge GET /release-group?mbid= — MusicBrainz release group + the best release's
 * tracklist (+ labels), Cover Art Archive cover, ownership computed fresh (albumId when held by
 * Navidrome, per-track owned flags).
 *
 * Actions: unowned album -> Request album (Lidarr, POST /request {mbid}); owned album -> Open in
 * library (the library album page). Each track not in the library has a Fetch button that goes
 * through the single-song lane (song-fetch.ts).
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate, useParams } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchAlbumDetail,
    fetchSimilarAlbums,
    loadBridgeTarget,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import {
    remixEligible,
    RemixRButton,
    type RemixTarget,
    RemixWindow,
} from '/@/renderer/features/ndlb/remix-window';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

type RowState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };

const formatMs = (ms?: number): string => {
    if (!ms || ms <= 0) {
        return '';
    }
    const total = Math.round(ms / 1000);
    const m = Math.floor(total / 60);
    const s = total % 60;

    return `${m}:${String(s).padStart(2, '0')}`;
};

const formatTotal = (ms?: number): string => {
    if (!ms || ms <= 0) {
        return '';
    }
    const total = Math.round(ms / 1000);
    const m = Math.floor(total / 60);

    return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};

const DiscoverAlbumPage = () => {
    const { rgMbid } = useParams();
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [request, setRequest] = useState<RowState>({ state: 'idle' });
    const [tracks, setTracks] = useState<Record<string, FetchProgress>>({});
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
    const [refreshTick, setRefreshTick] = useState(0);
    const refreshOnce = useRef(false);
    const trackJobs = useRef<Record<string, number>>({});
    const trackBusy = useRef<Record<string, boolean>>({});

    useEffect(() => {
        return () => {
            trackJobs.current = {};
            trackBusy.current = {};
        };
    }, []);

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
        setRequest({ state: 'idle' });
        setTracks({});
        trackJobs.current = {};
        trackBusy.current = {};
    }, [rgMbid]);

    const detailQuery = useQuery({
        enabled: !!target && !!rgMbid && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => {
            const force = refreshTick > 0 && refreshOnce.current;
            refreshOnce.current = false;

            return fetchAlbumDetail(target as BridgeTarget, rgMbid as string, {
                refresh: force,
                signal,
            });
        },
        queryKey: ['ndlb', 'album', target?.baseUrl, rgMbid, refreshTick],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = detailQuery.data;
    const album = data?.album;

    const similarQuery = useQuery({
        enabled: !!target && !!rgMbid && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) =>
            fetchSimilarAlbums(target as BridgeTarget, rgMbid as string, { limit: 8, signal }),
        queryKey: ['ndlb', 'similar-albums', target?.baseUrl, rgMbid],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });
    const similarAlbums = similarQuery.data?.items ?? [];

    const openArtist = useCallback(
        (artistMbid: string) => {
            navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid: artistMbid }));
        },
        [navigate],
    );

    const openLibraryAlbum = useCallback(
        (albumId: string) => {
            navigate(generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, { albumId }));
        },
        [navigate],
    );

    const retry = useCallback(() => {
        refreshOnce.current = true;
        setRefreshTick((n) => n + 1);
    }, []);

    const requestAlbum = useCallback(async () => {
        if (!target || !rgMbid) {
            return;
        }
        setRequest({ state: 'pending' });
        try {
            const res = await requestMissingAlbum(target, rgMbid);
            setRequest({
                message: res?.alreadyOwned ? 'Already in library' : 'Requested in Lidarr',
                state: 'done',
            });
        } catch (err) {
            setRequest({
                message: err instanceof Error ? err.message : 'Request failed',
                state: 'error',
            });
        }
    }, [rgMbid, target]);

    const fetchTrack = useCallback(
        async (key: string, title: string) => {
            const artistName = album?.artistName || data?.artist?.name || '';
            if (!target || !artistName || trackBusy.current[key]) {
                return;
            }
            trackBusy.current[key] = true;
            const generation = (trackJobs.current[key] ?? 0) + 1;
            trackJobs.current[key] = generation;
            const alive = () => trackJobs.current[key] === generation;
            try {
                await fetchSingleTrack(
                    target,
                    artistName,
                    title,
                    (next) => {
                        if (alive()) {
                            setTracks((prev) => ({ ...prev, [key]: next }));
                        }
                    },
                    alive,
                );
            } finally {
                trackBusy.current[key] = false;
            }
        },
        [album?.artistName, data?.artist?.name, target],
    );

    const facts = useMemo(() => {
        if (!album) {
            return [];
        }
        const typeText = [album.type, ...(album.secondaryTypes || [])].filter(Boolean).join(' / ');
        const count = album.trackCount || (album.tracks ? album.tracks.length : 0);

        return [
            album.year,
            typeText,
            album.label,
            count ? `${count} track${count === 1 ? '' : 's'}` : '',
            formatTotal(album.lengthMs),
        ].filter(Boolean);
    }, [album]);

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Discover needs a Navidrome server (the bridge runs on the Navidrome host).
                </div>
            </div>
        );
    }

    if (target === undefined || detailQuery.isLoading) {
        return (
            <div className={styles.page}>
                <Spinner container size={26} />
            </div>
        );
    }

    if (target === null) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>No bridge configured for Discover.</div>
            </div>
        );
    }

    if (detailQuery.error || data?.error) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Album lookup failed:{' '}
                    {detailQuery.error instanceof Error
                        ? detailQuery.error.message
                        : data?.error || 'unknown'}{' '}
                    <Button onClick={retry} size="xs" variant="subtle">
                        Retry
                    </Button>
                </div>
            </div>
        );
    }

    if (!album) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>No data for this album.</div>
            </div>
        );
    }

    const owned = !!data?.owned || !!album.owned;
    const ownedId = data?.albumId || album.albumId || undefined;
    const artistMbid = album.artistMbid || data?.artist?.mbid || '';
    const artistName = album.artistName || data?.artist?.name || '';
    const trackList = album.tracks || [];

    return (
        <div className={styles.page}>
            <div className={styles.detailHeader}>
                <div className={styles.detailImageBox}>
                    {album.cover ? (
                        <img
                            alt={album.title}
                            className={styles.detailImage}
                            onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                            src={album.cover}
                        />
                    ) : (
                        <div className={styles.imageFallback}>{album.title.slice(0, 1)}</div>
                    )}
                </div>
                <div className={styles.detailMeta}>
                    <div className={styles.title}>{album.title}</div>
                    {artistName ? (
                        <div className={styles.detailSub}>
                            {artistMbid ? (
                                <button
                                    className={`${styles.cardName} ${styles.clickable}`}
                                    onClick={() => openArtist(artistMbid)}
                                    title={`Open ${artistName}`}
                                    type="button"
                                >
                                    {artistName}
                                </button>
                            ) : (
                                artistName
                            )}
                        </div>
                    ) : null}
                    <div className={styles.detailFacts}>{facts.join(' · ')}</div>
                    {album.tags && album.tags.length > 0 ? (
                        <div className={styles.chipRow}>
                            {album.tags.map((tag) => (
                                <span className={styles.tagChip} key={tag}>
                                    {tag}
                                </span>
                            ))}
                        </div>
                    ) : null}
                    <div className={styles.detailActions}>
                        {owned && ownedId ? (
                            <Button
                                onClick={() => openLibraryAlbum(ownedId)}
                                size="sm"
                                variant="filled"
                            >
                                Open in library
                            </Button>
                        ) : (
                            <Button
                                disabled={request.state === 'pending' || request.state === 'done'}
                                onClick={requestAlbum}
                                size="sm"
                                variant="filled"
                            >
                                {request.state === 'pending'
                                    ? 'Requesting…'
                                    : request.state === 'done'
                                      ? 'Requested'
                                      : 'Request album'}
                            </Button>
                        )}
                        {owned ? (
                            ownedId ? (
                                <LibraryAlbumPlayButton
                                    albumId={ownedId}
                                    serverId={serverId}
                                    title={album.title}
                                />
                            ) : (
                                <Badge variant="default">In library</Badge>
                            )
                        ) : null}
                        {request.message ? (
                            <span
                                className={
                                    request.state === 'error'
                                        ? styles.requestError
                                        : styles.requestNote
                                }
                            >
                                {request.message}
                            </span>
                        ) : null}
                    </div>
                    {data?.partial ? (
                        <div className={styles.info}>
                            MusicBrainz did not answer for the tracklist.{' '}
                            <Button onClick={retry} size="xs" variant="subtle">
                                Retry
                            </Button>
                        </div>
                    ) : null}
                </div>
            </div>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Tracklist</span>
                    <span className={styles.source}>
                        via MusicBrainz · {trackList.length} tracks
                        {album.releaseTitle || album.releaseId
                            ? ` · ${album.releaseTitle || `release ${album.releaseId?.slice(0, 8)}`}${
                                  album.releaseDate ? ` (${album.releaseDate})` : ''
                              }`
                            : ''}
                    </span>
                </div>
                {trackList.length === 0 ? (
                    <div className={styles.empty}>
                        MusicBrainz lists no tracks for this release.
                    </div>
                ) : (
                    <div className={styles.songList}>
                        {trackList.map((track, index) => {
                            const key = `${index}-${track.title}`;
                            const state = tracks[key];
                            const pending = state?.state === 'pending';
                            const done = state?.state === 'success';
                            const fetchedSongId = done ? state?.songId || '' : '';
                            const playSongId = fetchedSongId || track.songId || '';
                            const ownedNow = Boolean(track.owned || playSongId);
                            return (
                                <div className={styles.songRowStatic} key={key}>
                                    <span className={styles.trackNumber}>{index + 1}</span>
                                    <div className={styles.songCols}>
                                        <span className={styles.songName} title={track.title}>
                                            {track.title}
                                        </span>
                                        <span className={styles.songMeta}>
                                            {formatMs(track.lengthMs)}
                                        </span>
                                    </div>
                                    {remixEligible(track.lengthMs) ? (
                                        <RemixRButton
                                            onOpen={() =>
                                                setRemixTarget({
                                                    artist: artistName,
                                                    title: track.title,
                                                })
                                            }
                                            title={track.title}
                                        />
                                    ) : null}
                                    {ownedNow ? (
                                        playSongId ? (
                                            <LibraryPlayButton
                                                serverId={serverId}
                                                songId={playSongId}
                                                title={track.title}
                                            />
                                        ) : (
                                            <Badge variant="default">In library</Badge>
                                        )
                                    ) : (
                                        <>
                                            <Button
                                                disabled={pending || done}
                                                onClick={() => fetchTrack(key, track.title)}
                                                size="xs"
                                                variant="subtle"
                                            >
                                                {pending
                                                    ? state?.label || 'Working…'
                                                    : done
                                                      ? state?.label || 'Done'
                                                      : 'Fetch'}
                                            </Button>
                                            {state?.state === 'error' ? (
                                                <span className={styles.requestError}>
                                                    {state.label}
                                                </span>
                                            ) : null}
                                        </>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            {similarAlbums.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Similar albums</span>
                        <span className={styles.source}>
                            same ballpark · era, tags, related artists
                        </span>
                    </div>
                    <div className={styles.grid}>
                        {similarAlbums.map((item) => {
                            const open =
                                item.owned && item.albumId
                                    ? () => openLibraryAlbum(item.albumId as string)
                                    : () =>
                                          navigate(
                                              generatePath(AppRoute.DISCOVER_ALBUM, {
                                                  rgMbid: item.rgMbid,
                                              }),
                                          );

                            return (
                                <div className={styles.card} key={item.rgMbid}>
                                    <button
                                        className={styles.albumCoverBox}
                                        onClick={open}
                                        title={item.title}
                                        type="button"
                                    >
                                        {item.cover ? (
                                            <img
                                                alt={item.title}
                                                className={styles.cardImage}
                                                onError={(e) => {
                                                    (
                                                        e.currentTarget as HTMLImageElement
                                                    ).style.display = 'none';
                                                }}
                                                src={item.cover}
                                            />
                                        ) : null}
                                    </button>
                                    <div className={styles.cardTop}>
                                        <button
                                            className={`${styles.cardName} ${styles.clickable}`}
                                            onClick={open}
                                            type="button"
                                        >
                                            {item.title}
                                        </button>
                                        {item.owned ? (
                                            item.albumId ? (
                                                <LibraryAlbumPlayButton
                                                    albumId={item.albumId}
                                                    serverId={serverId}
                                                    title={item.title}
                                                />
                                            ) : (
                                                <Badge variant="default">In library</Badge>
                                            )
                                        ) : null}
                                    </div>
                                    <div className={styles.comment}>
                                        {[item.artist, item.year, item.type]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </div>
                                    {item.reason ? (
                                        <div className={styles.comment}>{item.reason}</div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                </section>
            ) : null}
            {remixTarget ? (
                <RemixWindow
                    artist={remixTarget.artist}
                    onClose={() => setRemixTarget(null)}
                    title={remixTarget.title}
                />
            ) : null}
        </div>
    );
};

export default DiscoverAlbumPage;
