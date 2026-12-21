/**
 * Discover tag page (/discover/tag?tag=...) — a genre dive.
 *
 * A MusicBrainz tag on an artist page ("hard trance", "big room house", "dutch trance") is a
 * button and lands here. What the page shows:
 *  - Top tracks: the genre's chart lane (Deezer / Beatport / Traxsource top list), rendered
 *    with the SAME TrackRow as Discover and Charts: cover, clickable title/artist, golden R,
 *    preview, golden play when owned, Fetch when not;
 *  - Top artists in this genre: tallied from that chart's tracks. NOT the MusicBrainz tag
 *    search: MB tags list "Various Artists", Prince and Queen under "house" (the owner called it
 *    out) — the chart tells who actually makes the genre right now;
 *  - Similar genres (musicdb tag co-occurrence), New in this tag (releases, last 180 days) and
 *    chart movers.
 * An unmapped tag with no hub data says so instead of showing a dead page.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate, useSearchParams } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    type ChartItem,
    fetchCharts,
    fetchGenre,
    fetchGenreHub,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { type RemixTarget, RemixWindow } from '/@/renderer/features/ndlb/remix-window';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

/** MusicBrainz tag (lower case) -> curated chart genre key + its human label. */
const TAG_CHART_ALIASES: Record<string, { genre: string; label: string }> = {
    'big room house': { genre: 'house', label: 'House' },
    'deep house': { genre: 'beatport-house', label: 'Beatport House' },
    'drum and bass': { genre: 'beatport-drum-bass', label: 'Beatport Drum & Bass' },
    'dutch trance': { genre: 'beatport-trance', label: 'Beatport Trance' },
    edm: { genre: 'dance', label: 'Dance' },
    'electro house': { genre: 'electro', label: 'Electro' },
    electronic: { genre: 'electro', label: 'Electro' },
    'happy hardcore': { genre: 'hardcore-com', label: 'Hardstyle.com Hardcore Top 100' },
    hardcore: { genre: 'hardcore-com', label: 'Hardstyle.com Hardcore Top 100' },
    'hard dance': { genre: 'beatport-hard-dance', label: 'Beatport Hard Dance / Hardcore' },
    hardstyle: { genre: 'hardstyle-com', label: 'Hardstyle.com Top 100' },
    'hard techno': { genre: 'beatport-hard-techno', label: 'Beatport Hard Techno' },
    'hard trance': { genre: 'beatport-trance', label: 'Beatport Trance' },
    house: { genre: 'house', label: 'House' },
    'melodic house': { genre: 'beatport-melodic', label: 'Beatport Melodic House & Techno' },
    'progressive trance': { genre: 'trance', label: 'Trance' },
    'psy trance': { genre: 'beatport-psy-trance', label: 'Beatport Psy-Trance' },
    psytrance: { genre: 'beatport-psy-trance', label: 'Beatport Psy-Trance' },
    rawstyle: { genre: 'hardstyle-com', label: 'Hardstyle.com Top 100' },
    'tech house': { genre: 'beatport-tech-house', label: 'Beatport Tech House' },
    techno: { genre: 'beatport-techno', label: 'Beatport Techno' },
    trance: { genre: 'trance', label: 'Trance' },
    'uplifting trance': { genre: 'trance', label: 'Trance' },
    'uptempo hardcore': { genre: 'hardcore-com', label: 'Hardstyle.com Hardcore Top 100' },
    'vocal trance': { genre: 'trance', label: 'Trance' },
};

interface GenreArtist {
    name: string;
    owned: boolean;
    tracks: number;
}

/** Chart source slug -> readable label (the lane names are internal). */
const chartSourceLabel = (source?: string): string => {
    switch (source) {
        case 'beatport':
            return 'Beatport chart';
        case 'beatport-releases':
            return 'Beatport releases';
        case 'deezer-playlist':
            return 'Deezer chart';
        case 'hardstyle-com':
            return 'hardstyle.com chart';
        case 'kworb-spotify':
            return 'Spotify chart (kworb.net)';
        case 'traxsource':
            return 'Traxsource chart';
        default:
            return 'the chart lane';
    }
};

