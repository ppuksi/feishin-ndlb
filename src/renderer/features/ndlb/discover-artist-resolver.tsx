/**
 * Discover artist resolver (/discover/artist-name/:name).
 *
 * Charts rows and other places only know an artist NAME (a chart row carries no MusicBrainz id).
 * This route turns the name into a MusicBrainz artist via the bridge `/search` and forwards to
 * the real artist page (`/discover/artist/:mbid`). When more than one artist carries the exact
 * name (several "Ares" exist) the user picks from the candidates instead of being sent to the
 * wrong one.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';

import styles from './discover.module.css';

import {
    type ArtistCandidate,
    type BridgeTarget,
    loadBridgeTarget,
    searchArtists,
} from '/@/renderer/features/ndlb/bridge';
import { generatePath } from 'react-router';

import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { ServerType } from '/@/shared/types/domain-types';

const normalizeName = (value: string): string =>
    value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/&/g, 'and')
        .replace(/[^a-z0-9]+/g, '');

const DiscoverArtistResolver = () => {
    const [searchParams] = useSearchParams();
    const name = searchParams.get('name') || '';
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
        enabled: !!target && !!name && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => searchArtists(target as BridgeTarget, name, 8, { signal }),
        queryKey: ['ndlb', 'artist-search', target?.baseUrl, name],
        retry: 1,
        staleTime: 60 * 60 * 1000,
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

    if (query.error) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    Artist lookup failed:{' '}
                    {query.error instanceof Error ? query.error.message : 'unknown'}{' '}
                    <Button onClick={() => query.refetch()} size="xs" variant="subtle">
                        Retry
                    </Button>
                </div>
            </div>
        );
    }

    const candidates = query.data?.artists ?? [];
    const wanted = normalizeName(name || '');
    const exact = candidates.filter((c) => normalizeName(c.name) === wanted);

    if (exact.length === 1) {
        return (
            <Navigate
                replace
                to={generatePath(AppRoute.DISCOVER_ARTIST, { mbid: exact[0].mbid })}
            />
        );
    }

    const openArtist = (candidate: ArtistCandidate) => {
        navigate(generatePath(AppRoute.DISCOVER_ARTIST, { mbid: candidate.mbid }));
    };

    return (
        <div className={styles.page}>
            <div className={styles.title}>{name}</div>
            {exact.length > 1 ? (
                <div className={styles.info}>
                    Several artists are called {name}. Pick the one you meant:
                </div>
            ) : candidates.length > 0 ? (
                <div className={styles.info}>
                    No artist is called exactly {name}. Closest matches:
                </div>
            ) : (
                <div className={styles.info}>No artist found for {name}.</div>
            )}
            {candidates.length > 0 ? (
                <div className={styles.songList}>
                    {(exact.length > 1 ? exact : candidates).map((c) => (
                        <div className={styles.songRowStatic} key={c.mbid}>
                            <div className={styles.songCols}>
                                <span className={styles.songName}>{c.name}</span>
                                <span className={styles.songMeta}>
                                    {[c.disambiguation, c.type, c.country]
                                        .filter(Boolean)
                                        .join(' · ') || 'MusicBrainz artist'}
                                </span>
                            </div>
                            <Button onClick={() => openArtist(c)} size="xs" variant="subtle">
                                Open
                            </Button>
                        </div>
                    ))}
                </div>
            ) : null}
        </div>
    );
};

export default DiscoverArtistResolver;
