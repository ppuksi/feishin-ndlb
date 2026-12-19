/**
 * DJ Sets page (/dj-sets).
 *
 * Left-sidebar entry of its own: every DJ set the library holds, listed the way a library lists
 * anything (title click opens the Navidrome album, the golden button plays it). The library scan
 * is the bridge's `/dj-sets` (DB-cached 12 h, pending on the very first call).
 *
 * Below it, "Incoming": weekly radio shows and the big festivals whose sets are worth grabbing;
 * picking one runs the same full-mix search as the artist page (MixesSection) so a fresh set can
 * be downloaded into the library with one click.
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import { type BridgeTarget, fetchDjSets, loadBridgeTarget } from '/@/renderer/features/ndlb/bridge';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { formatDur } from '/@/renderer/features/ndlb/mix-utils';
import { MixesSection } from '/@/renderer/features/ndlb/mixes-section';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { ServerType } from '/@/shared/types/domain-types';

/** Weekly shows and big festivals worth an "incoming" search. */
const INCOMING: Array<{ label: string; query: string }> = [
    { label: 'A State of Trance', query: 'A State of Trance episode' },
    { label: 'Group Therapy', query: 'Group Therapy Above & Beyond radio' },
    { label: 'ASOT Yearmix', query: 'A State of Trance Yearmix' },
    { label: 'Defqon.1', query: 'Defqon.1 live set' },
    { label: 'Qlimax', query: 'Qlimax live set' },
    { label: 'Dreamstate', query: 'Dreamstate live set' },
    { label: 'Tomorrowland', query: 'Tomorrowland live set' },
    { label: 'Ultra Miami', query: 'Ultra Miami live set' },
    { label: 'EDC', query: 'EDC live set' },
    { label: 'Creamfields', query: 'Creamfields live set' },
];

const DiscoverDjSetsPage = () => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [incoming, setIncoming] = useState<string>('');
    const [term, setTerm] = useState('');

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

    const setsQuery = useQuery({
        enabled: !!target && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchDjSets(target as BridgeTarget, 400, { signal }),
        queryKey: ['ndlb', 'dj-sets', target?.baseUrl],
        // first scan of the library runs in the bridge worker; poll until it lands
        refetchInterval: (query) => (query.state.data?.pending ? 5000 : false),
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    DJ sets need a Navidrome server (the bridge runs on the Navidrome host).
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
                <div className={styles.info}>No bridge configured for DJ sets.</div>
            </div>
        );
    }

    const sets = setsQuery.data?.items ?? [];
    const year = new Date().getFullYear();
    const activeIncoming = INCOMING.find((i) => i.label === incoming);
    const searchQuery = term.trim().length >= 2 ? `${term.trim()} dj set ${year}` : '';

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <span className={styles.title}>DJ Sets</span>
                    <span className={styles.seed}>
                        {sets.length > 0 ? `${sets.length} sets in your library` : 'your library'}
                    </span>
                </div>
            </div>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>In your library</span>
                    <span className={styles.source}>
                        library albums · click to open · golden play
                    </span>
                </div>
                {setsQuery.isLoading || setsQuery.data?.pending ? (
                    <div className={styles.info}>
                        <Spinner container size={22} /> The bridge is scanning the library for DJ
                        sets…
                    </div>
                ) : setsQuery.error ? (
                    <div className={styles.info}>
                        DJ sets lookup failed:{' '}
                        {setsQuery.error instanceof Error ? setsQuery.error.message : 'unknown'}
                    </div>
                ) : sets.length === 0 ? (
                    <div className={styles.empty}>No DJ sets found in your library.</div>
                ) : (
                    <div className={styles.mixList}>
                        {sets.map((m) => (
                            <div className={styles.mixRow} key={m.albumId || m.name}>
                                <div className={styles.mixRowCols}>
                                    <button
                                        className={`${styles.mixRowTitle} ${styles.textLink}`}
                                        onClick={() =>
                                            navigate(
                                                generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                                                    albumId: m.albumId,
                                                }),
                                            )
                                        }
                                        title={`Open ${m.name}`}
                                        type="button"
                                    >
                                        {m.name}
                                    </button>
                                    <span className={styles.mixRowMeta}>
                                        {[
                                            m.artist,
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
                )}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Incoming</span>
                    <span className={styles.source}>
                        weekly shows and festival sets worth grabbing · pick one
                    </span>
                </div>
                <div className={styles.chipRow}>
                    {INCOMING.map((item) => (
                        <button
                            className={incoming === item.label ? styles.chipActive : styles.chip}
                            key={item.label}
                            onClick={() => setIncoming(incoming === item.label ? '' : item.label)}
                            type="button"
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
                {activeIncoming ? (
                    <MixesSection
                        note={activeIncoming.label}
                        query={`${activeIncoming.query} ${year}`}
                        title={activeIncoming.label}
                    />
                ) : null}
            </section>

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Find a DJ set</span>
                    <span className={styles.source}>search YouTube / Mixcloud / SoundCloud</span>
                </div>
                <div className={styles.artistLookup}>
                    <TextInput
                        miw={320}
                        onChange={(e) => setTerm(e.currentTarget.value)}
                        placeholder="Artist, festival or show name…"
                        size="sm"
                        value={term}
                    />
                    {term ? (
                        <Button onClick={() => setTerm('')} size="xs" variant="subtle">
                            Clear
                        </Button>
                    ) : null}
                </div>
                {searchQuery ? <MixesSection query={searchQuery} title="Search results" /> : null}
            </section>
        </div>
    );
};

export default DiscoverDjSetsPage;
