/**
 * Top Lists page (/discover/charts): the chart picker (two compact rows: source, then its charts)
 * + DJ mixes. Chart sources: Deezer editorial, EDM Top 100 playlists, Hardstyle.com, Beatport,
 * Traxsource, Spotify (kworb) and Beatport's New & Rising movers.
 *
 * Charts: bridge GET /charts?genre= — Deezer editorial charts (all/pop/rap/rock/dance/electro/
 * rnb/alternative) and curated Deezer Top-100 playlists for EDM genres (hardstyle, trance, techno,
 * tech house, house, drum & bass, dubstep, hardcore) as the keyless stand-in for Beatport (Beatport
 * itself is Cloudflare-blocked / needs API credentials). Every row: rank, cover, title/artist/album,
 * 30 s preview (▶), In library badge or Fetch (single lane), and a Remixes toggle that lists
 * remix / extended / edit variants with their own preview + Fetch.
 *
 * Mixes: bridge GET /mixes?q= proxies the host mixlane service (yt-dlp ytsearch, videos >= 10 min):
 * full DJ mixes / radio shows per genre, each opening on YouTube.
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    type ChartItem,
    fetchCharts,
    fetchMovers,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { splitColumns } from '/@/renderer/features/ndlb/mix-utils';
import { MixesSection } from '/@/renderer/features/ndlb/mixes-section';
import { type RemixTarget, RemixWindow } from '/@/renderer/features/ndlb/remix-window';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

interface GenreDef {
    key: string;
    label: string;
}

const MOVER_GENRE = '__movers__';

const GENRE_GROUPS: { group: string; items: GenreDef[]; key: string }[] = [
    {
        group: 'New & Rising',
        items: [{ key: MOVER_GENRE, label: 'New & Rising' }],
        key: 'tracking',
    },
    {
        group: 'Deezer',
        items: [
            { key: 'all', label: 'Global Top' },
            { key: 'pop', label: 'Pop' },
            { key: 'rap', label: 'Rap / Hip-Hop' },
            { key: 'rock', label: 'Rock' },
            { key: 'dance', label: 'Dance' },
            { key: 'electro', label: 'Electro' },
            { key: 'rnb', label: 'R&B' },
            { key: 'alternative', label: 'Alternative' },
        ],
        key: 'deezer',
    },
    {
        group: 'EDM Top 100',
        items: [
            { key: 'hardstyle', label: 'Hardstyle' },
            { key: 'trance', label: 'Trance' },
            { key: 'techno', label: 'Techno' },
            { key: 'tech-house', label: 'Tech House' },
            { key: 'house', label: 'House' },
            { key: 'drum-and-bass', label: 'Drum & Bass' },
            { key: 'dubstep', label: 'Dubstep' },
            { key: 'hardcore', label: 'Hardcore' },
        ],
        key: 'edm',
    },
    {
        group: 'Hardstyle.com',
        items: [
            { key: 'hardstyle-com', label: 'Hardstyle Top 100' },
            { key: 'hardcore-com', label: 'Hardcore Top 100' },
        ],
        key: 'hardstyle',
    },
    {
        group: 'Beatport',
        items: [
            { key: 'beatport-top', label: 'Beatport Top 100' },
            { key: 'beatport-releases-top', label: 'Top 100 Releases' },
            { key: 'beatport-hype', label: 'Beatport Hype Top 100' },
            { key: 'beatport-hard-dance', label: 'Hard Dance / Hardcore' },
            { key: 'beatport-hard-techno', label: 'Hard Techno' },
            { key: 'beatport-trance', label: 'Trance' },
            { key: 'beatport-techno', label: 'Techno' },
            { key: 'beatport-tech-house', label: 'Tech House' },
            { key: 'beatport-house', label: 'House' },
            { key: 'beatport-drum-bass', label: 'Drum & Bass' },
            { key: 'beatport-dubstep', label: 'Dubstep' },
            { key: 'beatport-psy-trance', label: 'Psy-Trance' },
            { key: 'beatport-melodic', label: 'Melodic House & Techno' },
        ],
        key: 'beatport',
    },
    {
        group: 'Traxsource',
        items: [
            { key: 'traxsource-top', label: 'Traxsource Top 100' },
            { key: 'traxsource-preorders', label: 'Traxsource Pre-orders' },
        ],
        key: 'traxsource',
    },
    {
        group: 'Spotify',
        items: [
            { key: 'spotify-global', label: 'Spotify Global' },
            { key: 'spotify-global-weekly', label: 'Spotify Global Weekly' },
            { key: 'spotify-finland', label: 'Spotify Finland' },
            { key: 'spotify-finland-weekly', label: 'Spotify Finland Weekly' },
        ],
        key: 'spotify',
    },
];

const ALL_GENRES: GenreDef[] = GENRE_GROUPS.flatMap((g) => g.items);

/** The picker group that owns a chart key; unknown keys fall back to the first group. */
const groupOfGenre = (key: string): string =>
    GENRE_GROUPS.find((g) => g.items.some((it) => it.key === key))?.key || GENRE_GROUPS[0].key;

