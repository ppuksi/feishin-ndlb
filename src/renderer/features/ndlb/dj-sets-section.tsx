/**
 * DJ sets — the artist page block: the sets the library already holds on top, then the same live
 * search the DJ Sets page runs (`MixesSection`: every source, sort chips, tracklists, Show more).
 *
 * Shared by the Discover artist view (ArtistCatalogueView) and the library Album Artist page
 * (album-artist-detail-content), so both pages show the same DJ sets block.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchLibraryMixes,
    loadBridgeTarget,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { formatDur } from '/@/renderer/features/ndlb/mix-utils';
import { MixesSection } from '/@/renderer/features/ndlb/mixes-section';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Spinner } from '/@/shared/components/spinner/spinner';

export const DjSetsSection = ({ artistName }: { artistName: string }) => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const name = (artistName || '').trim();
    /** the live search string, editable (defaults to "<artist> dj set") */
    const [queryText, setQueryText] = useState(`${name} dj set`);

    useEffect(() => {
        setQueryText(`${name} dj set`);
    }, [name]);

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

    const libraryMixesQuery = useQuery({
        enabled: !!target && !!name,
        queryFn: ({ signal }) => fetchLibraryMixes(target as BridgeTarget, name, 10, { signal }),
        queryKey: ['ndlb', 'lib-mixes', target?.baseUrl, name],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    if (!name) {
        return null;
    }

    const libraryMixes = libraryMixesQuery.data?.items ?? [];

    return (
        <section className={`${styles.section} ${styles.mixSection}`}>
            <div className={styles.sectionTitle}>
                <span>DJ sets</span>
                <div className={styles.mixActions}>
                    <input
                        className={styles.mixSearch}
                        onChange={(event) => setQueryText(event.target.value)}
                        placeholder="Find a DJ set: artist, festival or show…"
                        value={queryText}
                    />
                </div>
            </div>

            {libraryMixesQuery.isLoading ? (
                <Spinner container size={22} />
            ) : libraryMixes.length > 0 ? (
                <div className={styles.mixList}>
                    {libraryMixes.map((m) => (
                        <div className={styles.mixRow} key={m.albumId || m.name}>
                            <div className={styles.mixRowCols}>
                                {m.albumId ? (
                                    <button
                                        className={`${styles.mixRowTitle} ${styles.textLink}`}
                                        onClick={() =>
                                            navigate(
                                                generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                                                    albumId: m.albumId as string,
                                                }),
                                            )
                                        }
                                        title={`Open ${m.name}`}
                                        type="button"
                                    >
                                        {m.name}
                                    </button>
                                ) : (
                                    <span className={styles.mixRowTitle} title={m.name}>
                                        {m.name}
                                    </span>
                                )}
                                <span className={styles.mixRowMeta}>
                                    {[
                                        m.year,
                                        formatDur(m.durationSec),
                                        `${m.songCount ?? 0} track${
                                            (m.songCount ?? 0) === 1 ? '' : 's'
                                        }`,
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </span>
                            </div>
                            <span className={styles.mixRowSlot}>
                                <LibraryAlbumPlayButton
                                    albumId={m.albumId}
                                    serverId={serverId}
                                    title={m.name}
                                />
                            </span>
                        </div>
                    ))}
                </div>
            ) : null}

            <MixesSection artist={name} bare query={queryText} />
        </section>
    );
};

export default DjSetsSection;
