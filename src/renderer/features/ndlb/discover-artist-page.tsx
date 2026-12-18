/**
 * Discover artist detail page (/discover/artist/:mbid).
 *
 * Left column: studio discography (MusicBrainz release groups via the bridge). Owned albums are
 * clickable and open the album page in the library; the rest carry a "Request album" button
 * (whole album, POST /request with the release-group mbid). A failed MusicBrainz call says so and
 * offers Retry.
 *
 * Right column: the artist's top 10 songs from Navidrome (getTopSongs by artist name), each with a
 * Fetch button that goes through the single-song lane: bridge POST /track -> tracklane (Soulseek)
 * -> /media/pool/Music/Singles. The job is polled to a terminal state.
 *
 * Header: photo, facts, tags, Wikipedia bio, links, Open in library (when owned) and Request
 * studio albums (POST /request-artist).
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { generatePath, useNavigate, useParams } from 'react-router';

import styles from './discover.module.css';

import { artistsQueries } from '/@/renderer/features/artists/api/artists-api';
import {
    type BridgeTarget,
    type DiscoverAlbum,
    fetchArtistDetail,
    fetchTrackJob,
    loadBridgeTarget,
    requestArtist,
    requestMissingAlbum,
    requestTrack,
} from '/@/renderer/features/ndlb/bridge';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

type RowState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };
type FetchState = { label: string; state: 'error' | 'idle' | 'pending' | 'success' };

const TRACK_POLL_MS = 2000;
const TRACK_POLL_LIMIT_MS = 11 * 60 * 1000;
const TRACK_POLL_MAX_FAILURES = 5;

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

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const DiscoverArtistPage = () => {
    const { mbid } = useParams();
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [bulk, setBulk] = useState<RowState>({ state: 'idle' });
    const [albums, setAlbums] = useState<Record<string, RowState>>({});
    const [songs, setSongs] = useState<Record<string, FetchState>>({});
    const [refreshTick, setRefreshTick] = useState(0);
    // one fetch per song at a time; the generation makes an in-flight poll a no-op after a restart
    const songJobs = useRef<Record<string, number>>({});
    const songBusy = useRef<Record<string, boolean>>({});
    const refreshOnce = useRef(false);

    // Leaving the page must stop the poll loops: clearing the generations makes every alive()
    // check fail, so no GET /track/<id> keeps running for up to 11 minutes after unmount.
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

    // Top 10 songs by artist name: Navidrome's getTopSongs wants the name, not the id
    // (a request without 'artist' answers 400 missing parameter).
    const topSongsQuery = useQuery({
        ...artistsQueries.topSongs({
            query: {
                artist: artistName,
                artistId: (data?.artistId as string) || '',
                limit: 10,
                type: 'community',
            },
            serverId: serverId as string,
        }),
        enabled: !!artistName && !!serverId,
    });
    const topSongs = topSongsQuery.data?.items ?? [];

    const openLibraryArtist = useCallback(
        (artistId: string) => {
            navigate(
                generatePath(AppRoute.LIBRARY_ALBUM_ARTISTS_DETAIL, { albumArtistId: artistId }),
            );
        },
        [navigate],
    );

    const openAlbum = useCallback(
        (albumId: string) => {
            navigate(generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, { albumId }));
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

    const setSongState = useCallback((key: string, next: FetchState) => {
        setSongs((prev) => ({ ...prev, [key]: next }));
    }, []);

    const fetchSong = useCallback(
        async (key: string, title: string) => {
            if (!target || !artistName || songBusy.current[key]) {
                return;
            }
            songBusy.current[key] = true;
            const generation = (songJobs.current[key] ?? 0) + 1;
            songJobs.current[key] = generation;
            const alive = () => songJobs.current[key] === generation;
            setSongState(key, { label: 'Searching…', state: 'pending' });

            type Job = { already?: boolean; error?: null | string; status?: string };
            const terminal = (res: Job) => {
                if (res.already || res.status === 'done') {
                    return {
                        label: res.already ? 'Already in library' : 'Downloaded',
                        state: 'success' as const,
                    };
                }
                if (res.status === 'not_found') {
                    // A zero-response search can mean the lane's Soulseek connection flapped, so
                    // do not state "not on Soulseek" as a fact: say no results, offer try again.
                    return { label: 'No results, try again', state: 'error' as const };
                }
                if (res.status === 'lane_unhealthy') {
                    return { label: 'Single lane is down', state: 'error' as const };
                }
                if (res.status === 'failed' || res.status === 'interrupted') {
                    return { label: 'Fetch failed', state: 'error' as const };
                }
                return null;
            };

            try {
                const first = await requestTrack(target, artistName, title);
                if (!alive()) {
                    return;
                }
                let done = terminal(first);
                if (done) {
                    setSongState(key, done);
                    return;
                }
                if (!first.id) {
                    setSongState(key, { label: first.error || 'No job started', state: 'error' });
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
                            setSongState(key, done);
                            return;
                        }
                        const label =
                            job.status === 'downloading'
                                ? 'Downloading…'
                                : job.status === 'queued'
                                  ? 'Queued…'
                                  : 'Searching…';
                        setSongState(key, { label, state: 'pending' });
                    } catch (err) {
                        failures += 1;
                        if (failures >= TRACK_POLL_MAX_FAILURES) {
                            setSongState(key, {
                                label: err instanceof Error ? err.message : 'Poll failed',
                                state: 'error',
                            });
                            return;
                        }
                    }
                }
                if (alive()) {
                    setSongState(key, { label: 'Timed out', state: 'error' });
                }
            } catch (err) {
                if (alive()) {
                    setSongState(key, {
                        label: err instanceof Error ? err.message : 'Fetch failed',
                        state: 'error',
                    });
                }
            } finally {
                songBusy.current[key] = false;
            }
        },
        [artistName, setSongState, target],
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

            <div className={styles.detailColumns}>
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Discography</span>
                        <span className={styles.source}>
                            via MusicBrainz · {discography.length} studio albums
                        </span>
                    </div>
                    {data?.discographyError ? (
                        <div className={styles.info}>
                            MusicBrainz did not answer for the album list.{' '}
                            <Button onClick={retryFetch} size="xs" variant="subtle">
                                Retry
                            </Button>
                        </div>
                    ) : null}
                    {discography.length === 0 ? (
                        data?.discographyError ? null : (
                            <div className={styles.empty}>
                                MusicBrainz lists no studio albums for this artist.
                            </div>
                        )
                    ) : (
                        <div className={styles.grid}>
                            {discography.map((album) => {
                                const state = albums[album.mbid];
                                const ownedId = album.albumId;
                                return (
                                    <div className={styles.card} key={album.mbid}>
                                        <button
                                            className={styles.albumCoverBox}
                                            disabled={!ownedId}
                                            onClick={() => ownedId && openAlbum(ownedId)}
                                            title={ownedId ? `Open ${album.title} in library` : album.title}
                                            type="button"
                                        >
                                            {album.cover ? (
                                                <img
                                                    alt={album.title}
                                                    className={styles.albumCover}
                                                    onError={(e) => {
                                                        (e.currentTarget as HTMLImageElement).style.display =
                                                            'none';
                                                    }}
                                                    src={album.cover}
                                                />
                                            ) : null}
                                        </button>
                                        <button
                                            className={`${styles.cardName} ${
                                                ownedId ? styles.clickable : ''
                                            }`}
                                            disabled={!ownedId}
                                            onClick={() => ownedId && openAlbum(ownedId)}
                                            title={album.title}
                                            type="button"
                                        >
                                            {album.title}
                                        </button>
                                        <div className={styles.comment}>{album.year || ''}</div>
                                        {album.owned ? (
                                            <Badge variant="default">In library</Badge>
                                        ) : (
                                            <div className={styles.cardBottom}>
                                                <Button
                                                    disabled={
                                                        state?.state === 'pending' ||
                                                        state?.state === 'done'
                                                    }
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
                                                            state.state === 'error'
                                                                ? styles.requestError
                                                                : styles.requestNote
                                                        }
                                                    >
                                                        {state.message}
                                                    </span>
                                                ) : null}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Top songs</span>
                        <span className={styles.source}>via Navidrome · fetch as a single</span>
                    </div>
                    {topSongsQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : topSongs.length === 0 ? (
                        <div className={styles.empty}>Navidrome has no top songs for this artist.</div>
                    ) : (
                        <div className={styles.songList}>
                            {topSongs.map((song) => {
                                const key = `${song.id}`;
                                const state = songs[key];
                                const pending = state?.state === 'pending';
                                const done = state?.state === 'success';
                                return (
                                    <div className={styles.songRowStatic} key={key}>
                                        <div className={styles.songCols}>
                                            <span className={styles.songName} title={song.name}>
                                                {song.name}
                                            </span>
                                            <span className={styles.songMeta}>
                                                {song.album || song.albumArtistName || ''}
                                            </span>
                                        </div>
                                        <Button
                                            disabled={pending || done}
                                            onClick={() => fetchSong(key, song.name)}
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
                                            <span className={styles.requestError}>{state.label}</span>
                                        ) : null}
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
