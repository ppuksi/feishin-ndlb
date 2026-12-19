/**
 * Golden "play this album from your library" button (DJ set rows that are already owned).
 *
 * Resolves the Navidrome album's songs and starts them in the main player (mpv) at the front of
 * the queue. Same gold button as the track-level LibraryPlayButton, one level up.
 */
import { useCallback, useState } from 'react';

import styles from './discover.module.css';

import { api } from '/@/renderer/api';
import { usePlayerStore } from '/@/renderer/store';
import { SongListSort, SortOrder } from '/@/shared/types/domain-types';

export const LibraryAlbumPlayButton = ({
    albumId,
    serverId,
    title,
}: {
    albumId?: string;
    serverId?: string;
    title?: string;
}) => {
    const [busy, setBusy] = useState(false);

    const play = useCallback(async () => {
        if (!serverId || !albumId || busy) {
            return;
        }
        setBusy(true);
        try {
            const res = await api.controller.getSongList({
                apiClientProps: { serverId },
                query: {
                    albumIds: [albumId],
                    limit: -1,
                    sortBy: SongListSort.ALBUM,
                    sortOrder: SortOrder.ASC,
                    startIndex: 0,
                },
            });
            const songs = res?.items ?? [];
            if (songs.length > 0) {
                usePlayerStore.getState().setQueue(songs, 0);
            }
        } catch {
            // a failed resolve leaves the row as a plain link; nothing to undo
        } finally {
            setBusy(false);
        }
    }, [albumId, busy, serverId]);

    if (!serverId || !albumId) {
        return null;
    }

    return (
        <button
            aria-label={`Play ${title || 'this DJ set'} from your library`}
            className={styles.libraryPlayBtn}
            disabled={busy}
            onClick={play}
            title={`In your library — play ${title || 'this DJ set'}`}
            type="button"
        >
            ▶
        </button>
    );
};
