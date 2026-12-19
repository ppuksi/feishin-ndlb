/**
 * Discover artist resolver (/discover/artist-name/:name).
 *
 * Charts rows and other places only know an artist NAME (a chart row carries no MusicBrainz id).
 * This route turns the name into a MusicBrainz artist via the bridge `/search` and forwards to
 * the real artist page (`/discover/artist/:mbid`). When more than one artist carries the exact
 * name (several "Ares" exist) the user picks from the candidates instead of being sent to the
 * wrong one.
 *
 * Multi-artist credits ("Olly James, Maddix", "Fraw & Exproz", "The Saints and Resensed") are
 * the common case on charts. The full credit never matches a MusicBrainz artist, so the name is
 * split into its credits and the PRIMARY (first) artist is opened; a credit bar at the top of the
 * artist page links the co-credited artists so both stay reachable.
 */
import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { generatePath } from 'react-router';

import styles from './discover.module.css';

import {
    type ArtistCandidate,
    type BridgeTarget,
    loadBridgeTarget,
    searchArtists,
} from '/@/renderer/features/ndlb/bridge';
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

/** Strong credit separators: a comma, an ampersand, or a credit word. */
const STRONG_SPLIT =
    /\s*(?:,|;|&|\bfeat\.?\b|\bfeaturing\b|\bwith\b|\bvs\.?\b|\bpresents\b|\sx\s)\s*/i;
/** Weak separator, tried only when no strong one is present ("The Saints and Resensed"). */
const AND_SPLIT = /\s+and\s+/i;

/**
 * Split a multi-artist credit into its artists (primary first). The full string is tried first
 * by the caller, so a real name that happens to contain "&" or "and" ("Above & Beyond") still
 * resolves as itself; splitting only runs once the full name has no exact match.
 */
export const splitCredits = (value: string): string[] => {
    const v = value.trim();
    if (!v) {
        return [];
    }
    let parts = v
        .split(STRONG_SPLIT)
        .map((s) => s.trim())
        .filter(Boolean);
    if (parts.length < 2) {
        parts = v
            .split(AND_SPLIT)
            .map((s) => s.trim())
            .filter(Boolean);
    }
    return parts.length > 1 ? parts : [v];
};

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

    // The credit split is only needed when the whole name has no exact match; the queries are
    // cheap and cached under the same key the single-name lookup uses.
    const parts = splitCredits(name);
    const fullExactCount = (query.data?.artists ?? []).filter(
        (c) => normalizeName(c.name) === normalizeName(name),
    ).length;
    const wantParts = parts.length > 1 && !query.isLoading && fullExactCount !== 1;
    const partQueries = useQueries({
        queries: wantParts
            ? parts.map((part) => ({
                  enabled: !!target && !!part && server?.type === ServerType.NAVIDROME,
                  queryFn: ({ signal }: { signal: AbortSignal }) =>
                      searchArtists(target as BridgeTarget, part, 5, { signal }),
                  queryKey: ['ndlb', 'artist-search', target?.baseUrl, part],
                  retry: 0,
                  staleTime: 60 * 60 * 1000,
              }))
            : [],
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

    if (exact.length > 1) {
        return (
            <div className={styles.page}>
                <div className={styles.title}>{name}</div>
                <div className={styles.info}>
                    Several artists are called {name}. Pick the one you meant:
                </div>
                <ArtistChooser candidates={exact} onOpen={openArtist} />
            </div>
        );
    }

    // No artist carries the full name: a multi-artist credit ("Olly James, Maddix") is the
    // usual reason. Resolve each credit and open the primary one; the rest stay listed below.
    if (parts.length > 1) {
        const perPart = parts.map((part, index) => {
            const cands = partQueries[index]?.data?.artists ?? [];
            const ex = cands.filter((c) => normalizeName(c.name) === normalizeName(part));
            return { cands, exact: ex, loading: Boolean(partQueries[index]?.isLoading), part };
        });
        // Credit order decides: walk the credits and open the first that resolves exactly, but
        // never skip past a credit whose lookup is still in flight (that opened "Maddix" for
        // "Olly James, Maddix" once, when the second query landed first).
        for (const entry of perPart) {
            if (entry.loading) {
                break;
            }
            if (entry.exact.length > 0) {
                return (
                    <Navigate
                        replace
                        to={generatePath(AppRoute.DISCOVER_ARTIST, { mbid: entry.exact[0].mbid })}
                    />
                );
            }
        }
        if (perPart.some((entry) => entry.loading)) {
            return (
                <div className={styles.page}>
                    <Spinner container size={26} />
                </div>
            );
        }
        const credited = perPart.filter((p) => p.exact.length > 0 || p.cands.length > 0);
        if (credited.length > 0) {
            return (
                <div className={styles.page}>
                    <div className={styles.title}>{name}</div>
                    <div className={styles.info}>
                        This is a multi-artist credit. Pick an artist:
                    </div>
                    {perPart.map((p) =>
                        p.exact.length > 0 || p.cands.length > 0 ? (
                            <div key={p.part}>
                                <div className={styles.info}>{p.part}</div>
                                <ArtistChooser
                                    candidates={p.exact.length > 0 ? p.exact : p.cands}
                                    onOpen={openArtist}
                                />
                            </div>
                        ) : null,
                    )}
                </div>
            );
        }
    }

    return (
        <div className={styles.page}>
            <div className={styles.title}>{name}</div>
            {candidates.length > 0 ? (
                <>
                    <div className={styles.info}>
                        No artist is called exactly {name}. Closest matches:
                    </div>
                    <ArtistChooser candidates={candidates} onOpen={openArtist} />
                </>
            ) : (
                <div className={styles.info}>No artist found for {name}.</div>
            )}
        </div>
    );
};

const ArtistChooser = ({
    candidates,
    onOpen,
}: {
    candidates: ArtistCandidate[];
    onOpen: (candidate: ArtistCandidate) => void;
}) => (
    <div className={styles.songList}>
        {candidates.map((c) => (
            <div className={styles.songRowStatic} key={c.mbid}>
                <div className={styles.songCols}>
                    <span className={styles.songName}>{c.name}</span>
                    <span className={styles.songMeta}>
                        {[c.disambiguation, c.type, c.country].filter(Boolean).join(' · ') ||
                            'MusicBrainz artist'}
                    </span>
                </div>
                <Button onClick={() => onOpen(c)} size="xs" variant="subtle">
                    Open
                </Button>
            </div>
        ))}
    </div>
);

export default DiscoverArtistResolver;
