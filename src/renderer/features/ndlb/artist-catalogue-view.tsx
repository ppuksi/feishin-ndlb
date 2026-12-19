/**
 * ArtistCatalogueView — the shared Discover artist surface.
 *
 * Used by the Discover artist page (`/discover/artist/:mbid` and the name resolver) and by the
 * library artist page's Discography tab (bridge `/artist?id=<navidrome artist id>`).
 *
 * Top: artist photo, facts, clickable genre tags, external links, bio, Open in library /
 * Request studio albums.
 * Then: owned albums strip, and two columns — albums not in the library | top 20 songs (owned
 * marked "In library", the rest with a Fetch button through the single-song lane).
 * Bottom: DJ sets — sets already in the library (`/lib-mixes`) and live results from the
 * mixlane/mixcloud (`/mixes`), each downloadable into Navidrome (`POST /mix-fetch` -> poll
 * `/mix-job`).
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    type DiscoverAlbum,
    fetchArtistById,
    fetchArtistDetail,
    fetchFreshPreview,
    fetchLibPreview,
    fetchLibraryMixes,
    fetchMixes,
    fetchMixJob,
    fetchTopSongs,
    loadBridgeTarget,
    type MixItem,
    requestArtist,
    requestMissingAlbum,
    requestMixDownload,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import { mixDateLabel, type MixSort, sortMixes } from '/@/renderer/features/ndlb/mix-utils';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

type MixDownloadState = { message?: string; state: 'done' | 'error' | 'idle' | 'running' };
type RowState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };

const TOP_SONGS_LIMIT = 20;
/** DJ sets: first page size, and the most the bridge/mixlane will return in one search. */
const MIX_PAGE = 8;
const MIX_MAX = 25;
/** A mix download that has not settled after 20 min stops being polled (yt-dlp may still finish). */
const MIX_JOB_MAX_MS = 20 * 60 * 1000;

/** MusicBrainz url-relationship types, labelled for a human. "image" is not a page: skipped. */
const LINK_LABELS: Record<string, string> = {
    allmusic: 'AllMusic',
    bandsintown: 'Bandsintown',
    'bbc music page': 'BBC Music',
    discogs: 'Discogs',
    'free streaming': 'Free streaming',
    imdb: 'IMDb',
    'last.fm': 'Last.fm',
    lyrics: 'Lyrics',
    'musik-sammler': 'Musik-Sammler',
    myspace: 'Myspace',
    'official homepage': 'Homepage',
    'other databases': 'Other databases',
    'purchase for download': 'Download',
    'purchase for mail-order': 'Mail order',
    secondhandsongs: 'SecondHandSongs',
    setlistfm: 'Setlist.fm',
    'social network': 'Social',
    songkick: 'Songkick',
    soundcloud: 'SoundCloud',
    streaming: 'Streaming',
    ticketing: 'Tickets',
    vgmdb: 'VGMdb',
    viaf: 'VIAF',
    'video channel': 'Video channel',
    wikidata: 'Wikidata',
    wikipedia: 'Wikipedia',
    youtube: 'YouTube',
    'youtube music': 'YouTube Music',
};

const LINK_PRIORITY = [
    'official homepage',
    'last.fm',
    'discogs',
    'allmusic',
    'streaming',
    'free streaming',
    'soundcloud',
    'youtube',
    'bandsintown',
    'songkick',
    'lyrics',
    'wikipedia',
    'wikidata',
];

const linkRank = (type: string): number => {
    const i = LINK_PRIORITY.indexOf(type.toLowerCase());

    return i === -1 ? LINK_PRIORITY.length : i;
};

const linkLabel = (type: string): string =>
    LINK_LABELS[type.toLowerCase()] || type.replace(/\b\w/g, (c) => c.toUpperCase());

/** Lowercase, punctuation-free key for matching album titles across sources. */
const normKey = (value: string): string =>
    value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

export interface ArtistCatalogueViewProps {
    /** Navidrome artist id: the library artist page path (bridge /artist?id=). */
    artistId?: string;
    /** MusicBrainz artist id: the Discover path (bridge /artist?mbid=). */
    mbid?: string;
}

