/**
 * Discover tag page (/discover/tag?tag=...) — a genre dive.
 *
 * A MusicBrainz tag on an artist or album page ("hard trance", "gabber", "hardcore techno") is a
 * button and lands here. It must NEVER be a dead end: the bridge's /genre-hub already carries
 * the artists tagged with it, the similar genres and occasionally chart movers, so the page
 * renders whatever exists, in this order (Vera design, 2026-12-22):
 *
 *  1. Top tracks — the genre's chart lane (Deezer / Hardstyle.com / Beatport / Traxsource top
 *     list), rendered with the SAME TrackRow as Discover and Charts.
 *  2. Artists in <tag> — the hub's tagged artists (owned tick, album count), falling back to the
 *     MusicBrainz tag probe (/genre) when the hub has none yet; every chip opens the artist page.
 *  3. Similar genres — musicdb tag co-occurrence, the escape hatch out of a narrow tag.
 *  4. New in this tag — releases, last 180 days.
 *  5. Hot · chart movers — ONLY when there are movers to show.
 *
 * Chart-lane resolution (a tag spelled differently than the lane table):
 *   (a) the exact TAG_CHART_ALIASES hit;
 *   (b) a whole-word rule over the tag (rawstyle/hardstyle → Hardstyle.com Top 100;
 *       gabber/hardcore/uptempo/terror/speedcore/frenchcore → Hardstyle.com Hardcore Top 100);
 *   (c) ONE hop through the hub's similar genres (best lift first) resolving by (a) or (b);
 *   (d) no lane — the page still shows the artists / similar genres it has.
 *
 * Bridge-internal prose (hot.note, top-level note, "chart movers for … on <date>", "still being
 * mapped … queued") is NEVER rendered: a state that needs saying is said in product language.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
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

/**
 * Whole-word rules for the tags the alias table does not spell out. Tokens, not substrings:
 * "hard techno" must not resolve to the hardcore family. Order matters — the hardstyle family
 * is checked first because "rawstyle" would otherwise be caught by nothing, and "hardstyle"
 * contains "hardcore" only in spirit.
 */
const TAG_WORD_LANES: { genre: string; label: string; words: string[] }[] = [
    {
        genre: 'hardstyle-com',
        label: 'Hardstyle.com Top 100',
        words: ['hardstyle', 'rawstyle', 'rawphoric'],
    },
    {
        genre: 'hardcore-com',
        label: 'Hardstyle.com Hardcore Top 100',
        words: ['gabber', 'hardcore', 'uptempo', 'terror', 'speedcore', 'frenchcore'],
    },
];

const tagTokens = (value: string): string[] =>
    value
        .trim()
        .toLowerCase()
        .split(/[\s\-/&,+]+/)
        .filter(Boolean);

const resolveAlias = (tag: string): undefined | { genre: string; label: string } =>
    TAG_CHART_ALIASES[tag.trim().toLowerCase()];

const resolveWordLane = (tag: string): undefined | { genre: string; label: string } => {
    const tokens = tagTokens(tag);
    for (const rule of TAG_WORD_LANES) {
        if (rule.words.some((word) => tokens.includes(word))) {
            return { genre: rule.genre, label: rule.label };
        }
    }

    return undefined;
};

interface Lane {
    genre: string;
    label: string;
    /** the similar genre the lane was borrowed from (one hop only) */
    via?: string;
}

/** exact alias -> whole-word rule -> ONE hop through the hub's similar genres (best lift first). */
const resolveLane = (
    rawTag: string,
    similar?: { lift?: number; tag?: string }[],
): Lane | undefined => {
    const exact = resolveAlias(rawTag);
    if (exact) {
        return exact;
    }
    const word = resolveWordLane(rawTag);
    if (word) {
        return word;
    }
    const sorted = [...(similar ?? [])].sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0));
    for (const sg of sorted) {
        const tag = sg.tag || '';

        if (!tag) {
            continue;
        }
        const hit = resolveAlias(tag) || resolveWordLane(tag);

        if (hit) {
            return { ...hit, via: tag };
        }
    }

    return undefined;
};

interface GenreArtistChip {
    albumCount?: number;
    mbid: string;
    name: string;
    owned: boolean;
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

    const lane = useMemo(
        () => resolveLane(tag, hubQuery.data?.similar_genres),
        [hubQuery.data?.similar_genres, tag],
    );
    const mappedGenre = lane?.genre || '';

