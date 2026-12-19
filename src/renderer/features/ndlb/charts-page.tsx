/**
 * Discover Charts page (/discover/charts): genre charts / genre Top-100 lists + full mixes.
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
    fetchFreshPreview,
    fetchLibPreview,
    fetchMixes,
    fetchMovers,
    fetchRemixes,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { mixDateLabel, sortMixes } from '/@/renderer/features/ndlb/mix-utils';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

interface GenreDef {
    key: string;
    label: string;
}

const MOVER_GENRE = '__movers__';

const GENRE_GROUPS: { group: string; items: GenreDef[] }[] = [
    {
        group: 'Tracking',
        items: [{ key: MOVER_GENRE, label: 'New & Rising' }],
    },
    {
        group: 'Charts',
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
    },
    {
        group: 'Traxsource',
        items: [
            { key: 'traxsource-top', label: 'Traxsource Top 100' },
            { key: 'traxsource-preorders', label: 'Traxsource Pre-orders' },
        ],
    },
    {
        group: 'Spotify (kworb)',
        items: [
            { key: 'spotify-global', label: 'Spotify Global' },
            { key: 'spotify-global-weekly', label: 'Spotify Global Weekly' },
            { key: 'spotify-finland', label: 'Spotify Finland' },
            { key: 'spotify-finland-weekly', label: 'Spotify Finland Weekly' },
        ],
    },
];

const ALL_GENRES: GenreDef[] = GENRE_GROUPS.flatMap((g) => g.items);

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
    REMIX_GENRES.has(genre) || genre.startsWith('beatport-');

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

const DiscoverChartsPage = () => {
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const navigate = useNavigate();

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [genre, setGenre] = useState('all');
    const [mixSource, setMixSource] = useState<'mixcloud' | 'soundcloud' | 'youtube'>('youtube');
    const [expanded, setExpanded] = useState<null | string>(null);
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

    const isMovers = genre === MOVER_GENRE;
    const canQuery = !!target && !!server && server.type === ServerType.NAVIDROME;

    const chartsQuery = useQuery({
        enabled: canQuery && !isMovers,
        queryFn: ({ signal }) =>
            fetchCharts(
                target as BridgeTarget,
                genre,
                genre.startsWith('beatport') || genre.startsWith('traxsource') ? 100 : 50,
                { signal },
            ),
        queryKey: ['ndlb', 'charts', target?.baseUrl, genre],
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

    const mixesQuery = useQuery({
        enabled: canQuery && !isMovers,
        queryFn: ({ signal }) =>
            fetchMixes(
                target as BridgeTarget,
                `${(() => {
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
                })()} mix ${new Date().getFullYear()}`,
                8,
                { signal, source: mixSource },
            ),
        queryKey: ['ndlb', 'mixes', target?.baseUrl, genre, mixSource],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    const remixMatch = (() => {
        if (!expanded || !chartsQuery.data?.items) {
            return null;
        }
        const item = chartsQuery.data.items.find((it) => `${it.title}|${it.artist}` === expanded);

        return item ? { artist: item.artist || '', title: item.title } : null;
    })();

    const remixesQuery = useQuery({
        enabled: !!target && !!remixMatch,
        queryFn: ({ signal }) =>
            fetchRemixes(
                target as BridgeTarget,
                remixMatch?.title || '',
                remixMatch?.artist || '',
                10,
                { signal },
            ),
        queryKey: ['ndlb', 'remixes', target?.baseUrl, expanded],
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
    const mixes = sortMixes(mixesQuery.data?.items ?? [], 'top');

    const renderRow = (
        key: string,
        row: {
            album?: string;
            artist?: string;
            cover?: string;
            deezerId?: string;
            owned?: boolean;
            preview?: string;
            rank?: number;
            songId?: string;
            title: string;
        },
        opts?: { sub?: boolean },
    ) => {
        const state = rowStates[key];
        const pending = state?.state === 'pending';
        const done = state?.state === 'success';

        return (
            <div className={opts?.sub ? styles.remixRow : styles.chartRow} key={key}>
                {row.rank ? <span className={styles.chartRank}>{row.rank}</span> : null}
                {!opts?.sub && row.cover ? (
                    <img
                        alt=""
                        className={styles.chartCover}
                        onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                        }}
                        src={row.cover}
                    />
                ) : null}
                <div className={styles.chartCols}>
                    <button
                        className={`${styles.chartTitle} ${styles.textLink}`}
                        onClick={() => openArtist(row.artist)}
                        title={
                            row.artist
                                ? `Open ${row.artist}: albums, top songs, remixes and DJ sets`
                                : row.title
                        }
                        type="button"
                    >
                        {row.title}
                    </button>
                    <span className={styles.chartMeta}>
                        {row.artist ? (
                            <button
                                className={`${styles.textLink} ${styles.metaLink}`}
                                onClick={() => openArtist(row.artist)}
                                title={`Open ${row.artist}`}
                                type="button"
                            >
                                {row.artist}
                            </button>
                        ) : null}
                        {row.artist && row.album ? ' · ' : ''}
                        {row.album || ''}
                    </span>
                </div>
                <PreviewButton
                    lazy={
                        target
                            ? row.owned && row.songId
                                ? () => fetchLibPreview(target, row.songId as string)
                                : row.deezerId
                                  ? () => fetchFreshPreview(target, row.deezerId as string)
                                  : row.songId
                                    ? () => fetchLibPreview(target, row.songId as string)
                                    : undefined
                            : undefined
                    }
                    maxSeconds={row.owned && row.songId ? 30 : row.deezerId ? undefined : 30}
                    title={row.title}
                    url={row.preview}
                />
                <span className={styles.actionSlot}>
                    {row.owned ? (
                        <Badge variant="default">In library</Badge>
                    ) : charts?.source === 'beatport-releases' ? null : (
                        <>
                            <Button
                                disabled={pending || done}
                                onClick={() => fetchRow(key, row.artist || '', row.title)}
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
                        </>
                    )}
                </span>
            </div>
        );
    };

    return (
        <div className={styles.page}>
            <div className={styles.title}>Charts &amp; Mixes</div>

            <div className={styles.genreRows}>
                {GENRE_GROUPS.map((group) => (
                    <div className={styles.genreRow} key={group.group}>
                        <span className={styles.genreGroup}>{group.group}</span>
                        {group.items.map((g) => (
                            <button
                                className={`${styles.chip} ${g.key === genre ? styles.chipActive : ''}`}
                                key={g.key}
                                onClick={() => {
                                    setGenre(g.key);
                                    setExpanded(null);
                                }}
                                type="button"
                            >
                                {g.label}
                            </button>
                        ))}
                    </div>
                ))}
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
                        <div className={styles.songList}>
                            {(moversQuery.data.items ?? []).map((mv) => {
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
                    ) : items.length === 0 ? (
                        <div className={styles.empty}>No tracks for this genre.</div>
                    ) : (
                        <div className={styles.songList}>
                            {items.map((item: ChartItem) => {
                                const key = `${item.title}|${item.artist}`;
                                const open = expanded === key;

                                return (
                                    <div key={key}>
                                        <div className={styles.chartRowWrap}>
                                            {renderRow(`c:${key}`, item)}
                                            {charts?.source === 'beatport-releases' ||
                                            !remixesAllowed ? null : (
                                                <Button
                                                    onClick={() => setExpanded(open ? null : key)}
                                                    size="xs"
                                                    variant="subtle"
                                                >
                                                    {open ? 'Hide remixes' : 'Remixes'}
                                                </Button>
                                            )}
                                        </div>
                                        {open ? (
                                            <div className={styles.remixBox}>
                                                {remixesQuery.isLoading ? (
                                                    <Spinner container size={18} />
                                                ) : remixesQuery.error ||
                                                  remixesQuery.data?.error ? (
                                                    <span className={styles.requestError}>
                                                        Remixes lookup failed:{' '}
                                                        {remixesQuery.error instanceof Error
                                                            ? remixesQuery.error.message
                                                            : remixesQuery.data?.error}
                                                    </span>
                                                ) : (remixesQuery.data?.items || []).length ===
                                                  0 ? (
                                                    <span className={styles.empty}>
                                                        No remixes found for this track.
                                                    </span>
                                                ) : (
                                                    (remixesQuery.data?.items || []).map((rx) =>
                                                        renderRow(
                                                            `r:${rx.title}|${rx.artist}`,
                                                            {
                                                                album: rx.album,
                                                                artist: rx.artist,
                                                                deezerId: rx.deezerId,
                                                                owned: rx.owned,
                                                                preview: rx.preview,
                                                                title: rx.title,
                                                            },
                                                            { sub: true },
                                                        ),
                                                    )
                                                )}
                                            </div>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>
            )}

            {!isMovers ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Full mixes</span>
                        <span className={styles.source}>
                            {genreLabel} ·{' '}
                            {mixSource === 'youtube'
                                ? 'YouTube · 10 min+ · via mixlane'
                                : mixSource === 'mixcloud'
                                  ? 'Mixcloud · DJ mixes · play count'
                                  : 'SoundCloud · DJ mixes · via mixlane'}
                        </span>
                        <div style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
                            {(['youtube', 'mixcloud', 'soundcloud'] as const).map((src) => (
                                <button
                                    className={mixSource === src ? styles.chipActive : styles.chip}
                                    key={src}
                                    onClick={() => setMixSource(src)}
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
                    {mixesQuery.isLoading ? (
                        <Spinner container size={22} />
                    ) : mixesQuery.error || mixesQuery.data?.error ? (
                        <div className={styles.info}>
                            Mixes lookup failed:{' '}
                            {mixesQuery.error instanceof Error
                                ? mixesQuery.error.message
                                : mixesQuery.data?.error || 'unknown'}
                        </div>
                    ) : mixes.length === 0 ? (
                        <div className={styles.empty}>No mixes found for this genre.</div>
                    ) : (
                        <div className={styles.mixesGrid}>
                            {mixes.map((mix) => (
                                <a
                                    className={styles.mixCard}
                                    href={mix.url}
                                    key={mix.id || mix.title}
                                    rel="noreferrer"
                                    target="_blank"
                                    title={mix.title}
                                >
                                    {mix.thumbnail ? (
                                        <img
                                            alt=""
                                            className={styles.mixThumb}
                                            onError={(e) => {
                                                (
                                                    e.currentTarget as HTMLImageElement
                                                ).style.display = 'none';
                                            }}
                                            src={mix.thumbnail}
                                        />
                                    ) : null}
                                    <div className={styles.mixTitle}>{mix.title}</div>
                                    <div className={styles.mixMeta}>
                                        {[
                                            mixDateLabel(mix),
                                            mix.channel,
                                            formatDur(mix.durationSec),
                                            mix.views ? `${mix.views} plays` : '',
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </div>
                                </a>
                            ))}
                        </div>
                    )}
                </section>
            ) : null}
        </div>
    );
};

export default DiscoverChartsPage;
