/**
 * 30-second preview button for Discover pages (top songs, charts, remixes).
 *
 * Plays the snippet URL (Deezer / iTunes preview mp3/m4a) in a plain HTMLAudioElement inside the
 * renderer: the mpv playback engine is untouched and nothing is written to the library. Only one
 * preview plays at a time (module-level current audio), and a preview stops when its button
 * unmounts (route change, row collapse).
 *
 * Preview vs. the main player (mirrors the phone lane, Tempus ndlb.15): a preview never plays on
 * top of real playback. Starting a preview pauses the main player, and the main player starting
 * playback (from anywhere in the app) stops the preview — one audio feed at a time, in either
 * direction.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import styles from './discover.module.css';

import { usePlayerStoreBase } from '/@/renderer/store';
import { PlayerStatus } from '/@/shared/types/types';

let currentAudio: HTMLAudioElement | null = null;
let currentStop: (() => void) | null = null;
let playerWatcher: (() => void) | null = null;

/** Stop whatever preview is playing and clear the shared slot. */
const stopCurrentPreview = () => {
    if (currentStop) {
        currentStop();
    }
    if (currentAudio) {
        currentAudio.pause();
    }
    currentAudio = null;
    currentStop = null;
};

/**
 * Watch the main player's status once: when real playback starts (any row, any page), the
 * preview stops so the two audio feeds never overlap.
 */
const watchMainPlayer = () => {
    if (playerWatcher) {
        return;
    }

    playerWatcher = usePlayerStoreBase.subscribe(
        (state) => state.player.status,
        (status) => {
            if (status === PlayerStatus.PLAYING) {
                stopCurrentPreview();
            }
        },
    );
};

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
    const [looking, setLooking] = useState(false);
    const mine = useRef<HTMLAudioElement | null>(null);
    const timer = useRef<null | number>(null);
    const mounted = useRef(true);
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
        if (audio && currentAudio === audio) {
            currentAudio = null;
            currentStop = null;
        }
        setPlaying(false);
    }, []);

    useEffect(() => {
        mounted.current = true;

        return () => {
            mounted.current = false;
            if (timer.current !== null) {
                window.clearTimeout(timer.current);
                timer.current = null;
            }
            const audio = mine.current;

            if (audio) {
                audio.pause();
            }
            if (audio && currentAudio === audio) {
                currentAudio = null;
                currentStop = null;
            }
            mine.current = null;
        };
    }, []);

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
        if (looking) {
            return;
        }
        if (playing) {
            stopMine();

            return;
        }
        // Resolving a URL is a bridge round trip: show it on the button and lock it, so a slow
        // bridge cannot be clicked twice into two overlapping previews.
        setLooking(true);
        let resolvedUrl: null | string;
        try {
            resolvedUrl = lazy ? (await lazy().catch(() => null)) || url || null : url || null;
        } finally {
            if (mounted.current) {
                setLooking(false);
            }
        }
        if (!mounted.current) {
            // the route changed while the URL was in flight: an Audio created now would have no
            // owner and the unmount cleanup has already run, so it would play to the end
            return;
        }

        if (currentStop) {
            // tell the other button it stopped: its state would otherwise keep showing the stop icon
            currentStop();
        }
        if (currentAudio) {
            currentAudio.pause();
        }
        // one audio feed at a time: pause the main player (status flips to PAUSED synchronously)
        const player = usePlayerStoreBase.getState();
        if (player.player.status === PlayerStatus.PLAYING) {
            player.mediaPause();
        }
        watchMainPlayer();
        startWith(resolvedUrl);
    };

    return (
        <button
            aria-label={
                looking
                    ? 'Looking up the preview'
                    : playing
                      ? 'Stop preview'
                      : 'Play 30 second preview'
            }
            className={styles.previewBtn}
            disabled={looking}
            onClick={toggle}
            title={
                looking
                    ? 'Looking up the preview…'
                    : playing
                      ? 'Stop preview'
                      : `Play 30 s preview${title ? `: ${title}` : ''}`
            }
            type="button"
        >
            {looking ? '…' : playing ? '■' : '▶'}
        </button>
    );
};
