/**
 * Missing albums section (navidrome-lidarr-bridge).
 *
 * Shows the studio albums an artist has that are NOT in the Navidrome library as greyed-out
 * tiles with a Request button. The list comes from the bridge's /missing endpoint keyed on the
 * Navidrome artist id (the same id the artist routes carry); pressing Request posts the
 * MusicBrainz release-group id to /request, which marks the album monitored in Lidarr and
 * starts a search. Nothing here runs unless a bridge is reachable.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import styles from './ndlb.module.css';

import {
    bridgeCoverUrl,
    type BridgeTarget,
    fetchMissing,
    invalidateMissingCache,
    loadBridgeTarget,
    type MissingAlbum,
    type MissingResponse,
    peekMissing,
    requestDiscography,
    requestMissingAlbum,
} from '/@/renderer/features/ndlb/bridge';
import { FetchButton } from '/@/renderer/features/ndlb/fetch-button';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Group } from '/@/shared/components/group/group';
import { Stack } from '/@/shared/components/stack/stack';
import { TextTitle } from '/@/shared/components/text-title/text-title';
import { Text } from '/@/shared/components/text/text';
import { ServerType } from '/@/shared/types/domain-types';

type BulkState = 'done' | 'error' | 'idle' | 'pending';
type RequestState = 'error' | 'idle' | 'pending' | 'requested';

// /missing takes ~8 s on the bridge (Discogs lookups); a hung bridge must not spin forever.
const FETCH_TIMEOUT_MS = 120000;

interface MissingAlbumsSectionProps {
    artistId: string;
    /** 'section' = block used on the artist page; 'strip' = compact band above the discography list */
    variant?: 'section' | 'strip';
}

