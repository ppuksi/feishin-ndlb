/**
 * Discover artist detail page (/discover/artist/:mbid).
 *
 * Top: owned albums (Navidrome library) — click an album to open its Discover album page
 * (/discover/album/:rgMbid) with tracklist, info and per-track Fetch.
 *
 * Below, two columns:
 *   Missing albums — MusicBrainz studio albums not in the library; click to open the album page,
 *                    "Request album" asks Lidarr for the whole album (POST /request {mbid}).
 *   Top 20 songs   — Deezer top tracks (bridge /top-songs). Owned ones are marked "In library";
 *                    the rest have a Fetch button that goes through the single-song lane
 *                    (song-fetch.ts -> bridge POST /track -> tracklane), polled to a terminal state.
 *
 * Header: photo, facts, tags, Wikipedia bio, links, Open in library (when owned) and Request
 * studio albums (POST /request-artist). MusicBrainz errors show a message + Retry.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { generatePath, useNavigate, useParams } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    type DiscoverAlbum,
    fetchArtistDetail,
    fetchFreshPreview,
    fetchLibPreview,
    fetchTopSongs,
    loadBridgeTarget,
    requestArtist,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

type RowState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };

const TOP_SONGS_LIMIT = 20;

const LINK_LABELS: Record<string, string> = {
    'allmusic': 'AllMusic',
    'bandsintown': 'Bandsintown',
    'bbc music page': 'BBC Music',
    'discogs': 'Discogs',
    'free streaming': 'Free streaming',
    'image': 'Image',
    'official homepage': 'Homepage',
    'songkick': 'Songkick',
    'streaming': 'Streaming',
    'vgmdb': 'VGMdb',
    'wikidata': 'Wikidata',
    'wikipedia': 'Wikipedia',
    'youtube': 'YouTube',
};

const DiscoverArtistPage = () => {
    const { mbid } = useParams();
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [bulk, setBulk] = useState<RowState>({ state: 'idle' });
    const [albums, setAlbums] = useState<Record<string, RowState>>({});
    const [songs, setSongs] = useState<Record<string, FetchProgress>>({});
    const [refreshTick, setRefreshTick] = useState(0);
    const refreshOnce = useRef(false);
    const songJobs = useRef<Record<string, number>>({});
    const songBusy = useRef<Record<string, boolean>>({});

    // Leaving the page must stop the poll loops: clearing the generations makes every alive()
    // check fail, so no GET /track/<id> keeps running after unmount.
    useEffect(() => {
        return () => {
            songJobs.current = {};
            songBusy.current = {};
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
        setBulk({ state: 'idle' });
        setAlbums({});
        setSongs({});
        songJobs.current = {};
        songBusy.current = {};
    }, [mbid]);

    const detailQuery = useQuery({
        enabled: !!target && !!mbid && server?.type === ServerType.NAVIDROME,
        // Retry is one-shot: only the fetch right after the click forces the bridge to re-ask
        // MusicBrainz; later staleTime refetches use the bridge cache again.
        queryFn: ({ signal }) => {
            const force = refreshTick > 0 && refreshOnce.current;
            refreshOnce.current = false;

            return fetchArtistDetail(target as BridgeTarget, mbid as string, {
                refresh: force,
                signal,
            });
        },
        queryKey: ['ndlb', 'artist', target?.baseUrl, mbid, refreshTick],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = detailQuery.data;
    const artist = data?.artist;
    const artistName = artist?.name || '';

    const topSongsQuery = useQuery({
        enabled: !!target && !!artistName,
        queryFn: ({ signal }) =>
            fetchTopSongs(target as BridgeTarget, mbid || '', artistName, TOP_SONGS_LIMIT, {
                signal,
            }),
        queryKey: ['ndlb', 'top-songs', target?.baseUrl, mbid, artistName],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });
    const topSongs = topSongsQuery.data?.songs ?? [];

    const openLibraryArtist = useCallback(
        (artistId: string) => {
            navigate(
                generatePath(AppRoute.LIBRARY_ALBUM_ARTISTS_DETAIL, { albumArtistId: artistId }),
            );
        },
        [navigate],
    );

    const openAlbumPage = useCallback(
        (rgMbid: string) => {
            navigate(generatePath(AppRoute.DISCOVER_ALBUM, { rgMbid }));
        },
        [navigate],
    );

    const retryFetch = useCallback(() => {
        refreshOnce.current = true;
        setRefreshTick((n) => n + 1);
    }, []);

    const requestAll = useCallback(async () => {
        if (!target || !mbid) {
            return;
        }
        setBulk({ state: 'pending' });
        try {
            const res = await requestArtist(target, mbid);
            const count = res.count ?? 0;
            const skipped = res.skipped?.length ?? 0;
            const failed = res.failed?.length ?? 0;
            setBulk({
                message:
                    count > 0
                        ? `Requested ${count} album${count === 1 ? '' : 's'}${
                              skipped ? `, ${skipped} already in library` : ''
                          }${failed ? `, ${failed} failed` : ''}`
                        : skipped
                          ? `Already in library (${skipped} album${skipped === 1 ? '' : 's'})`
                          : failed
                            ? `${failed} failed`
                            : 'Nothing to grab (Lidarr lists no studio albums)',
                state: 'done',
            });
        } catch (err) {
            setBulk({ message: err instanceof Error ? err.message : 'Request failed', state: 'error' });
        }
    }, [mbid, target]);

    const requestOne = useCallback(
        async (album: DiscoverAlbum) => {
            if (!target) {
                return;
            }
            setAlbums((prev) => ({ ...prev, [album.mbid]: { state: 'pending' } }));
            try {
                await requestMissingAlbum(target, album.mbid);
                setAlbums((prev) => ({ ...prev, [album.mbid]: { state: 'done' } }));
            } catch (err) {
                setAlbums((prev) => ({
                    ...prev,
                    [album.mbid]: {
                        message: err instanceof Error ? err.message : 'Request failed',
                        state: 'error',
                    },
                }));
            }
        },
        [target],
    );

    const fetchSong = useCallback(
        async (key: string, title: string) => {
            if (!target || !artistName || songBusy.current[key]) {
                return;
            }
            songBusy.current[key] = true;
            const generation = (songJobs.current[key] ?? 0) + 1;
            songJobs.current[key] = generation;
            const alive = () => songJobs.current[key] === generation;
            try {
                await fetchSingleTrack(
                    target,
                    artistName,
                    title,
                    (next) => {
                        if (alive()) {
                            setSongs((prev) => ({ ...prev, [key]: next }));
                        }
                    },
                    alive,
                );
            } finally {
                songBusy.current[key] = false;
            }
        },
        [artistName, target],
    );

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
                    Artist lookup failed:{' '}
                    {detailQuery.error instanceof Error
                        ? detailQuery.error.message
                        : data?.error || 'unknown'}{' '}
                    <Button onClick={retryFetch} size="xs" variant="subtle">
                        Retry
                    </Button>
                </div>
            </div>
        );
    }

    if (!artist) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>No data for this artist.</div>
            </div>
        );
    }

    const years =
        artist.begin || artist.end
            ? `${artist.begin ? artist.begin.slice(0, 4) : '?'}${
                  artist.end ? ` – ${artist.end.slice(0, 4)}` : ''
              }`
            : '';
    const discography = data?.discography ?? [];
    const ownedAlbums = discography.filter((a) => a.owned);
    const missingAlbums = discography.filter((a) => !a.owned);

    const renderAlbumCard = (album: DiscoverAlbum, isOwned: boolean) => {
        const state = albums[album.mbid];

        return (
            <div className={styles.card} key={album.mbid}>
                <button
                    className={styles.albumCoverBox}
                    onClick={() => openAlbumPage(album.mbid)}
                    title={`Open ${album.title}`}
                    type="button"
                >
                    {album.cover ? (
                        <img
                            alt={album.title}
                            className={styles.albumCover}
                            onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                            src={album.cover}
                        />
                    ) : null}
                </button>
                <button
                    className={`${styles.cardName} ${styles.clickable}`}
                    onClick={() => openAlbumPage(album.mbid)}
                    title={`Open ${album.title}`}
                    type="button"
                >
                    {album.title}
                </button>
                <div className={styles.comment}>{album.year || ''}</div>
                {isOwned ? (
                    <Badge variant="default">In library</Badge>
                ) : (
                    <div className={styles.cardBottom}>
                        <Button
                            disabled={state?.state === 'pending' || state?.state === 'done'}
                            onClick={() => requestOne(album)}
                            size="xs"
                            variant="subtle"
                        >
                            {state?.state === 'pending'
                                ? 'Requesting…'
                                : state?.state === 'done'
                                  ? 'Requested'
                                  : 'Request album'}
                        </Button>
                        {state?.message ? (
                            <span
                                className={
                                    state.state === 'error' ? styles.requestError : styles.requestNote
                                }
                            >
                                {state.message}
                            </span>
                        ) : null}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className={styles.page}>
            <div className={styles.detailHeader}>
                <div className={styles.detailImageBox}>
                    {artist.image ? (
                        <img
                            alt={artist.name}
                            className={styles.detailImage}
                            onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                            src={artist.image}
                        />
                    ) : (
                        <div className={styles.imageFallback}>{artist.name.slice(0, 1)}</div>
                    )}
                </div>
                <div className={styles.detailMeta}>
                    <div className={styles.title}>{artist.name}</div>
                    {artist.disambiguation ? (
                        <div className={styles.detailSub}>{artist.disambiguation}</div>
                    ) : null}
                    <div className={styles.detailFacts}>
                        {[artist.type, artist.country, artist.area, years]
                            .filter(Boolean)
                            .join(' · ')}
                    </div>
                    {artist.tags && artist.tags.length > 0 ? (
                        <div className={styles.chipRow}>
                            {artist.tags.map((tag) => (
                                <span className={styles.tagChip} key={tag}>
                                    {tag}
                                </span>
                            ))}
                        </div>
                    ) : null}
                    <div className={styles.detailActions}>
                        {data?.owned && data.artistId ? (
                            <Button
                                onClick={() => openLibraryArtist(data.artistId as string)}
                                size="sm"
                                variant="filled"
                            >
                                Open in library
                            </Button>
                        ) : null}
                        <Button
                            disabled={bulk.state === 'pending' || bulk.state === 'done'}
                            onClick={requestAll}
                            size="sm"
                            variant="subtle"
                        >
                            {bulk.state === 'pending'
                                ? 'Requesting…'
                                : bulk.state === 'done'
                                  ? 'Requested'
                                  : 'Request studio albums'}
                        </Button>
                        {bulk.message ? (
                            <span
                                className={
                                    bulk.state === 'error' ? styles.requestError : styles.requestNote
                                }
                            >
                                {bulk.message}
                            </span>
                        ) : null}
                    </div>
                    {artist.links && artist.links.length > 0 ? (
                        <div className={styles.chipRow}>
                            {artist.links.slice(0, 8).map((link) => (
                                <a
                                    className={styles.chip}
                                    href={link.url}
                                    key={link.url}
                                    rel="noreferrer"
                                    target="_blank"
                                >
                                    {LINK_LABELS[link.type.toLowerCase()] || link.type}
                                </a>
                            ))}
                        </div>
                    ) : null}
                </div>
            </div>

            {artist.bio ? <p className={styles.bio}>{artist.bio}</p> : null}

            {data?.discographyError ? (
                <div className={styles.info}>
                    MusicBrainz did not answer for the album list.{' '}
                    <Button onClick={retryFetch} size="xs" variant="subtle">
                        Retry
                    </Button>
                </div>
            ) : null}

            {ownedAlbums.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>In your library</span>
                        <span className={styles.source}>
                            {ownedAlbums.length} of {discography.length} studio albums
                        </span>
                    </div>
                    <div className={styles.grid}>
                        {ownedAlbums.map((album) => renderAlbumCard(album, true))}
                    </div>
                </section>
            ) : null}

            <div className={styles.detailColumns}>
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Missing albums</span>
                        <span className={styles.source}>
                            via MusicBrainz · {missingAlbums.length} of {discography.length}
                        </span>
                    </div>
                    {discography.length === 0 ? (
                        data?.discographyError ? null : (
                            <div className={styles.empty}>
                                MusicBrainz lists no studio albums for this artist.
                            </div>
                        )
                    ) : missingAlbums.length === 0 ? (
                        <div className={styles.empty}>All studio albums are in your library.</div>
                    ) : (
                        <div className={styles.grid}>
                            {missingAlbums.map((album) => renderAlbumCard(album, false))}
                        </div>
                    )}
                </section>

                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Top songs</span>
                        <span className={styles.source}>
                            via Deezer · {topSongs.length || TOP_SONGS_LIMIT} tracks ·{' '}
                            {topSongs.filter((s) => !s.owned).length} to fetch
                        </span>
                    </div>
                    {topSongsQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : topSongsQuery.error ? (
                        <div className={styles.info}>
                            Top songs lookup failed:{' '}
                            {topSongsQuery.error instanceof Error
                                ? topSongsQuery.error.message
                                : 'unknown'}
                        </div>
                    ) : topSongs.length === 0 ? (
                        <div className={styles.empty}>No top songs for this artist.</div>
                    ) : (
                        <div className={styles.songList}>
                            {topSongs.map((song, index) => {
                                const key = `${index}-${song.title}`;
                                const state = songs[key];
                                const pending = state?.state === 'pending';
                                const done = state?.state === 'success';
                                return (
                                    <div className={styles.songRowStatic} key={key}>
                                        <div className={styles.songCols}>
                                            <span className={styles.songName} title={song.title}>
                                                {song.title}
                                            </span>
                                            <span className={styles.songMeta}>
                                                {song.album || ''}
                                            </span>
                                        </div>
                                        <PreviewButton
                                            lazy={
                                                target
                                                    ? song.owned && song.songId
                                                        ? () => fetchLibPreview(target, song.songId as string)
                                                        : song.deezerId
                                                          ? () => fetchFreshPreview(target, song.deezerId as string)
                                                          : song.songId
                                                            ? () => fetchLibPreview(target, song.songId as string)
                                                            : undefined
                                                    : undefined
                                            }
                                            maxSeconds={song.owned && song.songId ? 30 : undefined}
                                            title={song.title}
                                            url={song.preview}
                                        />
                                        {song.owned ? (
                                            <Badge variant="default">In library</Badge>
                                        ) : (
                                            <>
                                                <Button
                                                    disabled={pending || done}
                                                    onClick={() => fetchSong(key, song.title)}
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
            </div>
        </div>
    );
};

export default DiscoverArtistPage;
