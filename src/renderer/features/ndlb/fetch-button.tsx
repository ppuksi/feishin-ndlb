/**
 * Download-icon fetch button, used for every song and mix that can be fetched.
 *
 * One icon everywhere (⇩ when missing, … while working, ✓ when fetched) instead of a text
 * "Fetch" button, in the same 24 px slot as the preview and the golden play button.
 */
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