export const MissingAlbumsSection = ({
    artistId,
    variant = 'section',
}: MissingAlbumsSectionProps) => {
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverType = server?.type;

    // undefined = config not resolved yet, null = no bridge configured
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [data, setData] = useState<MissingResponse | null>(null);
    const [failed, setFailed] = useState(false);
    const [reload, setReload] = useState(0);
    const [states, setStates] = useState<Record<string, RequestState>>({});
    const [bulk, setBulk] = useState<BulkState>('idle');
    const [bulkFailed, setBulkFailed] = useState<string[]>([]);
    const artistRef = useRef(artistId);

    // A bulk "Grab discography" belongs to the artist it was pressed on: never carry its state
    // (or its "Requested" footer) over to the next artist page. The ref lets an in-flight grab
    // notice that the page moved on before it calls setBulk/setReload.
    useEffect(() => {
        artistRef.current = artistId;
        setBulk('idle');
        setBulkFailed([]);
    }, [artistId]);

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
        if (serverType !== ServerType.NAVIDROME) {
            return undefined;
        }

        // config still loading, or no bridge configured: stay silent
        if (target === undefined) {
            return undefined;
        }

        if (!target) {
            setData(null);

            return undefined;
        }

        const controller = new AbortController();
        let timedOut = false;
        const timer = window.setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, FETCH_TIMEOUT_MS);

        // React Router reuses this component when only the artist param changes, so the previous
        // artist's data must be dropped BEFORE the new fetch starts (otherwise A's tiles render on
        // B's page for the whole fetch window). But a revisit the bridge has already answered
        // (client cache, 5 min) paints straight away: no "Checking the library..." flash, no
        // pointless round trip on every visit.
        const cached = peekMissing(target, artistId);
        if (cached) {
            setData(cached);
        } else {
            setData(null);
            setStates({});
        }
        setFailed(false);

        fetchMissing(target, artistId, controller.signal, { forceRefresh: reload > 0 })
            .then((res) => {
                if (!controller.signal.aborted) {
                    setData(res);
                    // the refreshed /missing now carries the requests, so drop the transient
                    // "Requested" note and let the tiles show their own badges
                    setBulk((prev) => (prev === 'done' ? 'idle' : prev));
                }
            })
            .catch(() => {
                if (timedOut || !controller.signal.aborted) {
                    setData(null);
                    setFailed(true);
                }
            })
            .finally(() => window.clearTimeout(timer));

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [artistId, reload, serverType, target]);

    const handleRequest = useCallback(
        async (album: MissingAlbum) => {
            if (!target || !album.mbid) {
                return;
            }

            const mbid = album.mbid;
            setStates((prev) => ({ ...prev, [mbid]: 'pending' }));

            try {
                await requestMissingAlbum(target, mbid);
                // the cached /missing list for this artist is stale now: drop it so the next
                // visit re-reads the bridge (fast, the bridge cache was invalidated too)
                invalidateMissingCache(target, artistId);
                setStates((prev) => ({ ...prev, [mbid]: 'requested' }));
            } catch {
                setStates((prev) => ({ ...prev, [mbid]: 'error' }));
            }
        },
        [target, artistId],
    );

    const handleGrabAll = useCallback(async () => {
        if (!target) {
            return;
        }

        const requestedFor = artistId;
        setBulk('pending');
        setBulkFailed([]);

        try {
            const res = await requestDiscography(target, requestedFor);

            // The user may have opened another artist while the POST was in flight: that grab
            // is theirs to keep, but its state/reload must not land on the new page.
            if (artistRef.current !== requestedFor) {
                return;
            }

            const failures = (res.failed ?? []).map((f) => f.title || 'unknown');
            if (failures.length > 0) {
                // Partial grab: say so instead of reporting success.
                setBulkFailed(failures);
                setBulk('error');
            } else {
                setBulk('done');
            }

            // Re-fetch /missing so every tile's Requested badge comes from the bridge state
            // (which now holds the new requests) instead of a local guess.
            setReload((n) => n + 1);
        } catch {
            if (artistRef.current !== requestedFor) {
                return;
            }
            setBulk('error');
        }
    }, [target, artistId]);

    if (serverType !== ServerType.NAVIDROME || !target) {
        return null;
    }

    const missing = data?.missing ?? [];
    const loading = data === null;
    const pendingCount = missing.filter((album) => {
        // Matches what the bridge will actually grab: it keys on the Lidarr album id, not on
        // the mbid (an entry with an id but no mbid is still requested by Grab discography).
        if (album.requestable === false || album.id === undefined || album.id === null) {
            return false;
        }

        const state =
            (album.mbid ? states[album.mbid] : undefined) ??
            (album.requested ? 'requested' : 'idle');

        return state === 'idle' || state === 'error';
    }).length;

    if (failed) {
        return (
            <div className={variant === 'strip' ? styles.strip : styles.section}>
                <div className={styles.header}>
                    <Group gap="md">
                        <TextTitle fw={700} order={variant === 'strip' ? 4 : 3}>
                            Missing albums
                        </TextTitle>
                    </Group>
                </div>
                <Group gap="sm">
                    <Text isMuted size="sm">
                        The missing-albums bridge did not answer.
                    </Text>
                    <Button onClick={() => setReload((n) => n + 1)} size="xs" variant="subtle">
                        Retry
                    </Button>
                </Group>
            </div>
        );
    }

    if (!loading && missing.length === 0) {
        return null;
    }

    return (
        <div className={variant === 'strip' ? styles.strip : styles.section}>
            <div className={styles.header}>
                <Group gap="md">
                    <TextTitle fw={700} order={variant === 'strip' ? 4 : 3}>
                        Missing albums
                    </TextTitle>
                    {!loading && <Badge variant="default">{missing.length}</Badge>}
                </Group>
                <div className={styles.headerAction}>
                    {bulk === 'error' && bulkFailed.length > 0 && (
                        <Text isMuted size="xs">
                            {bulkFailed.length} failed
                        </Text>
                    )}
                    {!loading && pendingCount > 0 && (
                        <Button
                            disabled={bulk === 'pending'}
                            onClick={handleGrabAll}
                            size="xs"
                            variant="subtle"
                        >
                            {bulk === 'pending'
                                ? 'Grabbing...'
                                : bulk === 'error'
                                  ? `Retry grab (${pendingCount})`
                                  : `Grab discography (${pendingCount})`}
                        </Button>
                    )}
                    {!loading && bulk === 'done' && (
                        <Text isMuted size="xs">
                            Requested
                        </Text>
                    )}
                </div>
            </div>
            {loading ? (
                <Text isMuted size="sm">
                    Checking the library…
                </Text>
            ) : (
                <Stack gap="xs">
                    <div className={styles.grid}>
                        {missing.map((album) => {
                            const key = album.mbid || `${album.title}-${album.year ?? ''}`;
                            const state: RequestState =
                                states[album.mbid ?? ''] ??
                                (album.requested ? 'requested' : 'idle');
                            const cover = bridgeCoverUrl(
                                target,
                                {
                                    artist: data?.artist,
                                    mbid: album.mbid,
                                    title: album.title,
                                },
                                250,
                            );
                            const requestable = Boolean(album.mbid) && album.requestable !== false;

                            return (
                                <div className={styles.tile} key={key}>
                                    <div className={styles.coverBox}>
                                        {cover ? (
                                            <img
                                                alt=""
                                                className={styles.cover}
                                                loading="lazy"
                                                onError={(e) => {
                                                    (
                                                        e.currentTarget as HTMLImageElement
                                                    ).style.display = 'none';
                                                }}
                                                src={cover}
                                            />
                                        ) : (
                                            <div className={styles.coverFallback} />
                                        )}
                                        <span className={styles.notOwned}>Not in library</span>
                                    </div>
                                    <Text className={styles.title} fw={600} size="xs">
                                        {album.title}
                                    </Text>
                                    <Text className={styles.meta} isMuted size="xs">
                                        {[album.year, album.type || 'Album']
                                            .filter(Boolean)
                                            .join(' ')}
                                    </Text>
                                    {requestable ? (
                                        <div className={styles.action}>
                                            <FetchButton
                                                busy={state === 'pending'}
                                                done={state === 'requested'}
                                                hint={
                                                    state === 'requested'
                                                        ? `Requested ${album.title}`
                                                        : state === 'pending'
                                                          ? 'Requesting…'
                                                          : state === 'error'
                                                            ? 'Retry request'
                                                            : `Request ${album.title}`
                                                }
                                                onClick={() => handleRequest(album)}
                                            />
                                        </div>
                                    ) : (
                                        <Text isMuted size="xs">
                                            {album.mbid ? 'not requestable' : 'no MusicBrainz id'}
                                        </Text>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </Stack>
            )}
        </div>
    );
};

export default MissingAlbumsSection;
