/**
 * Debounce a fast-changing value (a search box) so the bridge is not queried per keystroke.
 *
 * `useDeferredValue` is NOT a debounce: it only deprioritises a render, so every keystroke still
 * fires the query. A 350 ms window turns "armin van buuren" from ~50 bridge calls into one.
 */
import { useEffect, useState } from 'react';

export const useDebounced = <T>(value: T, delayMs = 350): T => {
    const [debounced, setDebounced] = useState(value);

    useEffect(() => {
        const timer = window.setTimeout(() => setDebounced(value), delayMs);

        return () => window.clearTimeout(timer);
    }, [delayMs, value]);

    return debounced;
};
