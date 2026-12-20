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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate, useSearchParams } from 'react-router';

import styles from './discover.module.css';

import {
    artistImageUrl,
    type BridgeTarget,
    type DiscoverArtistRow,
    type DiscoverMode,
    fetchDiscover,
    fetchSimilarSongs,
    fetchTopSongs,
    loadBridgeTarget,
    requestArtist,
    searchArtists,
} from '/@/renderer/features/ndlb/bridge';
import { FreshDiscoveriesTab, RecentAddedTab } from '/@/renderer/features/ndlb/discover-tabs';
import { type RemixTarget, RemixWindow } from '/@/renderer/features/ndlb/remix-window';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { useDebounced } from '/@/renderer/features/ndlb/use-debounced';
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
    // DISCOVER (this seed) | NEW & FRESH | LATEST (my recent library additions). The tab lives in
    // the URL (?tab=fresh / ?tab=latest) so that opening an album and pressing Back lands on the
    // tab you left, not on plain Discover.
    const [searchParams, setSearchParams] = useSearchParams();
    const tabParam = searchParams.get('tab');
    const tab: 'discover' | 'fresh' | 'latest' =
        tabParam === 'fresh' || tabParam === 'latest' ? tabParam : 'discover';
    const setTab = useCallback(
        (next: 'discover' | 'fresh' | 'latest') => {
            const params = new URLSearchParams(searchParams);
            if (next === 'discover') {
                params.delete('tab');
            } else {
                params.set('tab', next);
            }
            setSearchParams(params, { replace: false });
        },
        [searchParams, setSearchParams],
    );
    const [artistTerm, setArtistTerm] = useState('');
    const [mode, setMode] = useState<DiscoverMode>('balanced');
    const [roll, setRoll] = useState(0);
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
    const deferredTerm = useDebounced(artistTerm, 350);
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
    const currentPlayingId =
        currentSong?.albumArtists?.[0]?.id || currentSong?.artists?.[0]?.id || '';
    // The playing song seeds the page ONCE (the first non-empty value it ever has). A seed that
    // followed every track change would yank the page to a different artist mid-browse; the
    // "Seed: playing song" button is the explicit way back to whatever is playing now.
    const playingSeedRef = useRef('');
    if (!playingSeedRef.current) {
        playingSeedRef.current = currentPlayingId;
    }
    // explicit set with no id means "bridge, pick a random artist" (Shuffle): do NOT fall back
    // to the playing song, or Shuffle would look dead whenever something is playing.
    const requestedSeed = explicit ? explicit.id : playingSeedRef.current || undefined;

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

    const [songStates, setSongStates] = useState<Record<string, FetchProgress>>({});
    const songBusy = useRef<Record<string, boolean>>({});
    // a poll loop must stop writing once the page is gone (the lane can take minutes)
    const aliveRef = useRef(true);

    useEffect(() => {
        aliveRef.current = true;

        return () => {
            aliveRef.current = false;
        };
    }, []);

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
                    () => aliveRef.current,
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
    }, [
        discoverReady,
        discoverQuery.data,
        discoverQuery.error,
        discoverQuery.isLoading,
        server?.type,
    ]);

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
            <div className={styles.chipRow}>
                {(
                    [
                        ['discover', 'Discover'],
                        ['fresh', 'New & Fresh'],
                        ['latest', 'Latest'],
                    ] as ['discover' | 'fresh' | 'latest', string][]
                ).map(([key, label]) => (
                    <button
                        className={tab === key ? styles.chipActive : styles.chip}
                        key={key}
                        onClick={() => setTab(key)}
                        title={
                            key === 'discover'
                                ? 'Similar artists and songs for the seed artist'
                                : key === 'fresh'
                                  ? 'Newest artists, albums and tracks the store learned about'
                                  : 'What you added to your library lately'
                        }
                        type="button"
                    >
                        {label}
                    </button>
                ))}
            </div>

            {tab === 'fresh' ? (
                <FreshDiscoveriesTab target={target} />
            ) : tab === 'latest' ? (
                <RecentAddedTab serverId={serverId} target={target} />
            ) : (
                <>
                    <div className={styles.header}>
                        <div className={styles.heading}>
                            <span className={styles.title}>Discover</span>
                            <span className={styles.seed}>Seed: {seedLabel}</span>
                        </div>
                        <div className={styles.headerActions}>
                            {currentPlayingId && currentPlayingId !== requestedSeed ? (
                                <Button
                                    onClick={() =>
                                        setExplicit({
                                            id: currentPlayingId,
                                            nonce: (explicit?.nonce ?? 0) + 1,
                                        })
                                    }
                                    size="sm"
                                    title="Seed Discover with the song playing right now"
                                    variant="subtle"
                                >
                                    Seed: playing song
                                </Button>
                            ) : null}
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
                            {(['conservative', 'balanced', 'adventurous'] as DiscoverMode[]).map(
                                (m) => (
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
                                ),
                            )}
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
                                                            {row.albumCount
                                                                ? ` (${row.albumCount})`
                                                                : ''}
                                                        </Badge>
                                                    </span>
                                                ) : null}
                                            </div>
                                            {reasonOf(row) ? (
                                                <div className={styles.comment}>
                                                    {reasonOf(row)}
                                                </div>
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
                            <div className={styles.empty}>
                                No similar artists returned for this seed.
                            </div>
                        )}
                    </section>

                    <div className={styles.twoCol}>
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
                                                onRemix={(artist, title) =>
                                                    setRemixTarget({ artist, title })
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
                                    {similarSongsQuery.data?.via
                                        ? ` · ${similarSongsQuery.data.via}`
                                        : ''}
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
                                                    fetchSimilarSong(
                                                        key,
                                                        row.artist || '',
                                                        row.title,
                                                    )
                                                }
                                                onOpenArtist={openArtistName}
                                                onRemix={(artist, title) =>
                                                    setRemixTarget({ artist, title })
                                                }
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
                    </div>
                </>
            )}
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

export default DiscoverPage;
