/**
 * Discover artist detail page (/discover/artist/:mbid).
 *
 * Data: the navidrome-lidarr-bridge `GET /artist?mbid=` — MusicBrainz metadata + release groups
 * (studio albums), a Wikipedia summary as bio and a Deezer artist picture, cached on disk for a
 * week by the bridge (`state/artist_cache.json`). Ownership flags (artist + per-album) are
 * evaluated fresh by the bridge on every call, so "In library" reflects the library as it is now.
 *
 * Actions: owned artist → "Open in library" (the library artist page, which carries Missing albums
 * and Grab discography). Not owned → "Request studio albums" (POST /request-artist) and a per-album
 * Request button (POST /request with the release-group mbid).
 */
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { generatePath, useNavigate, useParams } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    type DiscoverAlbum,
    fetchArtistDetail,
    loadBridgeTarget,
    requestArtist,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

type RowState = { message?: string; state: 'done' | 'error' | 'idle' | 'pending' };

const LINK_LABELS: Record<string, string> = {
    'allmusic': 'AllMusic',
    'bandsintown': 'Bandsintown',
    'bbc music page': 'BBC Music',
    'discogs': 'Discogs',
    'free streaming': 'Free streaming',
    'image': 'Image',
    'official homepage': 'Homepage',
    'songkick': 'Songkick',
    'streaming': 'Streaming',
    'vgmdb': 'VGMdb',
    'wikidata': 'Wikidata',
    'wikipedia': 'Wikipedia',
    'youtube': 'YouTube',
};

