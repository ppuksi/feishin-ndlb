/**
 * 30-second preview button for Discover pages (top songs, charts, remixes).
 *
 * Plays the snippet URL (Deezer / iTunes preview mp3/m4a) in a plain HTMLAudioElement inside the
 * renderer: the mpv playback engine is untouched and nothing is written to the library. Only one
 * preview plays at a time (module-level current audio), and a preview stops when its button
 * unmounts (route change, row collapse).
 */
import { useEffect, useRef, useState } from 'react';

import styles from './discover.module.css';

let currentAudio: HTMLAudioElement | null = null;

export const PreviewButton = ({ title, url }: { title?: string; url?: string }) => {
    const [playing, setPlaying] = useState(false);
    const mine = useRef<HTMLAudioElement | null>(null);

    useEffect(() => {
        return () => {
            const audio = mine.current;

            if (audio) {
                audio.pause();
                if (currentAudio === audio) {
                    currentAudio = null;
                }
                mine.current = null;
            }
        };
    }, []);

    if (!url) {
        return null;
    }

    const toggle = () => {
        if (playing) {
            mine.current?.pause();
            setPlaying(false);

            return;
        }
        if (currentAudio) {
            currentAudio.pause();
        }
        const audio = new window.Audio(url);
        mine.current = audio;
        currentAudio = audio;
        audio.onended = () => setPlaying(false);
        audio.onerror = () => setPlaying(false);
        audio
            .play()
            .then(() => setPlaying(true))
            .catch(() => setPlaying(false));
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
