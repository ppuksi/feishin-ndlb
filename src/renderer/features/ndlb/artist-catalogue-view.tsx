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

import { albumQueries } from '/@/renderer/features/albums/api/album-api';
import {
    bridgeCoverUrl,
    type BridgeTarget,
    type DiscoverAlbum,
    fetchAlbumDetail,
    fetchArtistById,
    fetchArtistDetail,
    fetchGigs,
    fetchNamePreview,
    fetchTopSongs,
    loadBridgeTarget,
    loadGigsBase,
    requestArtist,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import { DjSetsSection } from '/@/renderer/features/ndlb/dj-sets-section';
import { FetchButton } from '/@/renderer/features/ndlb/fetch-button';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import {
    RemixRButton,
    type RemixTarget,
    RemixWindow,
} from '/@/renderer/features/ndlb/remix-window';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { queryClient } from '/@/renderer/lib/react-query';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { AlbumListSort, ServerType, SortOrder } from '/@/shared/types/domain-types';

type RowState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };

const TOP_SONGS_LIMIT = 20;
/** "Singles & EPs" first page: 20 rows; Show all keeps the box height and scrolls. */
const SINGLES_PAGE = 20;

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

/** How far ahead the artist page looks for gigs (days). */
const GIG_LOOKAHEAD_DAYS = 365;

