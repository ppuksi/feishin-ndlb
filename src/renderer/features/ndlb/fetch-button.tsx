/**
 * Download-icon fetch button, used for every song and mix that can be fetched.
 *
 * One icon everywhere (⇩ when missing, … while working, ✓ when fetched) instead of a text
 * "Fetch" button, in the same 24 px slot as the preview and the golden play button.
 *
 * The state WORD is a separate piece (`FetchWord`), because the action slot is 24 px wide: it
 * goes in the row's meta line, where the whole row's width is available to it. Port of tempus
 * `NdlbFetches.attach` + `NdlbActions.fetching(ctx, act, status)`: the lane's own status
 * ("Queued…", "Searching…", "Downloading…", the failure reason, "Added, waiting for the
 * library…") is the registry's word (fetch-registry.ts), so a row reads the same on every screen
 * and never just sits on a silent glyph.
 */
import type { FetchProgress } from '/@/renderer/features/ndlb/fetch-registry';

import styles from '/@/renderer/features/ndlb/discover.module.css';

interface FetchButtonProps {
    busy?: boolean;
    disabled?: boolean;
    done?: boolean;
    /** hover text, e.g. "Download <title>" (or the job message while running) */
    hint?: string;
    onClick: () => void;
}

export const FetchButton = ({ busy, disabled, done, hint, onClick }: FetchButtonProps) => {
    const tip = hint || 'Download';

    return (
        <button
            aria-label={tip}
            className={styles.fetchIconBtn}
            disabled={disabled || busy || done}
            onClick={onClick}
            title={tip}
            type="button"
        >
            {busy ? '…' : done ? '✓' : '⇩'}
        </button>
    );
};

export default FetchButton;

/**
 * The word a row shows for its fetch, or '' when the row has nothing to add: a success that
 * already carries the songId paints the golden play button, so no word is needed for it.
 */
export const fetchWord = (state?: FetchProgress): string => {
    if (!state) {
        return '';
    }
    if (state.state === 'success' && state.songId) {
        return '';
    }

    return state.label;
};

interface FetchActionProps {
    disabled?: boolean;
    /** hover text when the row is idle, e.g. "Download <title>" */
    hint: string;
    onClick: () => void;
    /** the registry entry for this track: undefined when nothing was ever asked for it */
    state?: FetchProgress;
}

/**
 * A row's fetch icon. Runs in three states like the tempus row did: ⇩ idle, ⇩ disabled with the
 * lane's word in the meta line while the job is in flight, and ⇩ back with the reason in red
 * when it failed (or ✓ "Downloaded" while the library index catches up).
 */
export const FetchAction = ({ disabled, hint, onClick, state }: FetchActionProps) => {
    const pending = state?.state === 'pending';
    const error = state?.state === 'error';
    const done = state?.state === 'success';
    const tip = pending || error ? state?.label || 'Download' : hint;

    return (
        <button
            aria-label={tip}
            className={styles.fetchIconBtn}
            disabled={disabled || pending || done}
            onClick={onClick}
            title={state?.detail || tip}
            type="button"
        >
            {done ? '✓' : '⇩'}
        </button>
    );
};

/** The registry's word for a row's fetch, in the row's meta line (full width, ellipsized there). */
export const FetchWord = ({ state }: { state?: FetchProgress }) => {
    const word = fetchWord(state);
    if (!word) {
        return null;
    }

    return (
        <span
            className={state?.state === 'error' ? styles.fetchWordError : styles.fetchWord}
            title={state?.detail || word}
        >
            {word}
        </span>
    );
};

/** Compact "owned, no playable id" mark for row slots (replaces the wide In library badge). */
export const InLibraryMark = () => (
    <span aria-label="In library" className={styles.inLibMark} title="In library">
        ✓
    </span>
);
