/**
 * Discover album page (/discover/album/:rgMbid).
 *
 * Data: bridge GET /release-group?mbid= — MusicBrainz release group + the best release's
 * tracklist (+ labels), Cover Art Archive cover, ownership computed fresh (albumId when held by
 * Navidrome, per-track owned flags).
 *
 * Actions: unowned album -> Request album (Lidarr, POST /request {mbid}); owned album -> Open in
 * library (the library album page). Each track not in the library has a Fetch button that goes
 * through the single-song lane (fetch-registry.ts).
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate, useParams } from 'react-router';

import styles from './discover.module.css';

import {
    bridgeCoverUrl,
    type BridgeTarget,
    type DiscoverTrack,
    fetchAlbumDetail,
    fetchArtistDetail,
    fetchLibPreview,
    fetchNamePreview,
    fetchSimilarAlbums,
    loadBridgeTarget,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import {
    FetchAction,
    FetchButton,
    FetchWord,
    fetchWord,
    InLibraryMark,
} from '/@/renderer/features/ndlb/fetch-button';
import { startFetch, useFetchState } from '/@/renderer/features/ndlb/fetch-registry';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import { lookupOwnedSong } from '/@/renderer/features/ndlb/owned-cache';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import {
    remixEligible,
    RemixRButton,
    type RemixTarget,
    RemixWindow,
} from '/@/renderer/features/ndlb/remix-window';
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

/**
 * One tracklist row: the same shape this page always drew, with its fetch state read from the
 * shared registry (fetch-registry.ts) instead of a page-level `tracks` map, so a fetch started
 * here also shows on every other row for the same track.
 */
const AlbumTrackRow = ({
    artistName,
    index,
    onRemix,
    serverId,
    target,
    track,
}: {
    artistName: string;
    index: number;
    onRemix: (artist: string, title: string) => void;
    serverId?: string;
    target: BridgeTarget | null;
    track: DiscoverTrack;
}) => {
    const state = useFetchState(target?.baseUrl ?? '', artistName, track.title);
    const done = state?.state === 'success';
    const fetchedSongId = done ? state?.songId || '' : '';
    const knownSongId = fetchedSongId || track.songId;
    const playSongId =
        knownSongId || lookupOwnedSong(target?.baseUrl ?? '', artistName, track.title) || '';
    const ownedNow = Boolean(track.owned || playSongId);

    return (
        <div className={styles.songRowStatic}>
            <span className={styles.trackNumber}>{index + 1}</span>
            <div className={styles.songCols}>
                <span className={styles.songName} title={track.title}>
                    {track.title}
                </span>
                <span className={styles.songMeta}>
                    {fetchWord(state) ? <FetchWord state={state} /> : formatMs(track.lengthMs)}
                </span>
            </div>
            {remixEligible(track.lengthMs) ? (
                <RemixRButton onOpen={() => onRemix(artistName, track.title)} title={track.title} />
            ) : null}
            <PreviewButton
                lazy={
                    target
                        ? playSongId
                            ? () => fetchLibPreview(target, playSongId)
                            : () => fetchNamePreview(target, artistName, track.title)
                        : undefined
                }
                maxSeconds={30}
                title={track.title}
            />
            {ownedNow ? (
                playSongId ? (
                    <LibraryPlayButton
                        serverId={serverId}
                        songId={playSongId}
                        title={track.title}
                    />
                ) : (
                    <InLibraryMark />
                )
            ) : (
                <>
                    <FetchAction
                        hint={`Download ${track.title}`}
                        onClick={() => {
                            if (target) {
                                void startFetch(target, artistName, track.title);
                            }
                        }}
                        state={state}
                    />
                </>
            )}
        </div>
    );
};

