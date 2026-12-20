import type { TracklistResponse } from '/@/renderer/features/ndlb/bridge';

/**
 * Tracklist panel: what is actually in the mix.
 *
 * Shared by the DJ Sets page (owned sets: Navidrome tracks, or 1001Tracklists / the video
 * description when the set is one continuous file) and the full-mix search rows.
 *
 * Every line renders the shared TrackRow (same as Charts, Discover top songs and the search
 * block): clickable artist, 30 s preview, remixes, Fetch / golden play when owned. The bridge
 * enriches 1001Tracklists and description lines with Deezer preview/cover + ownership, so the
 * rows carry the same data as the chart rows.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import styles from './discover.module.css';

import { type BridgeTarget, loadBridgeTarget } from '/@/renderer/features/ndlb/bridge';
import { type RemixTarget, RemixWindow } from '/@/renderer/features/ndlb/remix-window';
import { type FetchProgress, fetchSingleTrack } from '/@/renderer/features/ndlb/song-fetch';
import { TrackRow, type TrackRowData } from '/@/renderer/features/ndlb/track-row';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Spinner } from '/@/shared/components/spinner/spinner';

export interface TracklistState {
    data?: TracklistResponse;
    error?: string;
    state: 'done' | 'error' | 'loading';
}

/** 1001Tracklists text arrives HTML-escaped, sometimes with ALL-CAPS entity names
 * ("TI&EUML;STO"): decode classic entities, then retry the named ones lowercased. */
const decodeEntities = (value: string): string => {
    if (!value || !value.includes('&')) {
        return value;
    }
    const el = document.createElement('textarea');
    el.innerHTML = value;
    const out = el.value;

    if (!/&[A-Z][A-Za-z0-9]{1,8};/.test(out)) {
        return out;
    }

    return out.replace(/&([A-Z][A-Za-z0-9]{1,8});/g, (match, name: string) => {
        el.innerHTML = `&${name.toLowerCase()};`;
        const decoded = el.value;

        return decoded === `&${name.toLowerCase()};` ? match : decoded;
    });
};

export const TracklistPanel = ({ state }: { state: TracklistState }) => {
    const server = useCurrentServer();
    const navigate = useNavigate();
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [rowStates, setRowStates] = useState<Record<string, FetchProgress>>({});
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);
    const busy = useRef<Record<string, boolean>>({});
    const generations = useRef<Record<string, number>>({});
    const alive = useRef(true);

    useEffect(() => {
        alive.current = true;

        return () => {
            alive.current = false;
        };
    }, []);

    useEffect(() => {
        let cancelled = false;

        loadBridgeTarget(server?.url).then((resolved) => {
            if (!cancelled) {
                setTarget(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [server?.url]);

    const fetchRow = useCallback(
        async (rowKey: string, artist: string, title: string) => {
            if (!target || busy.current[rowKey]) {
                return;
            }

            busy.current[rowKey] = true;
            const generation = (generations.current[rowKey] ?? 0) + 1;
            generations.current[rowKey] = generation;
            const isAlive = () => alive.current && generations.current[rowKey] === generation;

            try {
                await fetchSingleTrack(
                    target,
                    artist,
                    title,
                    (next) => {
                        if (isAlive()) {
                            setRowStates((prev) => ({ ...prev, [rowKey]: next }));
                        }
                    },
                    isAlive,
                );
            } finally {
                busy.current[rowKey] = false;
            }
        },
        [target],
    );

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
                    <span className={styles.info}> · {decodeEntities(data.title)}</span>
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
            <div className={styles.tracklistRows}>
                {lines.map((line, idx) => {
                    const artist = decodeEntities((line.artist || '').trim());
                    const title = decodeEntities((line.title || '').trim());
                    const rowKey = `${line.n ?? line.time ?? idx}|${artist}|${title}`;
                    const row: TrackRowData = {
                        album: line.album,
                        artist,
                        cover: line.cover,
                        cue: line.time,
                        deezerId: line.deezerId,
                        durationMs:
                            line.durationMs ??
                            (line.durationSec ? line.durationSec * 1000 : undefined),
                        owned: line.owned,
                        preview: line.preview,
                        rank: line.n ?? idx + 1,
                        songId: line.songId,
                        title,
                    };

                    return (
                        <TrackRow
                            key={rowKey}
                            onFetch={
                                artist && title ? () => fetchRow(rowKey, artist, title) : undefined
                            }
                            onOpenArtist={(name) =>
                                navigate(
                                    `${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(
                                        name,
                                    )}`,
                                )
                            }
                            onRemix={(remixArtist, remixTitle) =>
                                setRemixTarget({ artist: remixArtist, title: remixTitle })
                            }
                            row={row}
                            serverId={server?.id}
                            state={rowStates[rowKey]}
                            target={target ?? null}
                        />
                    );
                })}
            </div>
            {remixTarget ? (
                <RemixWindow
                    artist={remixTarget.artist}
                    onClose={() => setRemixTarget(null)}
                    title={remixTarget.title}
                />
            ) : null}
        </div>
    );
};

export default TracklistPanel;