const DiscoverTagPage = () => {
    const [searchParams] = useSearchParams();
    const tag = searchParams.get('tag') || '';
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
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

    const canQuery = !!target && !!tag && server?.type === ServerType.NAVIDROME;

    const query = useQuery({
        enabled: canQuery,
        queryFn: ({ signal }) => fetchGenre(target as BridgeTarget, tag, 5, { signal }),
        queryKey: ['ndlb', 'genre-probe', target?.baseUrl, tag],
        // MusicBrainz tag search is slow: the bridge answers pending and fills in the background
        refetchInterval: (q) =>
            (q.state.data as undefined | { pending?: boolean })?.pending ? 2500 : false,
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const hubQuery = useQuery({
        enabled: canQuery,
        queryFn: ({ signal }) => fetchGenreHub(target as BridgeTarget, tag, { limit: 12, signal }),
        queryKey: ['ndlb', 'genre-hub', target?.baseUrl, tag],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const mapped = TAG_CHART_ALIASES[tag.trim().toLowerCase()];
    const mappedGenre = mapped?.genre || '';

    const chartQuery = useQuery({
        enabled: canQuery && !!mappedGenre,
        queryFn: ({ signal }) => fetchCharts(target as BridgeTarget, mappedGenre, 15, { signal }),
        queryKey: ['ndlb', 'genre-chart', target?.baseUrl, mappedGenre],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const fetchRow = useCallback(
        async (key: string, artist: string, title: string) => {
            if (!target || busy.current[key]) {
                return;
            }
            busy.current[key] = true;
            const generation = (generations.current[key] ?? 0) + 1;
            generations.current[key] = generation;
            const alive = () => generations.current[key] === generation;
            try {
                await fetchSingleTrack(
                    target,
                    artist,
                    title,
                    (next) => {
                        if (alive()) {
                            setRowStates((prev) => ({ ...prev, [key]: next }));
                        }
                    },
                    alive,
                );
            } finally {
                busy.current[key] = false;
            }
        },
        [target],
    );

    const openArtist = useCallback(
        (artist?: string) => {
            const name = (artist || '').trim();
            if (!name) {
                return;
            }
            navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(name)}`);
        },
        [navigate],
    );

    const chartItems: ChartItem[] = useMemo(
        () => chartQuery.data?.items ?? [],
        [chartQuery.data?.items],
    );

    // Who actually makes this genre: tallied from the chart rows (name -> track count + owned).
    const genreArtists = useMemo<GenreArtist[]>(() => {
        const tally = new Map<string, GenreArtist>();
        for (const row of chartItems) {
            const name = (row.artist || '').trim();
            if (!name) {
                continue;
            }
            const keyName = name.toLowerCase();
            const hit = tally.get(keyName);
            if (hit) {
                hit.tracks += 1;
                hit.owned = hit.owned || Boolean(row.owned);
            } else {
                tally.set(keyName, { name, owned: Boolean(row.owned), tracks: 1 });
            }
        }
        return [...tally.values()]
            .sort((a, b) => b.tracks - a.tracks || a.name.localeCompare(b.name))
            .slice(0, 12);
    }, [chartItems]);

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Discover needs a Navidrome server (the bridge runs on the Navidrome host).
                </div>
            </div>
        );
    }

    if (target === undefined) {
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

    const hub = hubQuery.data;
    const hubNew = hub?.new ?? [];
    const hubGenres = hub?.similar_genres ?? [];
    const hubMovers = hub?.hot?.movers ?? [];
    const hasAnything =
        Boolean(mapped) ||
        hubNew.length > 0 ||
        hubGenres.length > 0 ||
        hubMovers.length > 0 ||
        (query.data?.count ?? 0) > 0;

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <div className={styles.title}>{tag}</div>
                    <div className={styles.source}>
                        {mapped
                            ? `genre dive · Top tracks from the ${mapped.label} chart`
                            : 'genre dive'}
                    </div>
                </div>
            </div>

            {mapped ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Top tracks · {mapped.label}</span>
                        <span className={styles.source}>
                            {chartQuery.data?.source
                                ? `via ${chartSourceLabel(chartQuery.data.source)}`
                                : 'via the chart lane'}
                        </span>
                    </div>
                    {chartQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : chartQuery.error || chartQuery.data?.error ? (
                        <div className={styles.info}>
                            Chart lookup failed:{' '}
                            {chartQuery.error instanceof Error
                                ? chartQuery.error.message
                                : chartQuery.data?.error || 'unknown'}
                        </div>
                    ) : chartItems.length === 0 ? (
                        <div className={styles.empty}>No tracks for this chart.</div>
                    ) : (
                        <div className={styles.songList}>
                            {chartItems.map((row) => {
                                const key = `${row.title}|${row.artist}`;

                                return (
                                    <TrackRow
                                        key={key}
                                        onFetch={() => fetchRow(key, row.artist || '', row.title)}
                                        onOpenArtist={openArtist}
                                        onRemix={(artist, title) =>
                                            setRemixTarget({ artist, title })
                                        }
                                        row={row}
                                        serverId={server?.id}
                                        state={rowStates[key]}
                                        target={target}
                                    />
                                );
                            })}
                        </div>
                    )}
                </section>
            ) : null}

            {genreArtists.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Artists in {tag}</span>
                        <span className={styles.source}>from the top tracks above</span>
                    </div>
                    <div className={styles.chipRow}>
                        {genreArtists.map((a) => (
                            <button
                                className={styles.chip}
                                key={a.name}
                                onClick={() => openArtist(a.name)}
                                title={`Open ${a.name}: albums, top songs, remixes and DJ sets`}
                                type="button"
                            >
                                {a.name}
                                {a.tracks > 1 ? ` · ${a.tracks}` : ''}
                                {a.owned ? ' ★' : ''}
                            </button>
                        ))}
                    </div>
                </section>
            ) : null}

            {hubGenres.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Similar genres</span>
                        <span className={styles.source}>tag co-occurrence</span>
                    </div>
                    <div className={styles.chipRow}>
                        {hubGenres.map((g) => (
                            <button
                                className={styles.chip}
                                key={g.tag}
                                onClick={() =>
                                    navigate(
                                        `${AppRoute.DISCOVER_TAG}?tag=${encodeURIComponent(
                                            g.tag || '',
                                        )}`,
                                    )
                                }
                                type="button"
                            >
                                {g.tag}
                            </button>
                        ))}
                    </div>
                </section>
            ) : null}

            {hubNew.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>New in {tag}</span>
                        <span className={styles.source}>releases in the last 180 days</span>
                    </div>
                    <div className={styles.songList}>
                        {hubNew.map((r) => (
                            <div
                                className={styles.trackRow}
                                key={r.rgMbid || `${r.title}-${r.year}`}
                            >
                                <div className={styles.trackCoverEmpty} />
                                <div className={styles.songCols}>
                                    {r.rgMbid ? (
                                        <button
                                            className={`${styles.songName} ${styles.textLink}`}
                                            onClick={() =>
                                                navigate(
                                                    generatePath(AppRoute.DISCOVER_ALBUM, {
                                                        rgMbid: r.rgMbid as string,
                                                    }),
                                                )
                                            }
                                            title={`Open ${r.title}`}
                                            type="button"
                                        >
                                            {r.title}
                                        </button>
                                    ) : (
                                        <span className={styles.songName}>{r.title}</span>
                                    )}
                                    <span className={styles.songMeta}>
                                        {r.artist ? (
                                            <button
                                                className={`${styles.textLink} ${styles.metaLink}`}
                                                onClick={() => openArtist(r.artist)}
                                                title={`Open ${r.artist}`}
                                                type="button"
                                            >
                                                {r.artist}
                                            </button>
                                        ) : null}
                                        {r.artist && r.year ? ' · ' : ''}
                                        {r.year || ''}
                                    </span>
                                </div>
                                {r.owned ? (
                                    r.albumId ? (
                                        <LibraryAlbumPlayButton
                                            albumId={r.albumId}
                                            serverId={server?.id}
                                            title={r.title || ''}
                                        />
                                    ) : (
                                        <Badge variant="default">In library</Badge>
                                    )
                                ) : null}
                            </div>
                        ))}
                    </div>
                </section>
            ) : null}

            {hubMovers.length > 0 || hub?.hot?.note ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Hot</span>
                        <span className={styles.source}>chart movers</span>
                    </div>
                    {hubMovers.length > 0 ? (
                        <div className={styles.songList}>
                            {hubMovers.map((m, i) => (
                                <div
                                    className={styles.trackRow}
                                    key={`${m.title || m.artist}-${i}`}
                                >
                                    <div className={styles.trackCoverEmpty} />
                                    <div className={styles.songCols}>
                                        <span className={styles.songName}>
                                            {m.title || m.artist}
                                        </span>
                                        <span className={styles.songMeta}>
                                            {[m.artist, m.rank ? `#${m.rank}` : '']
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className={styles.info}>{hub?.hot?.note}</div>
                    )}
                </section>
            ) : null}

            {!hasAnything && !query.isLoading && !hubQuery.isLoading ? (
                <div className={styles.empty}>
                    No source knows the tag “{tag}”. Try a wider tag (hardstyle, trance, house,
                    techno) or search the artist on the Discover tab.
                    <Button onClick={() => query.refetch()} size="xs" variant="subtle">
                        Retry
                    </Button>
                </div>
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

export default DiscoverTagPage;