    const chartQuery = useQuery({
        enabled: canQuery && !!mappedGenre,
        queryFn: ({ signal }) => fetchCharts(target as BridgeTarget, mappedGenre, 15, { signal }),
        queryKey: ['ndlb', 'genre-chart', target?.baseUrl, mappedGenre],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const openArtist = useCallback(
        (name?: string) => {
            const trimmed = (name || '').trim();
            if (!trimmed) {
                return;
            }
            navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(trimmed)}`);
        },
        [navigate],
    );

    const openArtistMbid = useCallback(
        (mbid: string) => {
            navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid }));
        },
        [navigate],
    );

    const chartItems: ChartItem[] = useMemo(
        () => chartQuery.data?.items ?? [],
        [chartQuery.data?.items],
    );

    // Artists tagged with this genre: the hub's list (warm, curated) or the MusicBrainz tag
    // probe's (cold fallback). The hub is richer when warm (gabber: 12 vs 10).
    const genreArtists = useMemo<GenreArtistChip[]>(() => {
        const hubArtists = hubQuery.data?.artists ?? [];
        if (hubArtists.length > 0) {
            return hubArtists
                .filter((a) => a.name)
                .map((a) => ({
                    albumCount: a.albumCount,
                    mbid: a.mbid || '',
                    name: a.name || '',
                    owned: Boolean(a.owned),
                }));
        }

        return (query.data?.artists ?? []).map((a) => ({
            albumCount: a.albumCount,
            mbid: a.mbid || '',
            name: a.name,
            owned: Boolean(a.owned),
        }));
    }, [hubQuery.data?.artists, query.data?.artists]);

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
    const hubGenres = [...(hub?.similar_genres ?? [])].sort(
        (a, b) => (b.lift ?? 0) - (a.lift ?? 0),
    );
    const hubMovers = hub?.hot?.movers ?? [];
    const hasAnything =
        Boolean(lane) ||
        genreArtists.length > 0 ||
        hubNew.length > 0 ||
        hubGenres.length > 0 ||
        hubMovers.length > 0 ||
        chartItems.length > 0 ||
        (query.data?.count ?? 0) > 0;

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <div className={styles.title}>{tag}</div>
                    <div className={styles.source}>
                        {lane
                            ? `genre dive · Top tracks from the ${lane.label} chart${
                                  lane.via ? ` (via ${lane.via})` : ''
                              }`
                            : 'genre dive'}
                    </div>
                </div>
            </div>

            {lane ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Top tracks · {lane.label}</span>
                        <span className={styles.source}>
                            {lane.via
                                ? `mapped through “${lane.via}”`
                                : chartQuery.data?.source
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
                                        onOpenArtist={openArtist}
                                        onRemix={(artist, title) =>
                                            setRemixTarget({ artist, title })
                                        }
                                        row={row}
                                        serverId={server?.id}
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
                        <span className={styles.source}>tagged with this genre</span>
                    </div>
                    <div className={styles.chipRow}>
                        {genreArtists.map((a) => (
                            <button
                                className={styles.chip}
                                key={a.mbid || a.name}
                                onClick={() =>
                                    a.mbid ? openArtistMbid(a.mbid) : openArtist(a.name)
                                }
                                title={`Open ${a.name}: albums, top songs, remixes and DJ sets`}
                                type="button"
                            >
                                {a.name}
                                {a.albumCount
                                    ? ` · ${a.albumCount} album${a.albumCount === 1 ? '' : 's'}`
                                    : ''}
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
                                title={`Explore ${g.tag}`}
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

            {hubMovers.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Hot</span>
                        <span className={styles.source}>chart movers</span>
                    </div>
                    <div className={styles.songList}>
                        {hubMovers.map((m, i) => (
                            <TrackRow
                                key={`${m.title || m.artist}-${i}`}
                                onOpenArtist={openArtist}
                                onRemix={(artist, title) => setRemixTarget({ artist, title })}
                                row={{
                                    album: m.label,
                                    artist: m.artist,
                                    cover: m.cover,
                                    deezerId: m.deezerId,
                                    owned: m.owned,
                                    rank: m.rank,
                                    songId: m.songId,
                                    title: m.title || m.artist || '',
                                }}
                                serverId={server?.id}
                                target={target}
                            />
                        ))}
                    </div>
                </section>
            ) : null}

            {!hasAnything && (hubQuery.isLoading || query.isLoading) ? (
                <div className={styles.info}>
                    <Spinner container size={22} /> Looking up “{tag}”…
                </div>
            ) : null}

            {!lane && chartItems.length === 0 && hubQuery.isFetched && !hasAnything ? (
                <div className={styles.info}>
                    No chart lane for “{tag}” yet and nothing tagged with it is known so far. Try a
                    wider genre (hardstyle, hardcore, trance, house, techno) or open an artist from
                    Discover.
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
