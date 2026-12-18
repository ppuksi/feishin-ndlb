/**
 * 30-second preview button for Discover pages (top songs, charts, remixes).
 *
 * Plays the snippet URL (Deezer / iTunes preview mp3/m4a) in a plain HTMLAudioElement inside the
 * renderer: the mpv playback engine is untouched and nothing is written to the library. Only one
 * preview plays at a time (module-level current audio), and a preview stops when its button
 * unmounts (route change, row collapse).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import styles from './discover.module.css';

let currentAudio: HTMLAudioElement | null = null;
let currentStop: (() => void) | null = null;

export const PreviewButton = ({
    lazy,
    maxSeconds,
    title,
    url,
}: {
    lazy?: () => Promise<null | string>;
    maxSeconds?: number;
    title?: string;
    url?: string;
}) => {
    const [playing, setPlaying] = useState(false);
    const mine = useRef<HTMLAudioElement | null>(null);
    const timer = useRef<number | null>(null);
    const stopMine = useCallback(() => {
        const audio = mine.current;

        if (timer.current !== null) {
            window.clearTimeout(timer.current);
            timer.current = null;
        }
        if (audio) {
            audio.pause();
        }
        mine.current = null;
        if (currentStop === stopMine) {
            currentAudio = null;
            currentStop = null;
        }
        setPlaying(false);
    }, []);

    useEffect(() => {
        return () => {
            if (timer.current !== null) {
                window.clearTimeout(timer.current);
                timer.current = null;
            }
            const audio = mine.current;

            if (audio) {
                audio.pause();
            }
            if (currentStop === stopMine) {
                currentAudio = null;
                currentStop = null;
            }
            mine.current = null;
        };
    }, [stopMine]);

    if (!url && !lazy) {
        return null;
    }

    const startWith = (resolvedUrl: null | string) => {
        if (!resolvedUrl) {
            setPlaying(false);

            return;
        }
        const audio = new window.Audio(resolvedUrl);
        mine.current = audio;
        currentAudio = audio;
        currentStop = stopMine;
        audio.onended = () => stopMine();
        audio.onerror = () => stopMine();
        if (maxSeconds && maxSeconds > 0) {
            // library previews are the full track stream (64 kbps mp3): stop at 30 s client-side
            timer.current = window.setTimeout(() => stopMine(), maxSeconds * 1000);
        }
        audio
            .play()
            .then(() => setPlaying(true))
            .catch(() => setPlaying(false));
    };

    const toggle = async () => {
        if (playing) {
            stopMine();

            return;
        }
        const resolvedUrl = lazy ? (await lazy().catch(() => null)) || url || null : url || null;

        if (currentStop) {
            // tell the other button it stopped: its state would otherwise keep showing the stop icon
            currentStop();
        }
        if (currentAudio) {
            currentAudio.pause();
        }
        startWith(resolvedUrl);
    };

    return (
        <button
            aria-label={playing ? 'Stop preview' : 'Play 30 second preview'}
            className={styles.previewBtn}
            onClick={toggle}
            title={playing ? 'Stop preview' : `Play 30 s preview${title ? `: ${title}` : ''}`}
            type="button"
        >
            {playing ? '■' : '▶'}
        </button>
    );
};
