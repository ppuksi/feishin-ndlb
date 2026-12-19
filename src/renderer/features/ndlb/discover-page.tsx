/**
 * Discover tab.
 *
 * Two similarity sources, both server-side and cached:
 *  1. ListenBrainz Labs (via the navidrome-lidarr-bridge `GET /discover`): similar artists by
 *     MusicBrainz id, mapped onto what the library owns. Owned rows open the artist page;
 *     rows we do not own carry a Request button (POST /request-artist: add to Lidarr, monitor
 *     and search its missing studio albums). The bridge caches the rows for 7 days with
 *     stale-while-revalidate, so this page never waits on the provider after the first call.
 *  2. Navidrome's own similarity (Subsonic getArtistInfo2 / getSimilarSongs2 / getTopSongs):
 *     similar artists in the library, top songs, and similar songs for the seed song.
 *
 * Seed: an explicit artist (or the currently playing song's artist), otherwise the bridge
 * picks a random owned artist. "Shuffle" asks for a new random seed.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import { artistsQueries } from '/@/renderer/features/artists/api/artists-api';
import {
    artistImageUrl,
    type BridgeTarget,
    type DiscoverArtistRow,
    type DiscoverMode,
    fetchDiscover,
    fetchLatest,
    fetchSimilarSongs,
    fetchTopSongs,
    loadBridgeTarget,
    requestArtist,
    searchArtists,
} from '/@/renderer/features/ndlb/bridge';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer, usePlayerSong } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { ServerType } from '/@/shared/types/domain-types';

type RequestState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };

const DiscoverPage = () => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;
    const currentSong = usePlayerSong();

    // undefined = config not resolved yet, null = no bridge configured
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    // explicit: an artist id chosen for this seed, or undefined for "bridge picks a random one"
    const [explicit, setExplicit] = useState<null | { id?: string; nonce: number }>(null);
    const [requests, setRequests] = useState<Record<string, RequestState>>({});
    const [artistTerm, setArtistTerm] = useState('');
    const [mode, setMode] = useState<DiscoverMode>('balanced');
    const [roll, setRoll] = useState(0);
    const deferredTerm = useDeferredValue(artistTerm);
    const term = deferredTerm.trim();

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

    const nonce = explicit?.nonce ?? 0;
    // explicit set with no id means "bridge, pick a random artist" (Shuffle): do NOT fall back
    // to the playing song, or Shuffle would look dead whenever something is playing.
    const requestedSeed = explicit
        ? explicit.id
        : currentSong?.albumArtists?.[0]?.id || currentSong?.artists?.[0]?.id;

    const pendingSince = useRef<null | number>(null);

    const discoverQuery = useQuery({
        enabled: target !== null && target !== undefined && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) =>
            fetchDiscover(target as BridgeTarget, requestedSeed || undefined, {
                mode,
                nonce: roll,
                signal,
            }),
        queryKey: [
            'ndlb',
            'discover',
            target?.baseUrl,
            requestedSeed ?? 'random',
            nonce,
            mode,
            roll,
        ],
        // "The explore engine is warming up": musicdb fetches the whole graph on first sight.
        // Poll a few times instead of leaving the page dead until the user hits Reshuffle.
        refetchInterval: (query) => {
            const pending = Boolean(query.state.data?.pending);
            if (!pending) {
                pendingSince.current = null;

                return false;
            }
            if (pendingSince.current === null) {
                pendingSince.current = Date.now();
            }

            return Date.now() - pendingSince.current < 75000 ? 4000 : false;
        },
        retry: 1,
        staleTime: 60000,
    });

    // Find an artist by name: lands on the Discover artist page (albums, top songs, remixes, DJ
    // sets). Works for artists the library does not hold at all.
    const artistLookupQuery = useQuery({
        enabled: !!target && term.length >= 2 && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => searchArtists(target as BridgeTarget, term, 6, { signal }),
        queryKey: ['ndlb', 'discover-artist-lookup', target?.baseUrl, term],
        retry: 0,
        staleTime: 10 * 60 * 1000,
    });

    const seedId = discoverQuery.data?.artist?.id || requestedSeed;
    const seedName = discoverQuery.data?.artist?.name;

    const infoQuery = useQuery({
        ...artistsQueries.albumArtistInfo({
            query: { id: seedId as string, limit: 12 },
            serverId: serverId as string,
        }),
        enabled: !!seedId && !!serverId,
    });

    // Top songs come from Deezer through the bridge (owned flags computed against the library),
    // NOT Navidrome getTopSongs: that one can only return songs you already own.
    const topSongsQuery = useQuery({
        enabled: !!target && !!seedName && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) =>
            fetchTopSongs(
                target as BridgeTarget,
                discoverQuery.data?.artist?.mbid || '',
                seedName as string,
                20,
                { signal },
            ),
        queryKey: [
            'ndlb',
            'top-songs',
            target?.baseUrl,
            discoverQuery.data?.artist?.mbid || seedName,
            seedName,
        ],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    // Fresh suggestions, not the library's own shelves: the bridge walks the explore engine's
    // similar artists and returns their Deezer top tracks with the owned ones filtered out.
    const similarSongsQuery = useQuery({
        enabled: !!seedId && !!target && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) =>
            fetchSimilarSongs(target as BridgeTarget, seedId as string, 20, { signal }),
        queryKey: ['ndlb', 'similar-songs', target?.baseUrl, seedId],
        retry: 0,
        staleTime: 10 * 60 * 1000,
    });

    const similarSongs = similarSongsQuery.data?.items ?? [];

    // Bottom strip: what the store learned or saw released most recently (artists, albums, songs).
    const latestQuery = useQuery({
        enabled: !!target && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchLatest(target as BridgeTarget, 12, { signal }),
        queryKey: ['ndlb', 'latest', target?.baseUrl],
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });
    const latestArtists = latestQuery.data?.artists ?? [];
    const latestAlbums = latestQuery.data?.albums ?? [];
    const latestSongs = latestQuery.data?.songs ?? [];

    const [songStates, setSongStates] = useState<Record<string, FetchProgress>>({});
    const songBusy = useRef<Record<string, boolean>>({});

    const fetchSimilarSong = useCallback(
        async (key: string, artist: string, title: string) => {
            if (!target || songBusy.current[key]) {
                return;
            }
            songBusy.current[key] = true;
            try {
                await fetchSingleTrack(
                    target as BridgeTarget,
                    artist,
                    title,
                    (next) => setSongStates((prev) => ({ ...prev, [key]: next })),
                    () => true,
                );
            } finally {
                songBusy.current[key] = false;
            }
        },
        [target],
    );

    const openArtistName = useCallback(
        (artist?: string) => {
            const artistName = (artist || '').trim();
            if (!artistName) {
                return;
            }
            navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(artistName)}`);
        },
        [navigate],
    );
    const topSongs = topSongsQuery.data?.songs ?? [];

    const shuffle = useCallback(() => {
        setExplicit({ id: undefined, nonce: (explicit?.nonce ?? 0) + 1 });
        setRequests({});
    }, [explicit?.nonce]);

    const openArtist = useCallback(
        (artistId: string) => {
            navigate(
                generatePath(AppRoute.LIBRARY_ALBUM_ARTISTS_DETAIL, { albumArtistId: artistId }),
            );
        },
        [navigate],
    );

    const openDetail = useCallback(
        (mbid: string) => {
            navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid }));
        },
        [navigate],
    );

    // A row without a MusicBrainz id (musicdb graph edges carry some name-only artists, e.g.
    // "Sander van doorn") opens the name lookup route instead of being a dead click.
    const openDiscoverArtist = useCallback(
        (row: DiscoverArtistRow) => {
            if (row.mbid) {
                openDetail(row.mbid);
            } else if (row.name) {
                navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(row.name)}`);
            }
        },
        [navigate, openDetail],
    );

    const requestRow = useCallback(
        async (row: DiscoverArtistRow) => {
            if (!target) {
                return;
            }

            setRequests((prev) => ({ ...prev, [row.mbid]: { state: 'pending' } }));

            try {
                const res = await requestArtist(target, row.mbid);
                const count = res.count ?? 0;
                const failed = res.failed?.length ?? 0;
                const skipped = res.skipped?.length ?? 0;

                setRequests((prev) => ({
                    ...prev,
                    [row.mbid]: {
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
                    },
                }));
            } catch (err) {
                setRequests((prev) => ({
                    ...prev,
                    [row.mbid]: {
                        message: err instanceof Error ? err.message : 'Request failed',
                        state: 'error',
                    },
                }));
            }
        },
        [target],
    );

    const bridgeRows = discoverQuery.data?.similar ?? [];
    const navidromeSimilar = infoQuery.data?.similarArtists ?? [];
    const discoverReady = target !== null && target !== undefined;
    const seedLabel = seedName || '…';

    const infoText = useMemo(() => {
        if (server?.type !== ServerType.NAVIDROME) {
            return 'Discover needs a Navidrome server (the bridge runs on the Navidrome host).';
        }

        if (!discoverReady) {
            return 'No bridge configured for Discover.';
        }

        if (discoverQuery.isLoading) {
            return 'Finding similar artists…';
        }

        if (discoverQuery.error) {
            return `Discover lookup failed: ${
                discoverQuery.error instanceof Error ? discoverQuery.error.message : 'unknown'
            }`;
        }

        if (discoverQuery.data?.error) {
            return discoverQuery.data.error;
        }

        if (discoverQuery.data?.pending) {
            return 'The explore engine is fetching this artist’s graph — retrying automatically…';
        }

        return null;
    }, [discoverReady, discoverQuery.data, discoverQuery.error, discoverQuery.isLoading]);

    const pinSeed = (next: DiscoverMode) => {
        setMode(next);
        if (seedId) {
            // keep the same seed while comparing modes
            setExplicit({ id: seedId, nonce: (explicit?.nonce ?? 0) + 1 });
        }
    };

    const reasonOf = (row: DiscoverArtistRow): string => {
        if (typeof row.reason === 'string') {
            return row.reason;
        }
        return row.reason?.text || row.comment || '';
    };

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <span className={styles.title}>Discover</span>
                    <span className={styles.seed}>Seed: {seedLabel}</span>
                </div>
                <div className={styles.headerActions}>
                    <Button
                        disabled={!discoverReady || discoverQuery.isFetching}
                        onClick={shuffle}
                        size="sm"
                        variant="subtle"
                    >
                        Shuffle seed
                    </Button>
                </div>
            </div>

            <div className={styles.artistLookup}>
                <TextInput
                    miw={280}
                    onChange={(e) => setArtistTerm(e.currentTarget.value)}
                    placeholder="Find an artist: albums, top songs, remixes, DJ sets"
                    size="sm"
                    value={artistTerm}
                />
            </div>

            {term.length >= 2 ? (
                <div className={styles.artistLookupList}>
                    {artistLookupQuery.isLoading ? (
                        <span className={styles.source}>Searching MusicBrainz...</span>
                    ) : artistLookupQuery.error ? (
                        <span className={styles.requestError}>
                            Artist lookup failed:{' '}
                            {artistLookupQuery.error instanceof Error
                                ? artistLookupQuery.error.message
                                : 'unknown'}{' '}
                            <Button
                                onClick={() => artistLookupQuery.refetch()}
                                size="xs"
                                variant="subtle"
                            >
                                Retry
                            </Button>
                        </span>
                    ) : (artistLookupQuery.data?.artists ?? []).length === 0 ? (
                        <span className={styles.source}>No artist found for {term}.</span>
                    ) : (
                        (artistLookupQuery.data?.artists ?? []).map((c) => (
                            <button
                                className={styles.lookupRow}
                                key={c.mbid}
                                onClick={() => {
                                    setArtistTerm('');
                                    openDetail(c.mbid);
                                }}
                                type="button"
                            >
                                <span className={styles.songName}>{c.name}</span>
                                <span className={styles.lookupMeta}>
                                    {[c.disambiguation, c.type, c.country]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </span>
                            </button>
                        ))
                    )}
                </div>
            ) : null}

            {infoText ? <div className={styles.info}>{infoText}</div> : null}

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Similar but not obvious</span>
                    <span className={styles.source}>
                        {discoverQuery.data?.source === 'musicdb'
                            ? `via musicdb explore · ${mode}`
                            : 'via ListenBrainz'}
                    </span>
                </div>
                <div className={styles.chipRow}>
                    {(['conservative', 'balanced', 'adventurous'] as DiscoverMode[]).map((m) => (
                        <button
                            className={`${styles.chip} ${m === mode ? styles.chipActive : ''}`}
                            key={m}
                            onClick={() => pinSeed(m)}
                            title={
                                m === 'conservative'
                                    ? 'Close neighbours, library allowed'
                                    : m === 'adventurous'
                                      ? 'Deep cuts, low listener counts, unowned first'
                                      : 'Same ballpark, the obvious top artists cut'
                            }
                            type="button"
                        >
                            {m}
                        </button>
                    ))}
                    <button
                        className={styles.chip}
                        onClick={() => setRoll((n) => n + 1)}
                        title="Another set from the same seed"
                        type="button"
                    >
                        Reshuffle suggestions
                    </button>
                    {discoverQuery.isFetching ? <Spinner size={16} /> : null}
                </div>
                {discoverQuery.isLoading ? (
                    <Spinner container size={22} />
                ) : bridgeRows.length > 0 ? (
                    <div className={styles.grid}>
                        {bridgeRows.map((row) => {
                            const req = requests[row.mbid];

                            return (
                                <div className={styles.card} key={row.mbid || row.name}>
                                    <div className={styles.cardImageBox}>
                                        <img
                                            alt={row.name}
                                            className={styles.cardImage}
                                            onError={(e) => {
                                                (
                                                    e.currentTarget as HTMLImageElement
                                                ).style.display = 'none';
                                            }}
                                            src={artistImageUrl(
                                                (target as BridgeTarget).baseUrl,
                                                row.mbid,
                                                row.name,
                                            )}
                                        />
                                    </div>
                                    <div className={styles.cardTop}>
                                        <button
                                            className={`${styles.cardName} ${styles.clickable}`}
                                            onClick={() => openDiscoverArtist(row)}
                                            title={`Open ${row.name} (bio, discography)`}
                                            type="button"
                                        >
                                            {row.name}
                                        </button>
                                        {row.owned ? (
                                            <span
                                                title={
                                                    row.matchedBy === 'name'
                                                        ? 'Matched by artist name (no MusicBrainz id on the library artist)'
                                                        : 'Matched by MusicBrainz id'
                                                }
                                            >
                                                <Badge variant="default">
                                                    In library
                                                    {row.albumCount ? ` (${row.albumCount})` : ''}
                                                </Badge>
                                            </span>
                                        ) : null}
                                    </div>
                                    {reasonOf(row) ? (
                                        <div className={styles.comment}>{reasonOf(row)}</div>
                                    ) : null}
                                    {row.tier || row.newRelease ? (
                                        <div className={styles.comment}>
                                            {[
                                                row.tier
                                                    ? row.tier === 'deep_cut'
                                                        ? 'deep cut'
                                                        : row.tier
                                                    : '',
                                                row.newRelease ? 'new release' : '',
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </div>
                                    ) : null}
                                    {!row.owned && row.mbid ? (
                                        <div className={styles.cardBottom}>
                                            <Button
                                                disabled={
                                                    req?.state === 'pending' ||
                                                    req?.state === 'done'
                                                }
                                                onClick={() => requestRow(row)}
                                                size="xs"
                                                variant="subtle"
                                            >
                                                {req?.state === 'pending'
                                                    ? 'Requesting…'
                                                    : req?.state === 'done'
                                                      ? 'Done'
                                                      : 'Request'}
                                            </Button>
                                            {req?.message ? (
                                                <span
                                                    className={
                                                        req.state === 'error'
                                                            ? styles.requestError
                                                            : styles.requestNote
                                                    }
                                                >
                                                    {req.message}
                                                </span>
                                            ) : null}
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className={styles.empty}>No similar artists returned for this seed.</div>
                )}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Similar artists in your library</span>
                    <span className={styles.source}>via Navidrome</span>
                </div>
                {infoQuery.isLoading ? (
                    <Spinner container size={22} />
                ) : navidromeSimilar.length > 0 ? (
                    <div className={styles.chipRow}>
                        {navidromeSimilar.map((a) => (
                            <button
                                className={styles.chip}
                                key={a.id}
                                onClick={() => openArtist(a.id)}
                                type="button"
                            >
                                {a.name}
                            </button>
                        ))}
                    </div>
                ) : (
                    <div className={styles.empty}>
                        Navidrome has no similar artists for this seed.
                    </div>
                )}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Top songs</span>
                    <span className={styles.source}>
                        via Deezer
                        {topSongs.length > 0
                            ? ` · ${topSongs.filter((s) => !s.owned).length} to fetch`
                            : ''}
                    </span>
                </div>
                {topSongsQuery.isLoading ? (
                    <Spinner container size={22} />
                ) : topSongsQuery.error ? (
                    <div className={styles.empty}>
                        Top songs lookup failed:{' '}
                        {topSongsQuery.error instanceof Error
                            ? topSongsQuery.error.message
                            : 'unknown'}
                    </div>
                ) : topSongs.length > 0 ? (
                    <div>
                        {topSongs.map((song) => {
                            const key = `top|${song.artist || ''}|${song.title}`;

                            return (
                                <TrackRow
                                    key={key}
                                    onFetch={() =>
                                        fetchSimilarSong(
                                            key,
                                            song.artist || seedName || '',
                                            song.title,
                                        )
                                    }
                                    onOpenArtist={openArtistName}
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
                                    state={songStates[key]}
                                    target={target}
                                />
                            );
                        })}
                    </div>
                ) : (
                    <div className={styles.empty}>No top songs for this seed.</div>
                )}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Similar songs</span>
                    <span className={styles.source}>
                        fresh from neighbouring artists
                        {similarSongsQuery.data?.via ? ` · ${similarSongsQuery.data.via}` : ''}
                    </span>
                </div>
                {similarSongsQuery.isLoading ? (
                    <Spinner container size={22} />
                ) : similarSongs.length > 0 ? (
                    <div>
                        {similarSongs.map((row) => {
                            const key = `${row.artist || ''}|${row.title}`;
                            return (
                                <TrackRow
                                    key={key}
                                    onFetch={() =>
                                        fetchSimilarSong(key, row.artist || '', row.title)
                                    }
                                    onOpenArtist={openArtistName}
                                    row={row}
                                    serverId={serverId}
                                    state={songStates[key]}
                                    target={target}
                                />
                            );
                        })}
                    </div>
                ) : (
                    <div className={styles.empty}>
                        {similarSongsQuery.data?.error
                            ? `Similar songs failed: ${similarSongsQuery.data.error}`
                            : 'No fresh similar songs for this seed (the explore engine may still be fetching it).'}
                    </div>
                )}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Latest discoveries</span>
                    <span className={styles.source}>
                        newest artists · newest albums · newest tracks
                    </span>
                </div>
                {latestQuery.isLoading ? (
                    <Spinner container size={22} />
                ) : latestQuery.error ? (
                    <div className={styles.empty}>
                        Latest discoveries lookup failed:{' '}
                        {latestQuery.error instanceof Error ? latestQuery.error.message : 'unknown'}
                    </div>
                ) : (
                    <>
                        {latestArtists.length > 0 ? (
                            <>
                                <div className={styles.info}>New artists</div>
                                <div className={styles.grid}>
                                    {latestArtists.map((a) => (
                                        <div className={styles.card} key={a.mbid}>
                                            <div className={styles.cardImageBox}>
                                                {a.image ? (
                                                    <img
                                                        alt={a.name}
                                                        className={styles.cardImage}
                                                        loading="lazy"
                                                        onError={(e) => {
                                                            (
                                                                e.currentTarget as HTMLImageElement
                                                            ).style.display = 'none';
                                                        }}
                                                        src={a.image}
                                                    />
                                                ) : null}
                                            </div>
                                            <div className={styles.cardTop}>
                                                <button
                                                    className={`${styles.cardName} ${styles.clickable}`}
                                                    onClick={() => openDetail(a.mbid)}
                                                    title={`Open ${a.name} (bio, discography)`}
                                                    type="button"
                                                >
                                                    {a.name}
                                                </button>
                                                {a.owned ? (
                                                    <Badge variant="default">In library</Badge>
                                                ) : null}
                                            </div>
                                            <div className={styles.comment}>
                                                {[a.country, ...(a.genres || [])]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        ) : null}

                        {latestAlbums.length > 0 ? (
                            <>
                                <div className={styles.info}>New albums</div>
                                <div className={styles.grid}>
                                    {latestAlbums.map((al) => (
                                        <div className={styles.card} key={al.mbid}>
                                            <div className={styles.cardImageBox}>
                                                {al.cover ? (
                                                    <img
                                                        alt={al.title}
                                                        className={styles.cardImage}
                                                        loading="lazy"
                                                        onError={(e) => {
                                                            (
                                                                e.currentTarget as HTMLImageElement
                                                            ).style.display = 'none';
                                                        }}
                                                        src={al.cover}
                                                    />
                                                ) : null}
                                            </div>
                                            <div className={styles.cardTop}>
                                                <button
                                                    className={`${styles.cardName} ${styles.clickable}`}
                                                    onClick={() =>
                                                        navigate(
                                                            generatePath(AppRoute.DISCOVER_ALBUM, {
                                                                rgMbid: al.mbid,
                                                            }),
                                                        )
                                                    }
                                                    title={`Open ${al.title}`}
                                                    type="button"
                                                >
                                                    {al.title}
                                                </button>
                                            </div>
                                            <div className={styles.comment}>
                                                {[al.artist, al.date].filter(Boolean).join(' · ')}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        ) : null}

                        {latestSongs.length > 0 ? (
                            <>
                                <div className={styles.info}>New tracks</div>
                                <div className={styles.songList}>
                                    {latestSongs.map((song) => (
                                        <div
                                            className={styles.songRowStatic}
                                            key={`${song.artist || ''}|${song.title}`}
                                        >
                                            <div className={styles.songCols}>
                                                <span className={styles.songName}>
                                                    {song.title}
                                                </span>
                                                <span className={styles.songMeta}>
                                                    {[song.artist, song.published?.slice(0, 10)]
                                                        .filter(Boolean)
                                                        .join(' · ')}
                                                </span>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        ) : null}
                    </>
                )}
            </section>
        </div>
    );
};

export default DiscoverPage;