const DiscoverAlbumPage = () => {
    const { rgMbid } = useParams();
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [request, setRequest] = useState<RowState>({ state: 'idle' });
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
    const [refreshTick, setRefreshTick] = useState(0);
    const refreshOnce = useRef(false);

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
        // a cold album is filled by the bridge in the background (pending: true): poll until the
        // tracklist lands instead of blocking the page on MusicBrainz
        refetchInterval: (query) =>
            (query.state.data as undefined | { pending?: boolean })?.pending ? 2500 : false,
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = detailQuery.data;
    const pendingFetch = Boolean((data as undefined | { pending?: boolean })?.pending);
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

    // Chronological album stepping (owner ask): the artist's discography + singles in release
    // order, so Left/Right on an album page walks the catalogue like flipping sleeves. The
    // artist detail is the same query the catalogue page uses, so it is usually already cached.
    const navArtistMbid = album?.artistMbid || '';
    const artistNavQuery = useQuery({
        enabled: !!target && !!navArtistMbid && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) =>
            fetchArtistDetail(target as BridgeTarget, navArtistMbid, { signal }),
        queryKey: ['ndlb', 'artist', target?.baseUrl, `mb:${navArtistMbid}`, 0],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const albumOrder = useMemo(() => {
        const rows = [
            ...(artistNavQuery.data?.discography ?? []),
            ...(artistNavQuery.data?.singles ?? []),
        ];
        const unique = new Map<string, { mbid: string; title: string; year: string }>();
        for (const row of rows) {
            if (row.mbid && !unique.has(row.mbid)) {
                unique.set(row.mbid, { mbid: row.mbid, title: row.title, year: row.year || '' });
            }
        }
        return [...unique.values()].sort(
            (a, b) =>
                (Number(a.year) || 9999) - (Number(b.year) || 9999) ||
                a.title.localeCompare(b.title),
        );
    }, [artistNavQuery.data]);

    const albumIndex = albumOrder.findIndex((a) => a.mbid === rgMbid);
    const prevAlbum = albumIndex > 0 ? albumOrder[albumIndex - 1] : null;
    const nextAlbum =
        albumIndex >= 0 && albumIndex < albumOrder.length - 1 ? albumOrder[albumIndex + 1] : null;

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (
                event.defaultPrevented ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
            ) {
                return;
            }
            const el = event.target as HTMLElement | null;
            if (
                el &&
                (el.tagName === 'INPUT' ||
                    el.tagName === 'TEXTAREA' ||
                    el.tagName === 'SELECT' ||
                    el.isContentEditable)
            ) {
                return;
            }
            if (event.key === 'ArrowLeft' && prevAlbum) {
                event.preventDefault();
                navigate(generatePath(AppRoute.DISCOVER_ALBUM, { rgMbid: prevAlbum.mbid }));
            } else if (event.key === 'ArrowRight' && nextAlbum) {
                event.preventDefault();
                navigate(generatePath(AppRoute.DISCOVER_ALBUM, { rgMbid: nextAlbum.mbid }));
            }
        };
        window.addEventListener('keydown', onKey);

        return () => window.removeEventListener('keydown', onKey);
    }, [navigate, nextAlbum, prevAlbum]);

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
    const coverSrc =
        bridgeCoverUrl(
            target,
            { artist: artistName, mbid: album.mbid || rgMbid, title: album.title },
            500,
        ) || album.cover;

    if (pendingFetch && !album.title) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    <Spinner container size={22} /> Loading the album…
                </div>
            </div>
        );
    }

    return (
        <div className={styles.page}>
            <div className={styles.detailHeader}>
                <div className={styles.detailImageBox}>
                    {coverSrc ? (
                        <img
                            alt={album.title}
                            className={styles.detailImage}
                            onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                            src={coverSrc}
                        />
                    ) : (
                        <div className={styles.imageFallback}>{album.title.slice(0, 1)}</div>
                    )}
                </div>
                <div className={styles.detailMeta}>
                    <div className={styles.title}>{album.title}</div>
                    {prevAlbum || nextAlbum ? (
                        <div className={styles.albumNav}>
                            <button
                                className={styles.albumNavBtn}
                                disabled={!prevAlbum}
                                onClick={() =>
                                    prevAlbum &&
                                    navigate(
                                        generatePath(AppRoute.DISCOVER_ALBUM, {
                                            rgMbid: prevAlbum.mbid,
                                        }),
                                    )
                                }
                                title={
                                    prevAlbum
                                        ? `Previous in ${artistName || 'this artist'}'s catalogue: ${prevAlbum.title}${
                                              prevAlbum.year ? ` (${prevAlbum.year})` : ''
                                          } — or press ←`
                                        : 'Earliest release in this catalogue'
                                }
                                type="button"
                            >
                                ‹ Prev
                            </button>
                            <button
                                className={styles.albumNavBtn}
                                disabled={!nextAlbum}
                                onClick={() =>
                                    nextAlbum &&
                                    navigate(
                                        generatePath(AppRoute.DISCOVER_ALBUM, {
                                            rgMbid: nextAlbum.mbid,
                                        }),
                                    )
                                }
                                title={
                                    nextAlbum
                                        ? `Next in ${artistName || 'this artist'}'s catalogue: ${nextAlbum.title}${
                                              nextAlbum.year ? ` (${nextAlbum.year})` : ''
                                          } — or press →`
                                        : 'Latest release in this catalogue'
                                }
                                type="button"
                            >
                                Next ›
                            </button>
                        </div>
                    ) : null}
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
                                <button
                                    className={styles.tagButton}
                                    key={tag}
                                    onClick={() =>
                                        navigate(
                                            `${AppRoute.DISCOVER_TAG}?tag=${encodeURIComponent(tag)}`,
                                        )
                                    }
                                    title={`Explore ${tag}`}
                                    type="button"
                                >
                                    {tag}
                                </button>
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
                            <FetchButton
                                busy={request.state === 'pending'}
                                done={request.state === 'done'}
                                hint={
                                    request.state === 'pending'
                                        ? 'Requesting…'
                                        : request.state === 'done'
                                          ? `Requested ${album.title}`
                                          : `Request ${album.title}`
                                }
                                onClick={requestAlbum}
                            />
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
                        {trackList.length} tracks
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
                        {trackList.map((track, index) => (
                            <AlbumTrackRow
                                artistName={artistName}
                                index={index}
                                key={`${index}-${track.title}`}
                                onRemix={(artist, title) => setRemixTarget({ artist, title })}
                                serverId={serverId}
                                target={target}
                                track={track}
                            />
                        ))}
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
                            const simCover =
                                bridgeCoverUrl(
                                    target,
                                    {
                                        artist: item.artist || artistName,
                                        mbid: item.rgMbid,
                                        title: item.title,
                                    },
                                    250,
                                ) || item.cover;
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
                                        {simCover ? (
                                            <img
                                                alt={item.title}
                                                className={styles.cardImage}
                                                onError={(e) => {
                                                    (
                                                        e.currentTarget as HTMLImageElement
                                                    ).style.display = 'none';
                                                }}
                                                src={simCover}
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
