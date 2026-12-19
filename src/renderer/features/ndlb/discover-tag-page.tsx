/**
 * Discover tag page (/discover/tag/:tag) — a genre dive.
 *
 * A MusicBrainz tag on an artist page ("hard trance", "big room house", "dutch trance") is
 * clickable and lands here: the tag's artists (and, when the bridge has them, tracks) come from
 * the bridge `GET /genre?tag=` and every row opens the Discover artist page. A tag no source
 * knows says so instead of showing a dead button.
 */
import { useQuery } from '@tanstack/react-query';
import { generatePath, useNavigate, useSearchParams } from 'react-router';
import { useEffect, useState } from 'react';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchGenre,
    fetchFreshPreview,
    fetchLibPreview,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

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

    const query = useQuery({
        enabled: !!target && !!tag && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchGenre(target as BridgeTarget, tag, 30, { signal }),
        queryKey: ['ndlb', 'genre', target?.baseUrl, tag],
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
    const rows = data?.rows ?? [];

    const openArtist = (mbid: string) => {
        navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid }));
    };

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <div className={styles.title}>{tag}</div>
                    <div className={styles.source}>
                        {data?.source
                            ? `${data.source} · ${artists.length || rows.length} rows`
                            : 'genre dive'}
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
            ) : artists.length === 0 && rows.length === 0 ? (
                <div className={styles.empty}>
                    No source knows the tag “{tag}” — try a wider tag (e.g. hardstyle, trance,
                    house) or search the artist directly.
                </div>
            ) : (
                <>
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

                    {rows.length > 0 ? (
                        <section className={styles.section}>
                            <div className={styles.sectionTitle}>
                                <span>Tracks</span>
                                <span className={styles.source}>{rows.length} tracks</span>
                            </div>
                            <div className={styles.songList}>
                                {rows.map((row, index) => (
                                    <div
                                        className={styles.songRowStatic}
                                        key={`${row.title}-${row.artist}-${index}`}
                                    >
                                        <div className={styles.songCols}>
                                            <span className={styles.songName} title={row.title}>
                                                {row.title}
                                            </span>
                                            <span className={styles.songMeta}>
                                                {[row.artist, row.album]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </span>
                                        </div>
                                        <PreviewButton
                                            lazy={
                                                target
                                                    ? row.owned && (row as { songId?: string }).songId
                                                        ? () =>
                                                              fetchLibPreview(
                                                                  target,
                                                                  (row as { songId?: string })
                                                                      .songId as string,
                                                              )
                                                        : row.deezerId
                                                          ? () =>
                                                                fetchFreshPreview(
                                                                    target,
                                                                    row.deezerId as string,
                                                                )
                                                          : undefined
                                                    : undefined
                                            }
                                            maxSeconds={30}
                                            title={row.title || ''}
                                            url={row.preview}
                                        />
                                        {row.artist ? (
                                            <Button
                                                onClick={() => {
                                                    navigate(
                                                        `${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(
                                                            row.artist as string,
                                                        )}`,
                                                    );
                                                }}
                                                size="xs"
                                                variant="subtle"
                                            >
                                                Artist
                                            </Button>
                                        ) : null}
                                    </div>
                                ))}
                            </div>
                        </section>
                    ) : null}
                </>
            )}
        </div>
    );
};

export default DiscoverTagPage;
