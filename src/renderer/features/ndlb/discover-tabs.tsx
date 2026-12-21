/**
 * The two non-seed tabs of the Discover page:
 *   - "NEW & FRESH"  (FreshDiscoveriesTab): what the store learned / saw released most recently —
 *                     newest artists, newest albums, newest feed tracks (bridge /latest).
 *                     Albums: the artist opens the Discover artist page and "Request" hands the
 *                     release group to Lidarr. Tracks: the shared TrackRow (clickable title and
 *                     artist, 30 s Deezer preview, Fetch through the single-song lane).
 *   - "LATEST"       (RecentAddedTab): what came into the library lately — newest albums with
 *                     their tracks gathered together (bridge /recent), i.e. "my latest downloads".
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import { getItemImageUrl } from '/@/renderer/components/item-image/item-image';
import {
    bridgeCoverUrl,
    type BridgeTarget,
    fetchLatest,
    fetchRecentAdditions,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import { FetchButton } from '/@/renderer/features/ndlb/fetch-button';
import { splitColumns } from '/@/renderer/features/ndlb/mix-utils';
import { type RemixTarget, RemixWindow } from '/@/renderer/features/ndlb/remix-window';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { TrackRow } from '/@/renderer/features/ndlb/track-row';
import { AppRoute } from '/@/renderer/router/routes';
import { Badge } from '/@/shared/components/badge/badge';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { LibraryItem } from '/@/shared/types/domain-types';

/** "Common Poetry - BREATHE" by "Common Poetry" -> "BREATHE" (feed titles repeat the artist). */
const cleanTrackTitle = (title: string, artist?: string): string => {
    const a = (artist || '').trim();
    const t = (title || '').trim();
    if (a && t.toLowerCase().startsWith(a.toLowerCase())) {
        const stripped = t
            .replace(new RegExp(`^${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-–—]\\s*`), '')
            .trim();

        return stripped || t;
    }

    return t;
};

type RequestState = { label?: string; state: 'done' | 'error' | 'pending' };

