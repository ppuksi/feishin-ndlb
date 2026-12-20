import type { TracklistResponse } from '/@/renderer/features/ndlb/bridge';

/**
 * Tracklist panel: what is actually in the mix.
 *
 * Shared by the DJ Sets page (owned sets: Navidrome tracks, or the video description when the set
 * is one continuous file) and the full-mix search rows (YouTube: the video's own description).
 */
import styles from './discover.module.css';

import { formatDur } from '/@/renderer/features/ndlb/mix-utils';
import { Spinner } from '/@/shared/components/spinner/spinner';

export interface TracklistState {
    data?: TracklistResponse;
    error?: string;
    state: 'done' | 'error' | 'loading';
}

export const TracklistPanel = ({ state }: { state: TracklistState }) => {
    if (state.state === 'loading') {
        return (
            <div className={styles.tracklistPanel}>
                <Spinner container size={18} />{' '}
                <span className={styles.info}>Looking for the tracklist…</span>
            </div>
        );
    }

    if (state.state === 'error') {
        return (
            <div className={styles.tracklistPanel}>
                <span className={styles.requestError}>
                    Tracklist lookup failed: {state.error || 'unknown error'}
                </span>
            </div>
        );
    }

    const data = state.data;
    const lines = data?.lines ?? [];
    const source = data?.source || 'none';

    if (lines.length === 0) {
        return (
            <div className={styles.tracklistPanel}>
                <div className={styles.tracklistHead}>No tracklist</div>
                <div className={styles.tracklistEmpty}>
                    {data?.note ||
                        'Neither the library nor the video description carries a tracklist for this set.'}
                </div>
            </div>
        );
    }

    return (
        <div className={styles.tracklistPanel}>
            <div className={styles.tracklistHead}>
                Tracklist · {lines.length} track{lines.length === 1 ? '' : 's'} ·{' '}
                {source === 'library'
                    ? 'library tracks'
                    : source === '1001tracklists'
                      ? '1001Tracklists'
                      : 'from the video description'}
                {data?.title && source === '1001tracklists' ? (
                    <span className={styles.info}> · {data.title}</span>
                ) : null}
                {data?.url ? (
                    <>
                        {' · '}
                        <a
                            className={styles.textLink}
                            href={data.url}
                            rel="noreferrer"
                            target="_blank"
                        >
                            source
                        </a>
                    </>
                ) : null}
            </div>
            <ol className={styles.tracklist}>
                {lines.map((line, idx) => (
                    <li key={`${line.n ?? line.time ?? idx}|${line.title || ''}`}>
                        <span className={styles.tracklistNum}>
                            {line.n ?? line.time ?? idx + 1}
                        </span>
                        <span className={styles.tracklistArtist}>{line.artist}</span>
                        <span className={styles.tracklistSep}> — </span>
                        <span className={styles.tracklistTitle}>{line.title}</span>
                        {line.durationSec ? (
                            <span className={styles.tracklistDur}>
                                {' '}
                                · {formatDur(line.durationSec)}
                            </span>
                        ) : null}
                    </li>
                ))}
            </ol>
        </div>
    );
};

export default TracklistPanel;
