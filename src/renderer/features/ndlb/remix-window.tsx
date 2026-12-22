/**
 * Remix window — the desktop counterpart of Tempus' NdlbRemixDialog (the owner's "Remix window"
 * that pops over the page and lists the remix variants of one track).
 *
 * Data: bridge `GET /remixes?title=&artist=` (merged MusicBrainz / iTunes / Deezer / mixlane
 * rows, musicdb-first). That search is textual, so rows are filtered on the BASE title
 * (brackets dropped, lowercased): a variant with the same base title survives, a different song
 * does not. Each row has a 30 s preview, a golden R (fetch the variant into the library through
 * the single-song lane) or an "In library" badge.
 *
 * The header carries a reload glyph (tempus ndlb.64): `refresh=1` makes the bridge re-run its
 * whole source fan-out synchronously, so the previous list is cleared and a "Searching…" line is
 * shown while it runs instead of leaving the owner staring at "No remixes found".
 *
 * The fetch state of a variant row is the shared registry entry (fetch-registry.ts), so the same
 * variant reads the same in every other row/window.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';

import styles from './discover.module.css';

import {
    type BridgeTarget,
    fetchFreshPreview,
    fetchLibPreview,
    fetchRemixes,
    loadBridgeTarget,
    type RemixItem,
} from '/@/renderer/features/ndlb/bridge';
import {
    FetchAction,
    FetchWord,
    fetchWord,
    InLibraryMark,
} from '/@/renderer/features/ndlb/fetch-button';
import { startFetch, useFetchState } from '/@/renderer/features/ndlb/fetch-registry';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { useCurrentServer } from '/@/renderer/store';
import { Spinner } from '/@/shared/components/spinner/spinner';

export interface RemixTarget {
    artist: string;
    title: string;
}

/** A long track is a DJ set / continuous mix, not a song with remixes: no golden R for it. */
export const REMIX_MAX_TRACK_MS = 15 * 60 * 1000;

/** True when a track is short enough to be worth a remix lookup (unknown length counts as yes). */
export const remixEligible = (durationMs?: null | number): boolean =>
    !durationMs || durationMs < REMIX_MAX_TRACK_MS;

type RemixSort = 'az' | 'library' | 'newest' | 'short';

const REMIX_SORTS: [RemixSort, string, string][] = [
    ['library', 'Library first', 'Owned variants first, then by source'],
    ['newest', 'Newest', 'Newest release year first (rows without a year sink)'],
    ['az', 'A–Z', 'Title, alphabetical'],
    ['short', 'Shortest', 'Shortest variant first'],
];

const sortRemixes = (rows: RemixItem[], sort: RemixSort): RemixItem[] => {
    const rank = (r: RemixItem): number => (r.owned ? 0 : r.preview ? 1 : 2);
    const list = [...rows];

    if (sort === 'az') {
        return list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    }
    if (sort === 'short') {
        return list.sort(
            (a, b) =>
                rank(a) - rank(b) ||
                (a.durationMs || 0) - (b.durationMs || 0) ||
                (a.title || '').localeCompare(b.title || ''),
        );
    }
    if (sort === 'newest') {
        return list.sort(
            (a, b) =>
                rank(a) - rank(b) ||
                (b.year || '').localeCompare(a.year || '') ||
                (a.title || '').localeCompare(b.title || ''),
        );
    }

    return list.sort((a, b) => rank(a) - rank(b) || (a.title || '').localeCompare(b.title || ''));
};

/** Lowercase, accent-folded, punctuation-free key. */
const normKey = (value: string): string =>
    (value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

/** Base title: the part before a bracketed note ("Song (Club Mix)" -> "song"). */
const baseTitle = (title: string): string =>
    normKey((title || '').replace(/[([].[^)\]]*[)\]]/g, ' '));