/**
 * Remixes only exist where music gets remixed: the global chart, the electronic genres and the
 * Beatport/Traxsource lanes. A rock, pop or rap chart has no remixes to look for, so the button
 * stays hidden there (owner, 2026-12-19).
 */
const REMIX_GENRES = new Set<string>([
    // (the New & Rising view has no per-row Remixes button, so the pseudo genre is not listed)
    'all', // Global Top
    'dance',
    'drum-and-bass',
    'dubstep',
    'electro',
    'hardcore',
    'hardstyle',
    'house',
    'tech-house',
    'techno',
    'trance',
    'traxsource-preorders',
    'traxsource-top',
]);

const showsRemixes = (genre: string): boolean =>
    REMIX_GENRES.has(genre) ||
    genre.startsWith('beatport-') ||
    genre.startsWith('hardstyle-com') ||
    genre === 'hardcore-com';

const DiscoverChartsPage = () => {
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const navigate = useNavigate();

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [genre, setGenre] = useState('all');
    const [groupKey, setGroupKey] = useState(() => groupOfGenre('all'));
    // remember the last chart picked inside each group, so flipping the groups back and forth
    // lands on the chart you were looking at (the picker is two compact rows, not 38 chips)
    const lastGenreByGroup = useRef<Record<string, string>>({});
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

    useEffect(() => {
        return () => {
            busy.current = {};
            generations.current = {};
        };
    }, []);

    const genreLabel = ALL_GENRES.find((g) => g.key === genre)?.label || genre;

    const chooseGroup = (key: string) => {
        setGroupKey(key);
        const group = GENRE_GROUPS.find((g) => g.key === key);
        const last = lastGenreByGroup.current[key] || group?.items[0]?.key;
        if (last) {
            setGenre(last);
        }
    };

    const chooseGenre = (key: string) => {
        setGenre(key);
        lastGenreByGroup.current[groupKey] = key;
    };

    const isMovers = genre === MOVER_GENRE;
    const canQuery = !!target && !!server && server.type === ServerType.NAVIDROME;

    const chartsQuery = useQuery({
        enabled: canQuery && !isMovers,
        queryFn: ({ signal }) =>
            fetchCharts(
                target as BridgeTarget,
                genre,
                genre.startsWith('beatport') ||
                    genre.startsWith('traxsource') ||
                    genre.startsWith('hardstyle-') ||
                    genre === 'hardcore-com'
                    ? 100
                    : 50,
                { signal },
            ),
        queryKey: ['ndlb', 'charts', target?.baseUrl, genre],
        // The bridge builds charts in the background and answers "pending" the first time a genre
        // is ever asked for: poll a few times instead of making the user press anything.
        refetchInterval: (query) => (query.state.data?.pending ? 5000 : false),
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    const moversQuery = useQuery({
        enabled: canQuery && isMovers,
        queryFn: ({ signal }) => fetchMovers(target as BridgeTarget, 'beatport-top', { signal }),
        queryKey: ['ndlb', 'movers', target?.baseUrl, 'beatport-top'],
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    // The chart's own search string for full mixes, e.g. "Trance mix 2026" (the shared
    // MixesSection does the searching + downloading in the artist-page DJ-sets format).
    const mixQuery = `${(() => {
        const base = genreLabel
            .replace(/^Spotify\s+/, '')
            .replace(/^Traxsource\s+/, '')
            .replace(/^Beatport\s+/, '')
            .replace(/\s+Weekly$/, '')
            .replace(/\s+Pre-orders$/, '')
            .replace(/\s+Top 100$/, '');
        if (base === 'Global Top') {
            return 'top hits';
        }
        return base === '' || base === 'Top 100' || base === 'Hype' ? 'house' : base;
    })()} mix ${new Date().getFullYear()}`;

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

    const remixesAllowed = showsRemixes(genre);

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Charts need a Navidrome server (the bridge runs on the Navidrome host).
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

    const charts = chartsQuery.data;
    const items = charts?.items ?? [];

    const renderRow = (key: string, row: ChartItem) => (
        <TrackRow
            hideFetch={charts?.source === 'beatport-releases'}
            key={key}
            onFetch={() => fetchRow(key, row.artist || '', row.title)}
            onOpenArtist={openArtist}
            onRemix={
                remixesAllowed ? (artist, title) => setRemixTarget({ artist, title }) : undefined
            }
            row={row}
            serverId={server?.id}
            state={rowStates[key]}
            target={target}
        />
    );

    return (
        <div className={styles.page}>
            <div className={styles.title}>Top Lists</div>

            <div className={styles.chartPicker}>
                <div className={styles.chartPickerRow}>
                    {GENRE_GROUPS.map((group) => (
                        <button
                            className={`${styles.chip} ${group.key === groupKey ? styles.chipActive : ''}`}
                            key={group.key}
                            onClick={() => {
                                chooseGroup(group.key);
                            }}
                            type="button"
                        >
                            {group.group}
                        </button>
                    ))}
                </div>
                {(GENRE_GROUPS.find((g) => g.key === groupKey)?.items.length ?? 0) > 1 ? (
                    <div className={styles.chartPickerRow}>
                        {(GENRE_GROUPS.find((g) => g.key === groupKey)?.items ?? []).map((g) => (
                            <button
                                className={`${styles.chip} ${g.key === genre ? styles.chipActive : ''}`}
                                key={g.key}
                                onClick={() => {
                                    chooseGenre(g.key);
                                }}
                                type="button"
                            >
                                {g.label}
                            </button>
                        ))}
                    </div>
                ) : null}
            </div>

            {isMovers ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>New &amp; Rising · Beatport Top 100</span>
                        <span className={styles.source}>
                            {moversQuery.data?.enough
                                ? `${moversQuery.data.date} vs ${moversQuery.data.against} · new ${moversQuery.data.new ?? 0} · up ${moversQuery.data.up ?? 0} · down ${moversQuery.data.down ?? 0} · gone ${moversQuery.data.gone ?? 0}`
                                : `${moversQuery.data?.trackedDays ?? 0} day${(moversQuery.data?.trackedDays ?? 0) === 1 ? '' : 's'} tracked`}
                        </span>
                    </div>
                    {moversQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : moversQuery.error ? (
                        <div className={styles.info}>
                            Movers lookup failed:{' '}
                            {moversQuery.error instanceof Error
                                ? moversQuery.error.message
                                : 'unknown'}
                        </div>
                    ) : !moversQuery.data?.enough ? (
                        <div className={styles.info}>
                            {moversQuery.data?.message ||
                                'Tracking started: movers appear once there is a previous day to compare.'}
                        </div>
                    ) : (moversQuery.data.items ?? []).length === 0 ? (
                        <div className={styles.empty}>No rank changes since the last snapshot.</div>
                    ) : (
                        <div className={styles.twoCol}>
                            {splitColumns(moversQuery.data.items ?? []).map((col, ci) => (
                                <div className={styles.songList} key={`mcol${ci}`}>
                                    {col.map((mv) => {
                                        const change = mv.change;
                                        const badge =
                                            change === 'new'
                                                ? 'NEW'
                                                : typeof change === 'number' && change > 0
                                                  ? `+${change}`
                                                  : `${change ?? ''}`;
                                        const key = `m:${mv.title}|${mv.artist}`;

                                        return (
                                            <div className={styles.chartRowWrap} key={key}>
                                                <span
                                                    className={
                                                        change === 'new' ||
                                                        (typeof change === 'number' && change > 0)
                                                            ? styles.requestOk
                                                            : styles.requestError
                                                    }
                                                    style={{
                                                        fontWeight: 700,
                                                        minWidth: 42,
                                                        textAlign: 'right',
                                                    }}
                                                >
                                                    {badge}
                                                </span>
                                                {renderRow(key, {
                                                    album: mv.label,
                                                    artist: mv.artist,
                                                    cover: mv.cover,
                                                    deezerId: mv.deezerId,
                                                    owned: mv.owned,
                                                    rank: mv.rank,
                                                    songId: mv.songId,
                                                    title: mv.title || '',
                                                })}
                                            </div>
                                        );
                                    })}
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            ) : (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>{genreLabel}</span>
                        <span className={styles.source}>
                            {charts?.source === 'deezer-playlist' && charts.playlist
                                ? `Deezer playlist “${charts.playlist.title}” · ${charts.playlist.nbTracks ?? ''} tracks`
                                : charts?.source === 'kworb-spotify'
                                  ? 'kworb.net / Spotify chart'
                                  : charts?.source === 'traxsource'
                                    ? 'traxsource.com chart'
                                    : charts?.source === 'beatport'
                                      ? 'beatport.com chart'
                                      : charts?.source === 'beatport-releases'
                                        ? 'beatport.com releases chart'
                                        : charts?.source === 'hardstyle-com'
                                          ? 'hardstyle.com chart'
                                          : 'Deezer chart'}
                            {charts?.count
                                ? ` · ${charts.count} ${charts?.source === 'beatport-releases' ? 'releases' : 'tracks'}`
                                : ''}
                        </span>
                    </div>
                    {chartsQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : chartsQuery.error || charts?.error ? (
                        <div className={styles.info}>
                            Charts lookup failed:{' '}
                            {chartsQuery.error instanceof Error
                                ? chartsQuery.error.message
                                : charts?.error || 'unknown'}
                        </div>
                    ) : charts?.pending ? (
                        <div className={styles.info}>
                            The bridge is fetching this chart in the background. It appears on its
                            own in a few seconds.
                        </div>
                    ) : items.length === 0 ? (
                        <div className={styles.empty}>No tracks for this genre.</div>
                    ) : (
                        <div className={styles.twoCol}>
                            {splitColumns(items).map((col, ci) => (
                                <div className={styles.songList} key={`col${ci}`}>
                                    {col.map((item: ChartItem) => {
                                        const key = `${item.title}|${item.artist}`;

                                        return renderRow(`c:${key}`, item);
                                    })}
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {!isMovers ? (
                <MixesSection note={genreLabel} query={mixQuery} title="DJ mixes" />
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

export default DiscoverChartsPage;
