/**
 * Discover tag page (/discover/tag?tag=...) — a genre dive.
 *
 * A MusicBrainz tag on an artist page ("hard trance", "big room house", "dutch trance") is a
 * button and lands here. Two blocks:
 *  - artists: bridge `GET /genre?tag=` (MusicBrainz artist tag search) with an In-library badge;
 *  - when the tag maps to one of the curated chart genres, the top tracks of that chart
 *    (`GET /charts?genre=<key>`), each opening the artist page.
 * A tag no source knows says so instead of showing a dead button.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { generatePath, useNavigate, useSearchParams } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchCharts,
    fetchFreshPreview,
    fetchGenre,
    fetchGenreHub,
    fetchLibPreview,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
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
    'happy hardcore': { genre: 'beatport-hard-dance', label: 'Beatport Hard Dance / Hardcore' },
    hardcore: { genre: 'hardcore', label: 'Hardcore' },
    'hard dance': { genre: 'beatport-hard-dance', label: 'Beatport Hard Dance / Hardcore' },
    hardstyle: { genre: 'beatport-hard-dance', label: 'Beatport Hard Dance / Hardcore' },
    'hard techno': { genre: 'beatport-hard-techno', label: 'Beatport Hard Techno' },
    'hard trance': { genre: 'beatport-trance', label: 'Beatport Trance' },
    house: { genre: 'house', label: 'House' },
    'melodic house': { genre: 'beatport-melodic', label: 'Beatport Melodic House & Techno' },
    'progressive trance': { genre: 'trance', label: 'Trance' },
    'psy trance': { genre: 'beatport-psy-trance', label: 'Beatport Psy-Trance' },
    psytrance: { genre: 'beatport-psy-trance', label: 'Beatport Psy-Trance' },
    'tech house': { genre: 'beatport-tech-house', label: 'Beatport Tech House' },
    techno: { genre: 'beatport-techno', label: 'Beatport Techno' },
    trance: { genre: 'trance', label: 'Trance' },
    'uplifting trance': { genre: 'trance', label: 'Trance' },
    'vocal trance': { genre: 'trance', label: 'Trance' },
};

const DiscoverTagPage = () => {
    const [searchParams] = useSearchParams();
    const tag = searchParams.get('tag') || '';
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);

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
        queryFn: ({ signal }) => fetchGenre(target as BridgeTarget, tag, 30, { signal }),
        queryKey: ['ndlb', 'genre', target?.baseUrl, tag],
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
        queryFn: ({ signal }) => fetchCharts(target as BridgeTarget, mappedGenre, 10, { signal }),
        queryKey: ['ndlb', 'genre-chart', target?.baseUrl, mappedGenre],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Discover needs a Navidrome server (the bridge runs on the Navidrome host).
                </div>
            </div>
        );
    }

    if (target === undefined || query.isLoading) {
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

    const data = query.data;
    const artists = data?.artists ?? [];
    const chartItems = chartQuery.data?.items ?? [];
    const hub = hubQuery.data;
    const hubNew = hub?.new ?? [];
    const hubGenres = hub?.similar_genres ?? [];
    const hubMovers = hub?.hot?.movers ?? [];

    const openArtist = (mbid: string) => {
        navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid }));
    };

    const openArtistByName = (artist?: string) => {
        const name = (artist || '').trim();
        if (!name) {
            return;
        }
        navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(name)}`);
    };

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <div className={styles.title}>{tag}</div>
                    <div className={styles.source}>
                        {data?.source ? 'via MusicBrainz tags' : 'genre dive'}
                    </div>
                </div>
            </div>

            {query.error || data?.error ? (
                <div className={styles.info}>
                    Genre lookup failed:{' '}
                    {query.error instanceof Error ? query.error.message : data?.error || 'unknown'}{' '}
                    <Button onClick={() => query.refetch()} size="xs" variant="subtle">
                        Retry
                    </Button>
                </div>
            ) : (
                <>
                    {mapped ? (
                        <section className={styles.section}>
                            <div className={styles.sectionTitle}>
                                <span>Top tracks · {mapped.label}</span>
                                <span className={styles.source}>via the chart lane</span>
                            </div>
                            {chartQuery.isLoading ? (
                                <Spinner container size={22} />
                            ) : chartQuery.error ? (
                                <div className={styles.info}>
                                    Chart lookup failed:{' '}
                                    {chartQuery.error instanceof Error
                                        ? chartQuery.error.message
                                        : 'unknown'}
                                </div>
                            ) : chartItems.length === 0 ? (
                                <div className={styles.empty}>No tracks for this chart.</div>
                            ) : (
                                <div className={styles.songList}>
                                    {chartItems.map((row, index) => (
                                        <div
                                            className={styles.songRowStatic}
                                            key={`${row.title}-${row.artist}-${index}`}
                                        >
                                            <div className={styles.songCols}>
                                                <span className={styles.songName} title={row.title}>
                                                    {row.title}
                                                </span>
                                                <span className={styles.songMeta}>
                                                    <button
                                                        className={styles.textLink}
                                                        onClick={() => openArtistByName(row.artist)}
                                                        title={`Open ${row.artist}`}
                                                        type="button"
                                                    >
                                                        {row.artist}
                                                    </button>
                                                    {row.album ? ` · ${row.album}` : ''}
                                                </span>
                                            </div>
                                            <PreviewButton
                                                lazy={
                                                    row.owned && row.songId
                                                        ? () =>
                                                              fetchLibPreview(
                                                                  target,
                                                                  row.songId as string,
                                                              )
                                                        : row.deezerId
                                                          ? () =>
                                                                fetchFreshPreview(
                                                                    target,
                                                                    row.deezerId as string,
                                                                )
                                                          : undefined
                                                }
                                                maxSeconds={30}
                                                title={row.title}
                                                url={row.preview}
                                            />
                                            {row.owned ? (
                                                <Badge variant="default">In library</Badge>
                                            ) : null}
                                        </div>
                                    ))}
                                </div>
                            )}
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
                                        className={styles.songRowStatic}
                                        key={r.rgMbid || `${r.title}-${r.year}`}
                                    >
                                        <div className={styles.songCols}>
                                            <span className={styles.songName}>{r.title}</span>
                                            <span className={styles.songMeta}>
                                                {[r.artist, r.year].filter(Boolean).join(' · ')}
                                            </span>
                                        </div>
                                        {r.owned ? (
                                            <Badge variant="default">In library</Badge>
                                        ) : null}
                                        <Button
                                            disabled={!r.rgMbid}
                                            onClick={() =>
                                                r.rgMbid &&
                                                navigate(
                                                    generatePath(AppRoute.DISCOVER_ALBUM, {
                                                        rgMbid: r.rgMbid,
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
                                            className={styles.songRowStatic}
                                            key={`${m.title || m.artist}-${i}`}
                                        >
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

                    {artists.length > 0 ? (
                        <section className={styles.section}>
                            <div className={styles.sectionTitle}>
                                <span>Artists</span>
                                <span className={styles.source}>{artists.length} artists</span>
                            </div>
                            <div className={styles.songList}>
                                {artists.map((a) => (
                                    <div className={styles.songRowStatic} key={a.mbid}>
                                        <div className={styles.songCols}>
                                            <span className={styles.songName}>{a.name}</span>
                                            <span className={styles.songMeta}>
                                                {[a.disambiguation, a.type, a.area || a.country]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </span>
                                        </div>
                                        {(a as { owned?: boolean }).owned ? (
                                            <Badge variant="default">In library</Badge>
                                        ) : null}
                                        <Button
                                            onClick={() => openArtist(a.mbid)}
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

                    {artists.length === 0 && !mapped ? (
                        <div className={styles.empty}>
                            No source knows the tag “{tag}”. Try a wider tag (hardstyle, trance,
                            house, techno) or search the artist on the Discover tab.
                        </div>
                    ) : null}
                </>
            )}
        </div>
    );
};

export default DiscoverTagPage;