/** Golden R button: opens the Remix window, or fetches one variant into the library. */
export const RemixRButton = ({
    label,
    onOpen,
    title,
}: {
    label?: string;
    onOpen: () => void;
    title?: string;
}) => (
    <button
        aria-label={label || `Remixes of ${title || 'this track'}`}
        className={styles.rButton}
        onClick={onOpen}
        title={label || `Remixes of ${title || 'this track'}`}
        type="button"
    >
        R
    </button>
);

/** Keep only real variants of THIS track (mirrors the Android dialog's filter). */
const keepVariant = (item: RemixItem, artist: string, title: string): boolean => {
    const wanted = baseTitle(title);
    const found = baseTitle(item.title || '');
    if (!wanted || !found) {
        return false;
    }
    if (found === wanted) {
        return true;
    }
    const src = normKey(artist);
    const rowArtist = normKey(item.artist || '');

    return (
        found.startsWith(wanted) &&
        Boolean(src) &&
        rowArtist.includes(src.split(' ')[0] || '\u0000')
    );
};

const RemixDialogRow = ({
    artist,
    item,
    serverId,
    target,
}: {
    /** the SEED artist (the variant is fetched under it, not under the row's own credit) */
    artist: string;
    item: RemixItem;
    serverId?: string;
    target: BridgeTarget | null;
}) => {
    const state = useFetchState(target?.baseUrl ?? '', artist, item.title);
    const done = state?.state === 'success';
    // an owned variant carries its songId (bridge, live): golden play. Just fetched: the
    // registry entry's songId. The badge is only for an owned row with no id at all.
    const songId = item.songId || (done ? state?.songId : '') || '';
    const ownedNow = Boolean(item.owned || done);

    return (
        <div className={styles.remixDialogRow}>
            <div className={styles.songCols}>
                <span className={styles.songName} title={item.title}>
                    {item.title}
                </span>
                <span className={styles.songMeta}>
                    {fetchWord(state) ? (
                        <FetchWord state={state} />
                    ) : (
                        [
                            item.artist || artist,
                            item.album,
                            item.durationMs
                                ? `${Math.floor(item.durationMs / 60000)}:${String(
                                      Math.floor((item.durationMs % 60000) / 1000),
                                  ).padStart(2, '0')}`
                                : '',
                        ]
                            .filter(Boolean)
                            .join(' · ')
                    )}
                </span>
            </div>
            <PreviewButton
                lazy={
                    target
                        ? songId
                            ? () => fetchLibPreview(target, songId)
                            : item.deezerId
                              ? () => fetchFreshPreview(target, item.deezerId as string)
                              : undefined
                        : undefined
                }
                title={item.title}
                url={item.preview}
            />
            {ownedNow ? (
                songId && serverId ? (
                    <LibraryPlayButton serverId={serverId} songId={songId} title={item.title} />
                ) : (
                    <InLibraryMark />
                )
            ) : (
                <FetchAction
                    hint={`Download ${item.title}`}
                    onClick={() => {
                        if (target) {
                            void startFetch(target, artist, item.title);
                        }
                    }}
                    state={state}
                />
            )}
        </div>
    );
};