const gigDayLabel = (iso?: string): string => {
    const d = new Date(iso || '');

    return Number.isNaN(d.getTime())
        ? ''
        : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

const gigYearLabel = (iso?: string): string => {
    const d = new Date(iso || '');

    return Number.isNaN(d.getTime()) ? '' : String(d.getFullYear());
};

/**
 * Upcoming gigs for the artist, from the optional gigs service (the same one the Gigs page and the
 * DJ Sets page festival lookup use). Renders nothing when no gigs base is configured or the artist
 * has no upcoming events within a year. Row classes are the Gigs page's own (gigRow/gigDate/
 * gigBody/gigTitle/gigMeta) so the two surfaces look the same.
 */
const UpcomingGigs = ({ artistName }: { artistName: string }) => {
    const navigate = useNavigate();
    const [base, setBase] = useState<string | undefined>(undefined);

    useEffect(() => {
        let cancelled = false;

        loadGigsBase().then((resolved) => {
            if (!cancelled) {
                setBase(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, []);

    const [now] = useState(() => Date.now());
    const from = new Date(now).toISOString().slice(0, 10);
    const to = new Date(now + GIG_LOOKAHEAD_DAYS * 86400000).toISOString().slice(0, 10);

    const gigsQuery = useQuery({
        enabled: !!base && artistName.trim().length > 1,
        queryFn: ({ signal }) =>
            fetchGigs(
                base as string,
                { from, limit: 6, q: artistName, sort: 'date', to },
                { signal },
            ),
        queryKey: ['ndlb', 'artist-gigs', base, artistName],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const events = gigsQuery.data?.events ?? [];

    if (!base || events.length === 0) {
        return null;
    }

    return (
        <section className={styles.section}>
            <div className={styles.sectionTitle}>
                <span>Upcoming gigs</span>
                <span className={styles.source}>
                    {gigsQuery.data?.total ?? events.length} in the next year
                </span>
                <Button
                    onClick={() => navigate(`${AppRoute.GIGS}?q=${encodeURIComponent(artistName)}`)}
                    size="xs"
                    title={`Open the Gigs & Festivals page filtered to ${artistName}`}
                    variant="subtle"
                >
                    All gigs
                </Button>
            </div>
            <div className={styles.gigList}>
                {events.map((ev) => {
                    const url = ev.links?.event || ev.links?.site || '';
                    const where = [ev.venue?.name, ev.venue?.city].filter(Boolean).join(', ');

                    return (
                        <div className={styles.gigRow} key={ev.id} title={ev.title}>
                            <span className={styles.gigDate}>
                                <span className={styles.gigDay}>{gigDayLabel(ev.start)}</span>
                                <span className={styles.gigTime}>{gigYearLabel(ev.start)}</span>
                            </span>
                            <span className={styles.gigBody}>
                                {url ? (
                                    <a
                                        className={styles.gigTitle}
                                        href={url}
                                        rel="noreferrer"
                                        style={{ color: 'inherit', textDecoration: 'none' }}
                                        target="_blank"
                                    >
                                        {ev.title}
                                    </a>
                                ) : (
                                    <span className={styles.gigTitle}>{ev.title}</span>
                                )}
                                {where ? <span className={styles.gigMeta}>{where}</span> : null}
                            </span>
                        </div>
                    );
                })}
            </div>
        </section>
    );
};

const ArtistCatalogueView = ({ artistId, mbid }: ArtistCatalogueViewProps) => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [bulk, setBulk] = useState<RowState>({ state: 'idle' });
    const [albums, setAlbums] = useState<Record<string, RowState>>({});
    const [refreshTick, setRefreshTick] = useState(0);
    const [showAllSingles, setShowAllSingles] = useState(false);
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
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

    const key = artistId || mbid || '';

    useEffect(() => {
        setBulk({ state: 'idle' });
        setAlbums({});
        setShowAllSingles(false);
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
        // the bridge answers a cold artist from MusicBrainz in the background (pending: true):
        // poll until the discography lands instead of blocking the page on MusicBrainz
        refetchInterval: (query) =>
            (query.state.data as undefined | { pending?: boolean })?.pending ? 2500 : false,
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = detailQuery.data;
    const pendingFetch = Boolean((data as undefined | { pending?: boolean })?.pending);
    const artist = pendingFetch ? undefined : data?.artist;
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

    // Background warm-up of the album details as soon as the discography lands (owner ask):
    // the missing albums first, then the singles of the page (all of them once Show all is on),
    // one request at a time with a small gap so the bridge's MusicBrainz queue stays polite.
    // Same query key the album page reads (['ndlb','album', base, mbid, 0]) — opening any album
    // then paints instantly instead of waiting for MusicBrainz.
    const prefetchKey = useMemo(() => {
        if (!data || !target?.baseUrl) {
            return '';
        }
        const missing = (data.discography ?? [])
            .filter((a) => !a.owned && a.mbid)
            .map((a) => a.mbid);
        const singleList = data.singles ?? [];
        const shown = showAllSingles ? singleList : singleList.slice(0, SINGLES_PAGE);
        const mbids = [...missing, ...shown.filter((a) => a.mbid).map((a) => a.mbid)];

        return mbids.length ? [target.baseUrl, ...mbids].join('|') : '';
    }, [data, showAllSingles, target?.baseUrl]);

    useEffect(() => {
        if (!prefetchKey || !target) {
            return;
        }
        const [base, ...mbids] = prefetchKey.split('|');
        let cancelled = false;

        const run = async () => {
            for (const mbid of mbids) {
                if (cancelled) {
                    return;
                }
                const key = ['ndlb', 'album', base, mbid, 0];
                if (queryClient.getQueryData(key)) {
                    continue;
                }
                try {
                    await queryClient.prefetchQuery({
                        queryFn: ({ signal }) => fetchAlbumDetail(target, mbid, { signal }),
                        queryKey: key,
                        staleTime: 5 * 60 * 1000,
                    });
                } catch {
                    /* a warm-up failure is never a user-visible error */
                }
                if (cancelled) {
                    return;
                }
                await new Promise((resolve) => window.setTimeout(resolve, 200));
            }
        };

        void run();

        return () => {
            cancelled = true;
        };
    }, [prefetchKey, target]);

    // Unresolved library credit (no MusicBrainz match): show what the library holds for it
    // instead of a dead-end message.
    const unresolvedCredit = artistId
        ? (detailQuery.data as undefined | { resolved?: boolean })?.resolved === false
        : false;
    const creditAlbumsQuery = useQuery({
        enabled: unresolvedCredit && !!serverId && !!artistId,
        ...albumQueries.list({
            query: {
                artistIds: [artistId as string],
                limit: -1,
                sortBy: AlbumListSort.RELEASE_DATE,
                sortOrder: SortOrder.DESC,
                startIndex: 0,
            },
            serverId,
        }),
    });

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

    // The bridge could not name this library artist: show what the library holds for it, our
    // own name search, and any MusicBrainz candidates — never a dead-end "lists no artist".
    if (artistId && resolvedFlag === false) {
        const libraryName = (data as { libraryName?: string })?.libraryName || '';
        const creditAlbums = (creditAlbumsQuery.data?.items ?? []) as {
            id: string;
            name: string;
            songCount?: number;
            year?: number | string;
        }[];
        // No MusicBrainz match: the bridge fills the catalogue from Deezer and the bio from
        // Wikipedia, so this page still shows the artist's releases instead of a dead end.
        const fallbackBio = (artist?.bio || '').trim();
        const fallbackRows = [...(data?.discography ?? []), ...(data?.singles ?? [])];
        const fallbackSource = data?.discographySource === 'deezer' ? 'via Deezer + Wikipedia' : '';

        return (
            <div className={styles.page}>
                <div className={styles.title}>{libraryName}</div>
                <div className={styles.info}>
                    MusicBrainz has no artist match for this library credit
                    {fallbackRows.length > 0 || fallbackBio
                        ? ' - the releases and bio below come from Deezer and Wikipedia.'
                        : ' and Deezer lists no releases for it either.'}
                    {creditAlbums.length > 0
                        ? ` The library holds ${creditAlbums.length} release${
                              creditAlbums.length === 1 ? '' : 's'
                          } under this name.`
                        : ''}
                </div>
                <div className={styles.detailActions}>
                    <Button
                        onClick={() => openArtistByName(libraryName)}
                        size="sm"
                        variant="filled"
                    >
                        Search Discover
                    </Button>
                </div>
                {fallbackBio ? <p className={styles.bio}>{fallbackBio}</p> : null}
                {fallbackRows.length > 0 ? (
                    <section className={styles.section}>
                        <div className={styles.sectionTitle}>
                            <span>Catalogue</span>
                            <span className={styles.source}>
                                {fallbackSource ||
                                    `${fallbackRows.length} release${
                                        fallbackRows.length === 1 ? '' : 's'
                                    }`}
                            </span>
                        </div>
                        <div className={styles.mixList}>
                            {fallbackRows.map((album) => (
                                <div
                                    className={`${styles.mixRow} ${styles.plainRow}`}
                                    key={`${album.title}-${album.year ?? ''}-${album.type ?? ''}`}
                                >
                                    <span className={styles.mixRowCols}>
                                        <span className={styles.mixRowTitle}>{album.title}</span>
                                        <span className={styles.mixRowMeta}>
                                            {[
                                                album.year,
                                                album.type && album.type !== 'album'
                                                    ? album.type
                                                    : 'album',
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </span>
                                    </span>
                                </div>
                            ))}
                        </div>
                    </section>
                ) : null}
                {creditAlbums.length > 0 ? (
                    <section className={styles.section}>
                        <div className={styles.sectionTitle}>
                            <span>In your library</span>
                            <span className={styles.source}>{creditAlbums.length}</span>
                        </div>
                        <div className={styles.mixList}>
                            {creditAlbums.map((album) => (
                                <button
                                    className={`${styles.mixRow} ${styles.plainRow}`}
                                    key={album.id}
                                    onClick={() => openLibraryAlbum(album.id)}
                                    title={`Open ${album.name}`}
                                    type="button"
                                >
                                    <span className={styles.mixRowCols}>
                                        <span className={styles.mixRowTitle}>{album.name}</span>
                                        <span className={styles.mixRowMeta}>
                                            {[
                                                album.year,
                                                album.songCount
                                                    ? `${album.songCount} track${
                                                          album.songCount === 1 ? '' : 's'
                                                      }`
                                                    : '',
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    </section>
                ) : null}
                {candidates && candidates.length > 0 ? (
                    <section className={styles.section}>
                        <div className={styles.sectionTitle}>
                            <span>Candidates</span>
                            <span className={styles.source}>MusicBrainz name search</span>
                        </div>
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
                    </section>
                ) : null}
            </div>
        );
    }

    if (!artist) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    {pendingFetch ? (
                        <>
                            <Spinner container size={18} /> Loading the discography…
                        </>
                    ) : (
                        'No data for this artist.'
                    )}
                </div>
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
    const singlesShown = showAllSingles ? singles : singles.slice(0, SINGLES_PAGE);
    const sidEps = singles.filter((x) => (x.type || '').toLowerCase() === 'ep').length;
    const sidSingles = singles.length - sidEps;
    const singlesOwned = singles.filter((x) => x.owned).length;

    const links = (artist.links ?? [])
        .filter((l) => l.url && l.type.toLowerCase() !== 'image')
        .sort((a, b) => linkRank(a.type) - linkRank(b.type));

    const renderAlbumCard = (album: DiscoverAlbum, isOwned: boolean) => {
        const state = albums[album.mbid];
        const cover =
            bridgeCoverUrl(
                target,
                { artist: artistName, mbid: album.mbid, title: album.title },
                250,
            ) || album.cover;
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
                    {cover ? (
                        <img
                            alt={album.title}
                            className={styles.albumCover}
                            onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                            src={cover}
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
                    // the same standard as the DJ set rows: an owned release gets the golden
                    // play (plays the library album), the badge is only for an id we cannot use
                    album.albumId && serverId ? (
                        <div className={styles.cardBottom}>
                            <LibraryAlbumPlayButton
                                albumId={album.albumId}
                                serverId={serverId}
                                title={album.title}
                            />
                        </div>
                    ) : (
                        <Badge variant="default">In library</Badge>
                    )
                ) : (
                    <div className={styles.cardBottom}>
                        {album.mbid ? (
                            <FetchButton
                                busy={state?.state === 'pending'}
                                done={state?.state === 'done'}
                                hint={
                                    state?.state === 'pending'
                                        ? 'Requesting…'
                                        : state?.state === 'done'
                                          ? `Requested ${album.title}`
                                          : `Request ${album.title}`
                                }
                                onClick={() => requestOne(album)}
                            />
                        ) : (
                            <span className={styles.requestNote}>no MusicBrainz id</span>
                        )}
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
                        <FetchButton
                            busy={bulk.state === 'pending'}
                            disabled={!artistMbid}
                            done={bulk.state === 'done'}
                            hint={
                                bulk.state === 'pending'
                                    ? 'Requesting studio albums…'
                                    : bulk.state === 'done'
                                      ? 'Studio albums requested'
                                      : 'Request studio albums'
                            }
                            onClick={requestAll}
                        />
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

            <UpcomingGigs artistName={artistName} />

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
                            {missingAlbums.length} of {discography.length}
                        </span>
                    </div>
                    {discography.length === 0 ? (
                        data?.discographyError ? null : (
                            <div className={styles.empty}>
                                No studio albums found for this artist.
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
                                const albumMbid = song.album
                                    ? albumMbidByTitle.get(normKey(song.album)) || ''
                                    : '';

                                return (
                                    <TrackRow
                                        albumMbid={albumMbid || undefined}
                                        fetchArtist={artistName || song.artist || ''}
                                        key={songKey}
                                        onOpenAlbum={openAlbumPage}
                                        onOpenArtist={openArtistByName}
                                        onRemix={(artist, title) =>
                                            setRemixTarget({
                                                artist: artist || artistName,
                                                title,
                                            })
                                        }
                                        row={{
                                            album: song.album,
                                            artist: song.artist,
                                            cover: song.cover,
                                            deezerId: song.deezerId,
                                            durationMs: song.durationMs,
                                            owned: song.owned,
                                            preview: song.preview,
                                            songId: song.songId,
                                            title: song.title,
                                        }}
                                        serverId={serverId}
                                        target={target}
                                    />
                                );
                            })}
                        </div>
                    )}
                </section>
            </div>

            <div className={styles.duoColumns}>
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Singles &amp; EPs</span>
                        <span className={styles.source}>
                            {sidSingles} singles · {sidEps} EPs · {singlesOwned} in your library
                        </span>
                        {singles.length > SINGLES_PAGE ? (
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
                    {singles.length === 0 ? (
                        <div className={styles.empty}>
                            No singles or EPs listed for this artist.
                        </div>
                    ) : (
                        <div className={showAllSingles ? styles.singlesScroll : styles.songList}>
                            {singlesShown.map((single) => {
                                const rowKey =
                                    single.mbid || `${single.title}-${single.year ?? ''}`;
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
                                        {target ? (
                                            <PreviewButton
                                                lazy={() =>
                                                    fetchNamePreview(
                                                        target,
                                                        artistName,
                                                        single.title,
                                                    )
                                                }
                                                maxSeconds={30}
                                                title={single.title}
                                            />
                                        ) : null}
                                        <RemixRButton
                                            onOpen={() =>
                                                setRemixTarget({
                                                    artist: artistName,
                                                    title: single.title,
                                                })
                                            }
                                            title={single.title}
                                        />
                                        {single.owned ? (
                                            single.albumId && serverId ? (
                                                <LibraryAlbumPlayButton
                                                    albumId={single.albumId}
                                                    serverId={serverId}
                                                    title={single.title}
                                                />
                                            ) : (
                                                <Badge variant="default">In library</Badge>
                                            )
                                        ) : single.mbid ? (
                                            <>
                                                <FetchButton
                                                    busy={state?.state === 'pending'}
                                                    done={state?.state === 'done'}
                                                    hint={
                                                        state?.state === 'pending'
                                                            ? 'Requesting…'
                                                            : state?.state === 'done'
                                                              ? `Requested ${single.title}`
                                                              : `Request ${single.title}`
                                                    }
                                                    onClick={() => requestOne(single)}
                                                />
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
                                        ) : (
                                            <span className={styles.requestNote}>
                                                no MusicBrainz id
                                            </span>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                <DjSetsSection artistName={artistName} />
            </div>

            {remixTarget ? (
                <RemixWindow
                    artist={remixTarget.artist}
                    onClose={() => setRemixTarget(null)}
                    title={remixTarget.title}
                />
            ) : null}
        </>
    );
};

export default ArtistCatalogueView;
