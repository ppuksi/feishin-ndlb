import type { FetchProgress } from '/@/renderer/features/ndlb/fetch-registry';

/**
 * One track row, the same everywhere (Discover artist top songs, Charts, the genre dive, the
 * tracklist panel).
 *
 * The owner's rule: Discover is the reference layout — cover, clickable title and artist,
 * golden R (remixes, hidden on long DJ sets), 30 s preview, and the action on the right is a
 * golden play button when the track is owned, Fetch when it is not. Charts and the genre page
 * used to invent their own row (no cover, "In library" badge instead of a play button, title
 * jumping to the artist); both now render this component.
 *
 * The fetch state comes from the shared registry (fetch-registry.ts), NOT from props: the row
 * subscribes to the entry for its own track, so a fetch started on one page reads the same on
 * every other page and survives the row unmounting. `state` stays as an explicit override for
 * a caller that knows better; `onFetch` overrides what the click does (default: start the
 * registry job for this row's artist + title).
 */
import {
    type BridgeTarget,
    fetchFreshPreview,
    fetchLibPreview,
} from '/@/renderer/features/ndlb/bridge';
import styles from '/@/renderer/features/ndlb/discover.module.css';
import { FetchButton, InLibraryMark } from '/@/renderer/features/ndlb/fetch-button';
import { startFetch, useFetchState } from '/@/renderer/features/ndlb/fetch-registry';
import { LibraryPlayButton } from '/@/renderer/features/ndlb/library-play-button';
import { lookupOwnedSong } from '/@/renderer/features/ndlb/owned-cache';
import { PreviewButton } from '/@/renderer/features/ndlb/preview-button';
import { remixEligible, RemixRButton } from '/@/renderer/features/ndlb/remix-window';

export interface TrackRowData {
    album?: string;
    artist?: string;
    cover?: string;
    /** cue stamp shown before the title (tracklist rows: "01:10") */
    cue?: string;
    deezerId?: string;
    durationMs?: number;
    owned?: boolean;
    preview?: string;
    rank?: number;
    songId?: string;
    title: string;
}

interface TrackRowProps {
    /** Discover album page for the title/album click (discography title match), when known */
    albumMbid?: string;
    /** the credit the single-song lane is asked for (defaults to the row's own artist) */
    fetchArtist?: string;
    /** hide the Fetch button (a chart that cannot be fetched from this lane) */
    hideFetch?: boolean;
    onFetch?: () => void;
    onOpenAlbum?: (mbid: string) => void;
    onOpenArtist?: (name: string) => void;
    onRemix?: (artist: string, title: string) => void;
    row: TrackRowData;
    serverId?: string;
    /** explicit fetch state (normally the registry entry for this row's track) */
    state?: FetchProgress;
    target?: BridgeTarget | null;
}