export const RemixWindow = ({ artist, onClose, title }: RemixTarget & { onClose: () => void }) => {
    const server = useCurrentServer();
    const queryClient = useQueryClient();
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [sort, setSort] = useState<RemixSort>('library');
    const [reloading, setReloading] = useState(false);
    const [reloadError, setReloadError] = useState('');

    useEffect(() => {
        let cancelled = false;

        loadBridgeTarget(server?.url).then((resolved) => {
            if (!cancelled) {
                setTarget(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [server?.url]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('keydown', onKey);

        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const remixKey = ['ndlb', 'remixes', target?.baseUrl, title, artist];

    const remixQuery = useQuery({
        enabled: !!target && !!title,
        queryFn: ({ signal }) =>
            fetchRemixes(target as BridgeTarget, title, artist, 20, { signal }),
        queryKey: remixKey,
        // a cold remix answer comes back pending: the bridge fills it in the background
        refetchInterval: (query) =>
            (query.state.data as undefined | { pending?: boolean })?.pending ? 2500 : false,
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    /** Manual reload: refresh=1 makes the bridge re-run its sources; drop the old list first. */
    const reload = useCallback(async () => {
        if (!target || reloading) {
            return;
        }
        setReloading(true);
        setReloadError('');
        // the same key remixQuery uses (baseUrl is defined here: target was resolved). The old list
        // is not written away: `searching` hides the rows while the fan-out runs (setQueryData with
        // undefined is ignored by react-query v5, and removing the query would refetch it once more
        // through the active observer).
        const key = ['ndlb', 'remixes', target.baseUrl, title, artist];
        try {
            const res = await fetchRemixes(target, title, artist, 20, { refresh: true });
            queryClient.setQueryData(key, res);
        } catch (err) {
            setReloadError(err instanceof Error ? err.message : 'Remix search failed');
        } finally {
            setReloading(false);
        }
    }, [artist, queryClient, reloading, target, title]);

    const items = sortRemixes(
        (remixQuery.data?.items ?? []).filter((it) => keepVariant(it, artist, title)),
        sort,
    );
    const searching = reloading || Boolean(remixQuery.data?.pending && items.length === 0);

    return (
        <div
            aria-label={`Remixes of ${title}`}
            aria-modal="true"
            className={styles.remixOverlay}
            onClick={onClose}
            role="dialog"
        >
            <div className={styles.remixWindow} onClick={(e) => e.stopPropagation()}>
                <div className={styles.remixHeader}>
                    <div className={styles.remixHeaderText}>
                        <span className={styles.remixHeaderTitle}>Remixes</span>
                        <span className={styles.remixHeaderSub}>
                            {title}
                            {artist ? ` · ${artist}` : ''}
                        </span>
                    </div>
                    <button
                        aria-label="Reload remixes"
                        className={styles.remixClose}
                        disabled={!target || reloading}
                        onClick={reload}
                        title="Search again: the bridge re-runs its sources (refresh=1)"
                        type="button"
                    >
                        ↻
                    </button>
                    <button
                        aria-label="Close remixes"
                        className={styles.remixClose}
                        onClick={onClose}
                        type="button"
                    >
                        ✕
                    </button>
                </div>
                <div className={styles.remixBody}>
                    {target === undefined || (remixQuery.isLoading && !reloading) ? (
                        <Spinner container size={20} />
                    ) : target === null ? (
                        <span className={styles.empty}>No bridge configured.</span>
                    ) : reloadError ? (
                        <span className={styles.requestError}>
                            Remixes lookup failed: {reloadError}
                        </span>
                    ) : remixQuery.error || remixQuery.data?.error ? (
                        <span className={styles.requestError}>
                            Remixes lookup failed:{' '}
                            {remixQuery.error instanceof Error
                                ? remixQuery.error.message
                                : remixQuery.data?.error}
                        </span>
                    ) : searching ? (
                        <div className={styles.info}>
                            <Spinner size={16} /> Searching… the bridge fans out its sources; this
                            can take a minute.
                        </div>
                    ) : items.length === 0 ? (
                        <span className={styles.empty}>No remixes found for this track.</span>
                    ) : (
                        <>
                            <div className={styles.chipRow}>
                                {REMIX_SORTS.map(([key, label, hint]) => (
                                    <button
                                        className={`${styles.chip} ${
                                            sort === key ? styles.chipActive : ''
                                        }`}
                                        key={key}
                                        onClick={() => setSort(key)}
                                        title={hint}
                                        type="button"
                                    >
                                        {label}
                                    </button>
                                ))}
                                <span className={styles.source}>
                                    {items.length} variant{items.length === 1 ? '' : 's'}
                                </span>
                            </div>
                            <div className={styles.remixRows}>
                                {items.map((rx) => (
                                    <RemixDialogRow
                                        artist={artist}
                                        item={rx}
                                        key={`${rx.title}|${rx.artist}`}
                                        serverId={server?.id}
                                        target={target}
                                    />
                                ))}
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default RemixWindow;