const ArtistCatalogueView = ({ artistId, mbid }: ArtistCatalogueViewProps) => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [bulk, setBulk] = useState<RowState>({ state: 'idle' });
    const [albums, setAlbums] = useState<Record<string, RowState>>({});
    const [songs, setSongs] = useState<Record<string, FetchProgress>>({});
    const [refreshTick, setRefreshTick] = useState(0);
    const [mixSource, setMixSource] = useState<'mixcloud' | 'soundcloud' | 'youtube'>('youtube');
    const [mixSort, setMixSort] = useState<MixSort>('top');
    const [mixLimit, setMixLimit] = useState(MIX_PAGE);
    const [showAllSingles, setShowAllSingles] = useState(false);
    const [mixJobs, setMixJobs] = useState<Record<string, MixDownloadState>>({});
    const refreshOnce = useRef(false);
    const songJobs = useRef<Record<string, number>>({});
    const songBusy = useRef<Record<string, boolean>>({});
    const mixBusy = useRef<Record<string, boolean>>({});
    const mixStartedAt = useRef<Record<string, number>>({});

    useEffect(() => {
        return () => {
            songJobs.current = {};
            songBusy.current = {};
            mixBusy.current = {};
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

    const key = artistId || mbid || '';

    useEffect(() => {
        setBulk({ state: 'idle' });
        setAlbums({});
        setSongs({});
        setMixJobs({});
        setShowAllSingles(false);
        setMixLimit(MIX_PAGE);
        songJobs.current = {};
        songBusy.current = {};
        mixBusy.current = {};
    }, [key]);

    const detailQuery = useQuery({
        enabled: !!target && !!key && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => {
            const force = refreshTick > 0 && refreshOnce.current;
            refreshOnce.current = false;
            if (artistId) {
                return fetchArtistById(target as BridgeTarget, artistId, {
                    refresh: force,
                    signal,
                });
            }

            return fetchArtistDetail(target as BridgeTarget, mbid as string, {
                refresh: force,
                signal,
            });
        },
        queryKey: [
            'ndlb',
            'artist',
            target?.baseUrl,
            artistId ? `nd:${artistId}` : `mb:${mbid}`,
            refreshTick,
        ],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = detailQuery.data;
    const artist = data?.artist;
    const artistName = artist?.name || '';
    const artistMbid = artist?.mbid || mbid || '';

    const topSongsQuery = useQuery({
        enabled: !!target && !!artistName,
        queryFn: ({ signal }) =>
            fetchTopSongs(target as BridgeTarget, artistMbid, artistName, TOP_SONGS_LIMIT, {
                signal,
            }),
        queryKey: ['ndlb', 'top-songs', target?.baseUrl, artistMbid || artistName, artistName],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });
    const topSongs = topSongsQuery.data?.songs ?? [];

    const libraryMixesQuery = useQuery({
        enabled: !!target && !!artistName,
        queryFn: ({ signal }) =>
            fetchLibraryMixes(target as BridgeTarget, artistName, 10, { signal }),
        queryKey: ['ndlb', 'lib-mixes', target?.baseUrl, artistName],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const mixQuery = artistName || '';

    const mixesQuery = useQuery({
        enabled: !!target && !!mixQuery,
        queryFn: ({ signal }) =>
            fetchMixes(target as BridgeTarget, `${mixQuery} dj set`, mixLimit, {
                signal,
                source: mixSource,
            }),
        queryKey: ['ndlb', 'artist-mixes', target?.baseUrl, mixQuery, mixSource, mixLimit],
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

    const openLibraryArtist = useCallback(
        (id: string) => {
            navigate(generatePath(AppRoute.LIBRARY_ALBUM_ARTISTS_DETAIL, { albumArtistId: id }));
        },
        [navigate],
    );

    const openAlbumPage = useCallback(
        (rgMbid: string) => {
            navigate(generatePath(AppRoute.DISCOVER_ALBUM, { rgMbid }));
        },
        [navigate],
    );

    const openLibraryAlbum = useCallback(
        (albumId: string) => {
            navigate(generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, { albumId }));
        },
        [navigate],
    );

    const openTag = useCallback(
        (tag: string) => {
            navigate(`${AppRoute.DISCOVER_TAG}?tag=${encodeURIComponent(tag)}`);
        },
        [navigate],
    );

    const openArtistByName = useCallback(
        (name: string) => {
            const trimmed = (name || '').trim();

            if (!trimmed) {
                return;
            }
            navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(trimmed)}`);
        },
        [navigate],
    );

    const retryFetch = useCallback(() => {
        refreshOnce.current = true;
        setRefreshTick((n) => n + 1);
    }, []);

    const requestAll = useCallback(async () => {
        if (!target || !artistMbid) {
            return;
        }
        setBulk({ state: 'pending' });
        try {
            const res = await requestArtist(target, artistMbid);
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
            setBulk({
                message: err instanceof Error ? err.message : 'Request failed',
                state: 'error',
            });
        }
    }, [artistMbid, target]);

    const requestOne = useCallback(
        async (album: DiscoverAlbum) => {
            if (!target || !album.mbid) {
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
        async (songKey: string, title: string) => {
            if (!target || !artistName || songBusy.current[songKey]) {
                return;
            }
            songBusy.current[songKey] = true;
            const generation = (songJobs.current[songKey] ?? 0) + 1;
            songJobs.current[songKey] = generation;
            const alive = () => songJobs.current[songKey] === generation;
            try {
                await fetchSingleTrack(
                    target,
                    artistName,
                    title,
                    (next) => {
                        if (alive()) {
                            setSongs((prev) => ({ ...prev, [songKey]: next }));
                        }
                    },
                    alive,
                );
            } finally {
                songBusy.current[songKey] = false;
            }
        },
        [artistName, target],
    );

    const downloadMix = useCallback(
        async (mix: MixItem) => {
            if (!target || !mix.id || mixBusy.current[mix.id]) {
                return;
            }
            mixBusy.current[mix.id] = true;
            mixStartedAt.current[mix.id] = Date.now();
            setMixJobs((prev) => ({ ...prev, [mix.id as string]: { state: 'running' } }));
            try {
                const res = await requestMixDownload(target, mix.id, { artist: artistName });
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

    const resolvedFlag = (data as undefined | { resolved?: boolean })?.resolved;
    const candidates = (
        data as
            | undefined
            | {
                  candidates?: {
                      albumsInCommon?: number;
                      country?: string;
                      disambiguation?: string;
                      mbid: string;
                      name: string;
                      type?: string;
                  }[];
              }
    )?.candidates;
    const libraryAudioId =
        (data as undefined | { artistId?: null | string })?.artistId || artistId || null;

    // The bridge could not name this library artist: show the candidates instead of an empty page.
    if (artistId && resolvedFlag === false) {
        return (
            <div className={styles.page}>
                <div className={styles.title}>
                    {(data as { libraryName?: string })?.libraryName || ''}
                </div>
                <div className={styles.info}>
                    This artist could not be matched to a MusicBrainz artist automatically. Pick the
                    right one:
                </div>
                {candidates && candidates.length > 0 ? (
                    <div className={styles.songList}>
                        {candidates.map((c) => (
                            <div className={styles.songRowStatic} key={c.mbid}>
                                <div className={styles.songCols}>
                                    <span className={styles.songName}>{c.name}</span>
                                    <span className={styles.songMeta}>
                                        {[
                                            c.disambiguation,
                                            c.type,
                                            c.country,
                                            c.albumsInCommon
                                                ? `${c.albumsInCommon} albums in common`
                                                : '',
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </span>
                                </div>
                                <Button
                                    onClick={() =>
                                        navigate(
                                            generatePath(AppRoute.DISCOVER_ARTIST, {
                                                mbid: c.mbid,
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
                ) : (
                    <div className={styles.empty}>MusicBrainz lists no artist with this name.</div>
                )}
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
    const singles = data?.singles ?? [];
    // Top-songs rows name their album (Deezer), not its MusicBrainz id: match that title against
    // the loaded discography so a row can open its Discover album page.
    const albumMbidByTitle = new Map<string, string>();
    for (const album of [...discography, ...singles]) {
        if (album.mbid && album.title) {
            albumMbidByTitle.set(normKey(album.title), album.mbid);
        }
    }
    const singlesShown = showAllSingles ? singles : singles.slice(0, 12);
    const sidEps = singles.filter((x) => (x.type || '').toLowerCase() === 'ep').length;
    const sidSingles = singles.length - sidEps;
    const singlesOwned = singles.filter((x) => x.owned).length;
    const discographySource = data?.discographySource;
    const sourceLabel =
        discographySource === 'deezer'
            ? 'via Deezer (MusicBrainz did not answer)'
            : discographySource === 'discogs'
              ? 'via Discogs'
              : 'via MusicBrainz';

    const links = (artist.links ?? [])
        .filter((l) => l.url && l.type.toLowerCase() !== 'image')
        .sort((a, b) => linkRank(a.type) - linkRank(b.type));

    const libraryMixes = libraryMixesQuery.data?.items ?? [];
    const liveMixesRaw = mixesQuery.data?.items ?? [];
    const liveMixes = sortMixes(liveMixesRaw, mixSort);
    const canShowMore = liveMixesRaw.length >= mixLimit && mixLimit < MIX_MAX;

    const renderAlbumCard = (album: DiscoverAlbum, isOwned: boolean) => {
        const state = albums[album.mbid];
        const open =
            isOwned && album.albumId
                ? () => openLibraryAlbum(album.albumId as string)
                : () => openAlbumPage(album.mbid);

        return (
            <div className={styles.card} key={album.mbid || `${album.title}-${album.year ?? ''}`}>
                <button
                    className={styles.albumCoverBox}
                    onClick={open}
                    title={isOwned ? `Open ${album.title} in library` : `Open ${album.title}`}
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
                    onClick={open}
                    title={isOwned ? `Open ${album.title} in library` : `Open ${album.title}`}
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
                            disabled={
                                !album.mbid || state?.state === 'pending' || state?.state === 'done'
                            }
                            onClick={() => requestOne(album)}
                            size="xs"
                            variant="subtle"
                        >
                            {state?.state === 'pending'
                                ? 'Requesting…'
                                : state?.state === 'done'
                                  ? 'Requested'
                                  : album.mbid
                                    ? 'Request album'
                                    : 'No MusicBrainz id'}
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
    };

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
                    <span className={styles.mixRowTitle} title={mix.title}>
                        {mix.title}
                    </span>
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
                        <Badge variant="default">In library</Badge>
                    ) : state === 'running' ? (
                        <span className={styles.requestNote}>Downloading…</span>
                    ) : (
                        <>
                            <Button
                                disabled={!mix.id}
                                onClick={() => downloadMix(mix)}
                                size="xs"
                                variant="subtle"
                            >
                                {state === 'error' ? 'Retry' : 'Download'}
                            </Button>
                            {mix.url ? (
                                <a
                                    className={styles.mixRowMeta}
                                    href={mix.url}
                                    rel="noreferrer"
                                    target="_blank"
                                >
                                    Open
                                </a>
                            ) : null}
                        </>
                    )}
                    {state === 'error' && job?.message ? (
                        <span className={styles.requestError}>{job.message}</span>
                    ) : null}
                </span>
            </div>
        );
    };

    return (
        <>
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
                                <button
                                    className={styles.tagButton}
                                    key={tag}
                                    onClick={() => openTag(tag)}
                                    title={`Explore ${tag}`}
                                    type="button"
                                >
                                    {tag}
                                </button>
                            ))}
                        </div>
                    ) : null}
                    <div className={styles.detailActions}>
                        {libraryAudioId ? (
                            <Button
                                onClick={() => openLibraryArtist(libraryAudioId as string)}
                                size="sm"
                                variant="filled"
                            >
                                Open in library
                            </Button>
                        ) : null}
                        <Button
                            disabled={
                                !artistMbid || bulk.state === 'pending' || bulk.state === 'done'
                            }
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
                                    bulk.state === 'error'
                                        ? styles.requestError
                                        : styles.requestNote
                                }
                            >
                                {bulk.message}
                            </span>
                        ) : null}
                    </div>
                    {links.length > 0 ? (
                        <div className={styles.chipRow}>
                            {links.map((link) => (
                                <a
                                    className={styles.chip}
                                    href={link.url}
                                    key={`${link.type}-${link.url}`}
                                    rel="noreferrer"
                                    target="_blank"
                                    title={link.url}
                                >
                                    {linkLabel(link.type)}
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
                            {ownedAlbums.length} of {discography.length} albums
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
                            {sourceLabel} · {missingAlbums.length} of {discography.length}
                        </span>
                    </div>
                    {discography.length === 0 ? (
                        data?.discographyError ? null : (
                            <div className={styles.empty}>
                                {sourceLabel} lists no studio albums for this artist.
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
                                const songKey = `${index}-${song.title}`;
                                const state = songs[songKey];
                                const pending = state?.state === 'pending';
                                const done = state?.state === 'success';
                                const albumMbid = song.album
                                    ? albumMbidByTitle.get(normKey(song.album)) || ''
                                    : '';

                                return (
                                    <div className={styles.songRowStatic} key={songKey}>
                                        <div className={styles.songCols}>
                                            {albumMbid ? (
                                                <button
                                                    className={`${styles.songName} ${styles.textLink}`}
                                                    onClick={() => openAlbumPage(albumMbid)}
                                                    title={`Open ${song.album || song.title}`}
                                                    type="button"
                                                >
                                                    {song.title}
                                                </button>
                                            ) : (
                                                <span
                                                    className={styles.songName}
                                                    title={song.title}
                                                >
                                                    {song.title}
                                                </span>
                                            )}
                                            <span className={styles.songMeta}>
                                                {song.artist ? (
                                                    <button
                                                        className={`${styles.textLink} ${styles.metaLink}`}
                                                        onClick={() =>
                                                            openArtistByName(song.artist as string)
                                                        }
                                                        title={`Open ${song.artist}`}
                                                        type="button"
                                                    >
                                                        {song.artist}
                                                    </button>
                                                ) : null}
                                                {song.artist && song.album ? ' · ' : ''}
                                                {song.album && albumMbid ? (
                                                    <button
                                                        className={`${styles.textLink} ${styles.metaLink}`}
                                                        onClick={() => openAlbumPage(albumMbid)}
                                                        title={`Open ${song.album}`}
                                                        type="button"
                                                    >
                                                        {song.album}
                                                    </button>
                                                ) : (
                                                    song.album || ''
                                                )}
                                            </span>
                                        </div>
                                        <PreviewButton
                                            lazy={
                                                target
                                                    ? song.owned && song.songId
                                                        ? () =>
                                                              fetchLibPreview(
                                                                  target,
                                                                  song.songId as string,
                                                              )
                                                        : song.deezerId
                                                          ? () =>
                                                                fetchFreshPreview(
                                                                    target,
                                                                    song.deezerId as string,
                                                                )
                                                          : song.songId
                                                            ? () =>
                                                                  fetchLibPreview(
                                                                      target,
                                                                      song.songId as string,
                                                                  )
                                                            : undefined
                                                    : undefined
                                            }
                                            maxSeconds={song.owned && song.songId ? 30 : undefined}
                                            title={song.title}
                                            url={song.preview}
                                        />
                                        {song.owned ? (
                                            <LibraryPlayButton
                                                serverId={serverId}
                                                songId={song.songId}
                                                title={song.title}
                                            />
                                        ) : (
                                            <>
                                                <Button
                                                    disabled={pending || done}
                                                    onClick={() => fetchSong(songKey, song.title)}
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

            {singles.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Singles &amp; EPs</span>
                        <span className={styles.source}>
                            {sidSingles} singles · {sidEps} EPs · {singlesOwned} in your library
                        </span>
                        {singles.length > 12 ? (
                            <div className={styles.mixActions}>
                                <Button
                                    onClick={() => setShowAllSingles((v) => !v)}
                                    size="xs"
                                    variant="subtle"
                                >
                                    {showAllSingles ? 'Show less' : `Show all (${singles.length})`}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                    <div className={styles.songList}>
                        {singlesShown.map((single) => {
                            const rowKey = single.mbid || `${single.title}-${single.year ?? ''}`;
                            const state = albums[single.mbid];
                            const open =
                                single.owned && single.albumId
                                    ? () => openLibraryAlbum(single.albumId as string)
                                    : () => openAlbumPage(single.mbid);
                            const isEp = (single.type || '').toLowerCase() === 'ep';

                            return (
                                <div className={styles.songRowStatic} key={rowKey}>
                                    <div className={styles.songCols}>
                                        <button
                                            className={`${styles.songName} ${styles.textLink}`}
                                            onClick={open}
                                            title={`Open ${single.title}`}
                                            type="button"
                                        >
                                            {single.title}
                                        </button>
                                        <span className={styles.songMeta}>
                                            {[single.year, isEp ? 'EP' : 'Single']
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </span>
                                    </div>
                                    {single.owned ? (
                                        <Badge variant="default">In library</Badge>
                                    ) : (
                                        <>
                                            <Button
                                                disabled={
                                                    !single.mbid ||
                                                    state?.state === 'pending' ||
                                                    state?.state === 'done'
                                                }
                                                onClick={() => requestOne(single)}
                                                size="xs"
                                                variant="subtle"
                                            >
                                                {state?.state === 'pending'
                                                    ? 'Requesting…'
                                                    : state?.state === 'done'
                                                      ? 'Requested'
                                                      : single.mbid
                                                        ? 'Request'
                                                        : 'No MusicBrainz id'}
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
                                        </>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            ) : null}

            <section className={`${styles.section} ${styles.mixSection}`}>
                <div className={styles.sectionTitle}>
                    <span>DJ sets</span>
                    <span className={styles.source}>
                        {libraryMixes.length > 0
                            ? `${libraryMixes.length} in your library`
                            : 'nothing in the library yet'}
                        {' · '}
                        {mixSource === 'youtube'
                            ? 'YouTube search via mixlane'
                            : mixSource === 'mixcloud'
                              ? 'Mixcloud search'
                              : 'SoundCloud search via yt-dlp'}
                    </span>
                    <div className={styles.mixActions}>
                        {(['youtube', 'mixcloud', 'soundcloud'] as const).map((src) => (
                            <button
                                className={mixSource === src ? styles.chipActive : styles.chip}
                                key={src}
                                onClick={() => {
                                    setMixSource(src);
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

                {libraryMixes.length > 0 ? (
                    <div className={styles.mixList}>
                        {libraryMixes.map((m) => (
                            <div className={styles.mixRow} key={m.albumId || m.name}>
                                <div className={styles.mixRowCols}>
                                    <span className={styles.mixRowTitle} title={m.name}>
                                        {m.name}
                                    </span>
                                    <span className={styles.mixRowMeta}>
                                        {[
                                            m.year,
                                            formatDur(m.durationSec),
                                            `${m.songCount ?? 0} track${(m.songCount ?? 0) === 1 ? '' : 's'}`,
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </span>
                                </div>
                                <span className={styles.mixRowSlot}>
                                    <Badge variant="default">In library</Badge>
                                    <Button
                                        onClick={() =>
                                            navigate(
                                                generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                                                    albumId: m.albumId as string,
                                                }),
                                            )
                                        }
                                        size="xs"
                                        variant="subtle"
                                    >
                                        Open
                                    </Button>
                                </span>
                            </div>
                        ))}
                    </div>
                ) : null}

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
            </section>
        </>
    );
};

const formatDur = (sec?: number): string => {
    if (!sec || sec <= 0) {
        return '';
    }
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);

    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${m}:${String(s).padStart(2, '0')}`;
};

export default ArtistCatalogueView;