export const TrackRow = ({
    albumMbid,
    fetchArtist,
    hideFetch,
    onFetch,
    onOpenAlbum,
    onOpenArtist,
    onRemix,
    row,
    serverId,
    state: stateOverride,
    target,
}: TrackRowProps) => {
    const artistName = fetchArtist ?? row.artist ?? '';
    // one registry entry per track: every row for this track reads the same state
    const registryState = useFetchState(artistName, row.title);
    const state = stateOverride ?? registryState;

    const owned = Boolean(row.owned);
    // a just-fetched row carries its songId in the fetch state: same golden play, no "In library"
    // badge (the badge is only for an owned row whose id we do not have)
    const fetchedSongId = state?.state === 'success' ? state.songId : undefined;
    // a fetch that landed on this client a moment ago is remembered in localStorage: the bridge
    // list payload may still say owned:false (its per-artist map is cached), so the row must not
    // fall back to the download button when the page is opened again
    const knownSongId = fetchedSongId || row.songId;
    const rememberedSongId = knownSongId ? '' : lookupOwnedSong(row.artist || '', row.title);
    const playSongId = knownSongId || rememberedSongId || '';
    const playable = Boolean(playSongId);
    const pending = state?.state === 'pending';
    const done = state?.state === 'success';
    const canRemix = Boolean(onRemix) && remixEligible(row.durationMs);
    const canFetch = Boolean(onFetch) || Boolean(target);

    const triggerFetch = () => {
        if (onFetch) {
            onFetch();
            return;
        }
        if (target) {
            void startFetch(target, artistName, row.title);
        }
    };

    return (
        <div className={styles.trackRow}>
            {row.rank ? <span className={styles.trackRank}>{row.rank}</span> : null}
            {row.cue ? <span className={styles.trackCue}>{row.cue}</span> : null}
            {row.cover ? (
                <img
                    alt=""
                    className={styles.trackCover}
                    loading="lazy"
                    onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
                    }}
                    src={row.cover}
                />
            ) : (
                <div className={styles.trackCoverEmpty} />
            )}
            <div className={styles.songCols}>
                {albumMbid && onOpenAlbum ? (
                    <button
                        className={`${styles.songName} ${styles.textLink}`}
                        onClick={() => onOpenAlbum(albumMbid)}
                        title={`Open ${row.album || row.title}`}
                        type="button"
                    >
                        {row.title}
                    </button>
                ) : onOpenArtist && row.artist ? (
                    <button
                        className={`${styles.songName} ${styles.textLink}`}
                        onClick={() => onOpenArtist(row.artist as string)}
                        title={`Open ${row.artist}: albums, top songs, remixes and DJ sets`}
                        type="button"
                    >
                        {row.title}
                    </button>
                ) : (
                    <span className={styles.songName} title={row.title}>
                        {row.title}
                    </span>
                )}
                <span className={styles.songMeta}>
                    {row.artist ? (
                        onOpenArtist ? (
                            <button
                                className={`${styles.textLink} ${styles.metaLink}`}
                                onClick={() => onOpenArtist(row.artist as string)}
                                title={`Open ${row.artist}: albums, top songs, remixes and DJ sets`}
                                type="button"
                            >
                                {row.artist}
                            </button>
                        ) : (
                            row.artist
                        )
                    ) : null}
                    {row.artist && row.album ? ' · ' : ''}
                    {row.album && albumMbid && onOpenAlbum ? (
                        <button
                            className={`${styles.textLink} ${styles.metaLink}`}
                            onClick={() => onOpenAlbum(albumMbid)}
                            title={`Open ${row.album}`}
                            type="button"
                        >
                            {row.album}
                        </button>
                    ) : (
                        row.album || ''
                    )}
                </span>
            </div>
            <span className={styles.trackSlot}>
                {canRemix && onRemix ? (
                    <RemixRButton
                        onOpen={() => onRemix(row.artist || '', row.title)}
                        title={row.title}
                    />
                ) : null}
            </span>
            <span className={styles.trackSlot}>
                <PreviewButton
                    lazy={
                        target
                            ? playable
                                ? () => fetchLibPreview(target, playSongId as string)
                                : row.deezerId
                                  ? () => fetchFreshPreview(target, row.deezerId as string)
                                  : undefined
                            : undefined
                    }
                    maxSeconds={playSongId ? 30 : row.deezerId ? undefined : 30}
                    title={row.title}
                    url={row.preview}
                />
            </span>
            <span className={styles.trackAction}>
                {playable ? (
                    <LibraryPlayButton serverId={serverId} songId={playSongId} title={row.title} />
                ) : owned ? (
                    // owned but no songId to play: never fall through to Fetch and pull a second copy
                    <InLibraryMark />
                ) : !hideFetch && canFetch ? (
                    <FetchButton
                        busy={pending}
                        done={done}
                        hint={`Download ${row.title}`}
                        onClick={triggerFetch}
                    />
                ) : null}
            </span>
            {state?.state === 'error' ? (
                <span className={styles.requestError}>{state.label}</span>
            ) : null}
        </div>
    );
};

export default TrackRow;
