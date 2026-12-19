/**
 * The two non-seed tabs of the Discover page:
 *   - "NEW & FRESH"  (FreshDiscoveriesTab): what the store learned / saw released most recently —
 *                     newest artists, newest albums, newest feed tracks (bridge /latest).
 *   - "LATEST"       (RecentAddedTab): what came into the library lately — newest albums with
 *                     their tracks gathered together (bridge /recent), i.e. "my latest downloads".
 */
import { useQuery } from '@tanstack/react-query';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import { getItemImageUrl } from '/@/renderer/components/item-image/item-image';
import {
    type BridgeTarget,
    fetchLatest,
    fetchRecentAdditions,
} from '/@/renderer/features/ndlb/bridge';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { AppRoute } from '/@/renderer/router/routes';
import { Badge } from '/@/shared/components/badge/badge';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { LibraryItem } from '/@/shared/types/domain-types';

export const FreshDiscoveriesTab = ({ target }: { target: BridgeTarget }) => {
    const navigate = useNavigate();
    const latestQuery = useQuery({
        queryFn: ({ signal }) => fetchLatest(target, 18, { signal }),
        queryKey: ['ndlb', 'latest', target.baseUrl],
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });
    const artists = latestQuery.data?.artists ?? [];
    const albums = latestQuery.data?.albums ?? [];
    const songs = latestQuery.data?.songs ?? [];

    if (latestQuery.isLoading) {
        return <Spinner container size={22} />;
    }

    if (latestQuery.error) {
        return (
            <div className={styles.empty}>
                New & Fresh lookup failed:{' '}
                {latestQuery.error instanceof Error ? latestQuery.error.message : 'unknown'}
            </div>
        );
    }

    return (
        <>
            {artists.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>New artists</span>
                        <span className={styles.source}>learned most recently</span>
                    </div>
                    <div className={styles.grid}>
                        {artists.map((a) => (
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
                                        onClick={() =>
                                            navigate(
                                                generatePath(AppRoute.DISCOVER_ARTIST, {
                                                    mbid: a.mbid,
                                                }),
                                            )
                                        }
                                        title={`Open ${a.name} (bio, discography)`}
                                        type="button"
                                    >
                                        {a.name}
                                    </button>
                                    {a.owned ? <Badge variant="default">In library</Badge> : null}
                                </div>
                                <div className={styles.comment}>
                                    {[a.country, ...(a.genres || [])].filter(Boolean).join(' · ')}
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
            ) : null}

            {albums.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>New albums</span>
                        <span className={styles.source}>newest releases</span>
                    </div>
                    <div className={styles.grid}>
                        {albums.map((al) => (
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
                </section>
            ) : null}

            {songs.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>New tracks</span>
                        <span className={styles.source}>release feed</span>
                    </div>
                    <div className={styles.songList}>
                        {songs.map((song) => (
                            <div
                                className={styles.songRowStatic}
                                key={`${song.artist || ''}|${song.title}`}
                            >
                                <div className={styles.songCols}>
                                    <span className={styles.songName}>{song.title}</span>
                                    <span className={styles.songMeta}>
                                        {[song.artist, song.published?.slice(0, 10)]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </span>
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
            ) : null}

            {artists.length + albums.length + songs.length === 0 ? (
                <div className={styles.empty}>Nothing new on record yet.</div>
            ) : null}
        </>
    );
};

export const RecentAddedTab = ({
    serverId,
    target,
}: {
    serverId?: string;
    target: BridgeTarget;
}) => {
    const navigate = useNavigate();
    const recentQuery = useQuery({
        queryFn: ({ signal }) => fetchRecentAdditions(target, 12, { signal }),
        queryKey: ['ndlb', 'recent', target.baseUrl],
        retry: 1,
        staleTime: 2 * 60 * 1000,
    });
    const albums = recentQuery.data?.albums ?? [];
    const tracks = recentQuery.data?.tracks ?? [];

    if (recentQuery.isLoading) {
        return <Spinner container size={22} />;
    }

    if (recentQuery.error) {
        return (
            <div className={styles.empty}>
                Latest additions lookup failed:{' '}
                {recentQuery.error instanceof Error ? recentQuery.error.message : 'unknown'}
            </div>
        );
    }

    if (albums.length === 0) {
        return <div className={styles.empty}>Nothing added to the library yet.</div>;
    }

    const coverOf = (albumId?: string): string | undefined =>
        albumId
            ? getItemImageUrl({
                  id: albumId,
                  itemType: LibraryItem.ALBUM,
                  serverId,
                  type: 'table',
              })
            : undefined;

    return (
        <>
            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Latest in your library</span>
                    <span className={styles.source}>newest albums first</span>
                </div>
                <div className={styles.grid}>
                    {albums.map((al) => (
                        <div className={styles.card} key={al.albumId}>
                            <div className={styles.cardImageBox}>
                                <img
                                    alt={al.title}
                                    className={styles.cardImage}
                                    loading="lazy"
                                    onError={(e) => {
                                        (e.currentTarget as HTMLImageElement).style.display =
                                            'none';
                                    }}
                                    src={coverOf(al.albumId)}
                                />
                            </div>
                            <div className={styles.cardTop}>
                                <button
                                    className={`${styles.cardName} ${styles.clickable}`}
                                    onClick={() =>
                                        navigate(
                                            generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                                                albumId: al.albumId,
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
                                {[
                                    al.artist,
                                    al.year,
                                    al.songCount ? `${al.songCount} tracks` : '',
                                    al.created ? `added ${al.created.slice(0, 10)}` : '',
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </div>
                        </div>
                    ))}
                </div>
            </section>

            {tracks.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>Tracks from them</span>
                        <span className={styles.source}>all of it in one list</span>
                    </div>
                    <div>
                        {tracks.map((t) => (
                            <TrackRow
                                key={`${t.songId || ''}|${t.title}`}
                                row={{
                                    album: t.album,
                                    artist: t.artist,
                                    cover: coverOf(t.albumId),
                                    durationMs: t.durationMs,
                                    owned: true,
                                    songId: t.songId,
                                    title: t.title,
                                }}
                                serverId={serverId}
                                target={target}
                            />
                        ))}
                    </div>
                </section>
            ) : null}
        </>
    );
};