export const FreshDiscoveriesTab = ({ target }: { target?: BridgeTarget | null }) => {
    const navigate = useNavigate();
    const [requests, setRequests] = useState<Record<string, RequestState>>({});
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
    const requestBusy = useRef<Record<string, boolean>>({});
    const [songStates, setSongStates] = useState<Record<string, FetchProgress>>({});
    const songBusy = useRef<Record<string, boolean>>({});
    // a poll loop must stop writing once the tab is gone (the lane can take minutes)
    const aliveRef = useRef(true);

    useEffect(() => {
        aliveRef.current = true;

        return () => {
            aliveRef.current = false;
        };
    }, []);

    const latestQuery = useQuery({
        enabled: !!target,
        queryFn: ({ signal }) => fetchLatest(target as BridgeTarget, 30, { signal }),
        queryKey: ['ndlb', 'latest', target?.baseUrl],
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });
    const artists = latestQuery.data?.artists ?? [];
    const albums = latestQuery.data?.albums ?? [];
    const songs = latestQuery.data?.songs ?? [];

    const openArtistMbid = useCallback(
        (mbid: string) => navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid })),
        [navigate],
    );

    const openArtistName = useCallback(
        (artist?: string) => {
            const name = (artist || '').trim();
            if (name) {
                navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(name)}`);
            }
        },
        [navigate],
    );

    const requestAlbum = useCallback(
        async (mbid: string) => {
            if (!target || !mbid || requestBusy.current[mbid]) {
                return;
            }
            requestBusy.current[mbid] = true;
            setRequests((prev) => ({ ...prev, [mbid]: { state: 'pending' } }));
            try {
                const res = await requestMissingAlbum(target as BridgeTarget, mbid);
                setRequests((prev) => ({
                    ...prev,
                    [mbid]: {
                        label: res?.alreadyOwned ? 'Already in library' : 'Requested in Lidarr',
                        state: 'done',
                    },
                }));
            } catch (err) {
                setRequests((prev) => ({
                    ...prev,
                    [mbid]: {
                        label: err instanceof Error ? err.message : 'Request failed',
                        state: 'error',
                    },
                }));
            } finally {
                requestBusy.current[mbid] = false;
            }
        },
        [target],
    );

    const fetchTrack = useCallback(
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

    if (!target || latestQuery.isLoading) {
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
                    </div>
                    <div className={styles.grid}>
                        {albums.map((al) => {
                            const req = requests[al.mbid];
                            const coverUrl =
                                bridgeCoverUrl(
                                    target,
                                    { artist: al.artist, mbid: al.mbid, title: al.title },
                                    250,
                                ) || al.cover;

                            return (
                                <div className={styles.card} key={al.mbid}>
                                    <div className={styles.cardImageBox}>
                                        {coverUrl ? (
                                            <img
                                                alt={al.title}
                                                className={styles.cardImage}
                                                loading="lazy"
                                                onError={(e) => {
                                                    (
                                                        e.currentTarget as HTMLImageElement
                                                    ).style.display = 'none';
                                                }}
                                                src={coverUrl}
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
                                        {al.artistMbid ? (
                                            <button
                                                className={`${styles.textLink} ${styles.metaLink}`}
                                                onClick={() => openArtistMbid(al.artistMbid || '')}
                                                title={`Open ${al.artist}: albums, top songs, remixes and DJ sets`}
                                                type="button"
                                            >
                                                {al.artist}
                                            </button>
                                        ) : al.artist ? (
                                            <button
                                                className={`${styles.textLink} ${styles.metaLink}`}
                                                onClick={() => openArtistName(al.artist)}
                                                title={`Open ${al.artist}`}
                                                type="button"
                                            >
                                                {al.artist}
                                            </button>
                                        ) : null}
                                        {al.date ? ` · ${al.date}` : ''}
                                    </div>
                                    <div className={styles.cardActions}>
                                        {req?.state === 'done' ? (
                                            <Badge variant="default">{req.label}</Badge>
                                        ) : (
                                            <FetchButton
                                                busy={req?.state === 'pending'}
                                                hint={
                                                    req?.state === 'pending'
                                                        ? 'Requesting…'
                                                        : req?.state === 'error'
                                                          ? 'Retry request'
                                                          : `Request ${al.title}`
                                                }
                                                onClick={() => requestAlbum(al.mbid)}
                                            />
                                        )}
                                        {req?.state === 'error' && req.label ? (
                                            <span className={styles.requestError}>{req.label}</span>
                                        ) : null}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </section>
            ) : null}

            {songs.length > 0 ? (
                <section className={styles.section}>
                    <div className={styles.sectionTitle}>
                        <span>New tracks</span>
                    </div>
                    <div className={styles.twoCol}>
                        {splitColumns(songs).map((col, ci) => (
                            <div className={styles.songList} key={`newsongcol${ci}`}>
                                {col.map((song) => {
                                    const title = cleanTrackTitle(song.title, song.artist);
                                    const key = `${song.artist || ''}|${title}`;

                                    return (
                                        <TrackRow
                                            key={key}
                                            onFetch={() =>
                                                fetchTrack(key, song.artist || '', title)
                                            }
                                            onOpenArtist={openArtistName}
                                            onRemix={(artist, title2) =>
                                                setRemixTarget({ artist, title: title2 })
                                            }
                                            row={{
                                                artist: song.artist,
                                                cover: song.cover,
                                                deezerId: song.deezerId,
                                                durationMs: song.durationMs,
                                                preview: song.preview,
                                                title,
                                            }}
                                            state={songStates[key]}
                                            target={target}
                                        />
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                </section>
            ) : null}

            {artists.length + albums.length + songs.length === 0 ? (
                <div className={styles.empty}>Nothing new on record yet.</div>
            ) : null}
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

export const RecentAddedTab = ({
    serverId,
    target,
}: {
    serverId?: string;
    target?: BridgeTarget | null;
}) => {
    const navigate = useNavigate();
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
    const recentQuery = useQuery({
        enabled: !!target,
        queryFn: ({ signal }) => fetchRecentAdditions(target as BridgeTarget, 30, { signal }),
        queryKey: ['ndlb', 'recent', target?.baseUrl],
        retry: 1,
        staleTime: 2 * 60 * 1000,
    });
    const albums = recentQuery.data?.albums ?? [];
    const tracks = recentQuery.data?.tracks ?? [];

    if (!target || recentQuery.isLoading) {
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
                    <span>Latest albums</span>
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
                        <span>Latest tracks</span>
                    </div>
                    <div className={styles.twoCol}>
                        {splitColumns(tracks).map((col, ci) => (
                            <div className={styles.songList} key={`latesttrackcol${ci}`}>
                                {col.map((t) => (
                                    <TrackRow
                                        key={`${t.songId || ''}|${t.title}`}
                                        onRemix={(artist, title) =>
                                            setRemixTarget({ artist, title })
                                        }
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
                        ))}
                    </div>
                </section>
            ) : null}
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
