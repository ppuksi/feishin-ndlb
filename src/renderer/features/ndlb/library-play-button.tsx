/**
 * Golden "play from your library" button for Discover rows whose song we already own.
 *
 * The row's preview button stays for the 30 s snippet; this button plays the real library file
 * through the main player (mpv): it resolves the Navidrome song id to a Song and starts it at the
 * front of the queue, which also stops any running preview (preview-button watches the player).
 */
import { useCallback, useState } from 'react';

import styles from './discover.module.css';

import { api } from '/@/renderer/api';
import { usePlayerStore } from '/@/renderer/store';

export const LibraryPlayButton = ({
    serverId,
    songId,
    title,
}: {
    serverId?: string;
    songId?: string;
    title?: string;
}) => {
    const [busy, setBusy] = useState(false);

    const play = useCallback(async () => {
        if (!serverId || !songId || busy) {
            return;
        }
        setBusy(true);
        try {
            const song = await api.controller.getSongDetail({
                apiClientProps: { serverId },
                query: { id: songId },
            });
            if (song) {
                usePlayerStore.getState().setQueue([song], 0);
            }
        } catch {
            // a failed resolve leaves the row on its preview button; nothing to undo
        } finally {
            setBusy(false);
        }
    }, [busy, serverId, songId]);

    if (!serverId || !songId) {
        return null;
    }

    return (
        <button
            aria-label={`Play ${title || 'this song'} from your library`}
            className={styles.libraryPlayBtn}
            disabled={busy}
            onClick={play}
            title={`In your library — play ${title || 'this song'}`}
            type="button"
        >
            ▶
        </button>
    );
};