const DiscoverArtistPage = () => {
    const { mbid } = useParams();
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [bulk, setBulk] = useState<RowState>({ state: 'idle' });
    const [albums, setAlbums] = useState<Record<string, RowState>>({});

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
        setBulk({ state: 'idle' });
        setAlbums({});
    }, [mbid]);

    const detailQuery = useQuery({
        enabled: !!target && !!mbid && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchArtistDetail(target as BridgeTarget, mbid as string, { signal }),
        queryKey: ['ndlb', 'artist', target?.baseUrl, mbid],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = detailQuery.data;
    const artist = data?.artist;

    const openLibraryArtist = useCallback(
        (artistId: string) => {
            navigate(
                generatePath(AppRoute.LIBRARY_ALBUM_ARTISTS_DETAIL, { albumArtistId: artistId }),
            );
        },
        [navigate],
    );

    const requestAll = useCallback(async () => {
        if (!target || !mbid) {
            return;
        }
        setBulk({ state: 'pending' });
        try {
            const res = await requestArtist(target, mbid);
            const count = res.count ?? 0;
            const skipped = res.skipped?.length ?? 0;
            const failed = res.failed?.length ?? 0;
            setBulk({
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
            });
        } catch (err) {
            setBulk({ message: err instanceof Error ? err.message : 'Request failed', state: 'error' });
        }
    }, [mbid, target]);

    const requestOne = useCallback(
        async (album: DiscoverAlbum) => {
            if (!target) {
                return;
            }
            setAlbums((prev) => ({ ...prev, [album.mbid]: { state: 'pending' } }));
            try {
                await requestMissingAlbum(target, album.mbid);
                setAlbums((prev) => ({ ...prev, [album.mbid]: { state: 'done' } }));
            } catch (err) {
                setAlbums((prev) => ({
                    ...prev,
                    [album.mbid]: {
                        message: err instanceof Error ? err.message : 'Request failed',
                        state: 'error',
                    },
                }));
            }
        },
        [target],
    );

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Discover needs a Navidrome server (the bridge runs on the Navidrome host).
                </div>
            </div>
        );
    }

    if (target === undefined || detailQuery.isLoading) {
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

    if (detailQuery.error || data?.error) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Artist lookup failed:{' '}
                    {detailQuery.error instanceof Error
                        ? detailQuery.error.message
                        : data?.error || 'unknown'}
                </div>
            </div>
        );
    }

    if (!artist) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>No data for this artist.</div>
            </div>
        );
    }

    const years =
        artist.begin || artist.end
            ? `${artist.begin ? artist.begin.slice(0, 4) : '?'}${
                  artist.end ? ` – ${artist.end.slice(0, 4)}` : ''
              }`
            : '';
    const discography = data?.discography ?? [];

    return (
        <div className={styles.page}>
            <div className={styles.detailHeader}>
                <div className={styles.detailImageBox}>
                    {artist.image ? (
                        <img
                            alt={artist.name}
                            className={styles.detailImage}
                            src={artist.image}
                        />
                    ) : (
                        <div className={styles.imageFallback}>{artist.name.slice(0, 1)}</div>
                    )}
                </div>
                <div className={styles.detailMeta}>
                    <div className={styles.title}>{artist.name}</div>
                    {artist.disambiguation ? (
                        <div className={styles.detailSub}>{artist.disambiguation}</div>
                    ) : null}
                    <div className={styles.detailFacts}>
                        {[artist.type, artist.country, artist.area, years]
                            .filter(Boolean)
                            .join(' · ')}
                    </div>
                    {artist.tags && artist.tags.length > 0 ? (
                        <div className={styles.chipRow}>
                            {artist.tags.map((tag) => (
                                <span className={styles.tagChip} key={tag}>
                                    {tag}
                                </span>
                            ))}
                        </div>
                    ) : null}
                    <div className={styles.detailActions}>
                        {data?.owned && data.artistId ? (
                            <Button
                                onClick={() => openLibraryArtist(data.artistId as string)}
                                size="sm"
                                variant="filled"
                            >
                                Open in library
                            </Button>
                        ) : null}
                        <Button
                            disabled={bulk.state === 'pending' || bulk.state === 'done'}
                            onClick={requestAll}
                            size="sm"
                            variant="subtle"
                        >
                            {bulk.state === 'pending'
                                ? 'Requesting…'
                                : bulk.state === 'done'
                                  ? 'Requested'
                                  : 'Request studio albums'}
                        </Button>
                        {bulk.message ? (
                            <span
                                className={
                                    bulk.state === 'error' ? styles.requestError : styles.requestNote
                                }
                            >
                                {bulk.message}
                            </span>
                        ) : null}
                    </div>
                    {artist.links && artist.links.length > 0 ? (
                        <div className={styles.chipRow}>
                            {artist.links.slice(0, 8).map((link) => (
                                <a
                                    className={styles.chip}
                                    href={link.url}
                                    key={link.url}
                                    rel="noreferrer"
                                    target="_blank"
                                >
                                    {LINK_LABELS[link.type.toLowerCase()] || link.type}
                                </a>
                            ))}
                        </div>
                    ) : null}
                </div>
            </div>

            {artist.bio ? <p className={styles.bio}>{artist.bio}</p> : null}

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Discography</span>
                    <span className={styles.source}>via MusicBrainz · {discography.length} studio albums</span>
                </div>
                {discography.length === 0 ? (
                    <div className={styles.empty}>MusicBrainz lists no studio albums for this artist.</div>
                ) : (
                    <div className={styles.grid}>
                        {discography.map((album) => {
                            const state = albums[album.mbid];
                            return (
                                <div className={styles.card} key={album.mbid}>
                                    <div className={styles.albumCoverBox}>
                                        {album.cover ? (
                                            <img
                                                alt={album.title}
                                                className={styles.albumCover}
                                                onError={(e) => {
                                                    (e.currentTarget as HTMLImageElement).style.display =
                                                        'none';
                                                }}
                                                src={album.cover}
                                            />
                                        ) : null}
                                    </div>
                                    <div className={styles.cardName} title={album.title}>
                                        {album.title}
                                    </div>
                                    <div className={styles.comment}>{album.year || ''}</div>
                                    {album.owned ? (
                                        <Badge variant="default">In library</Badge>
                                    ) : (
                                        <div className={styles.cardBottom}>
                                            <Button
                                                disabled={
                                                    state?.state === 'pending' ||
                                                    state?.state === 'done'
                                                }
                                                onClick={() => requestOne(album)}
                                                size="xs"
                                                variant="subtle"
                                            >
                                                {state?.state === 'pending'
                                                    ? 'Requesting…'
                                                    : state?.state === 'done'
                                                      ? 'Requested'
                                                      : 'Request'}
                                            </Button>
                                            {state?.message ? (
                                                <span
                                                    className={
                                                        state.state === 'error'
                                                            ? styles.requestError
                                                            : styles.requestNote
                                                    }
                                                >
                                                    {state.message}
                                                </span>
                                            ) : null}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>
        </div>
    );
};

export default DiscoverArtistPage;
