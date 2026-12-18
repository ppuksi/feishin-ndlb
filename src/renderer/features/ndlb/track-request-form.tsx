/**
 * Request a single song: navidrome-lidarr-bridge POST /track -> tracklane (CT 126) -> slskd
 * (Soulseek) -> verified, tagged file into /media/pool/Music/Singles/<Artist>/, which
 * Navidrome's watcher scans in on the next pass.
 *
 * Contract (bridge route, 2026-12-18):
 *   POST /track {artist,title}  202 job accepted (poll GET /track/<id>), or 200 with a
 *                               terminal status (e.g. `done` + `already: true` when the
 *                               single is already in the library); 503 = the lane is
 *                               unconnectable (its Soulseek port-forward is down - NOT "the
 *                               song is not there"); 502 = tracklane / the guest is down.
 *   GET  /track/<id>            current job state; can be `lane_unhealthy` with HTTP 200.
 *
 * The lane's own job timeout is 600 s (TRACK_JOB_TIMEOUT), so a poll loop must stay alive
 * for ~11 minutes before giving up: a peer queue can eat most of it.
 */
import { KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';

import styles from './ndlb.module.css';

import {
    type BridgeTarget,
    fetchTrackJob,
    loadBridgeTarget,
    requestTrack,
    type TrackRequestResponse,
} from '/@/renderer/features/ndlb/bridge';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Group } from '/@/shared/components/group/group';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { TextTitle } from '/@/shared/components/text-title/text-title';
import { Text } from '/@/shared/components/text/text';
import { ServerType } from '/@/shared/types/domain-types';

const POLL_MS = 2000;
const POLL_LIMIT_MS = 11 * 60 * 1000;
const POLL_MAX_FAILURES = 5;
const POST_TIMEOUT_MS = 30000;

type Phase = 'done' | 'error' | 'idle' | 'polling' | 'submitting';

const ACTIVE_STATUSES: readonly string[] = ['downloading', 'queued', 'searching'];

const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
    });

interface TrackRequestFormProps {
    /** Prefill for the artist field: the artist page this form sits on. */
    artistName?: string;
}

export const TrackRequestForm = ({ artistName }: TrackRequestFormProps) => {
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverType = server?.type;

    // undefined = config not resolved yet, null = no bridge configured
    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [artist, setArtist] = useState(artistName ?? '');
    const [title, setTitle] = useState('');
    const [phase, setPhase] = useState<Phase>('idle');
    const [line, setLine] = useState('');

    // Generation counter: a second submit, a page change or unmount makes any in-flight
    // request/poll a no-op, so a stale answer can never overwrite what is shown.
    const runRef = useRef(0);

    useEffect(() => {
        let cancelled = false;

        loadBridgeTarget(serverUrl).then((resolved) => {
            if (!cancelled) {
                setTarget(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [serverUrl]);

    // A new artist page = a fresh form and an abandoned poll from the previous artist.
    useEffect(() => {
        runRef.current += 1;
        setArtist(artistName ?? '');
        setTitle('');
        setPhase('idle');
        setLine('');
    }, [artistName]);

    useEffect(
        () => () => {
            runRef.current += 1;
        },
        [],
    );

    const busy = phase === 'submitting' || phase === 'polling';

    const handleSubmit = useCallback(async () => {
        const wantedArtist = artist.trim();
        const wantedTitle = title.trim();

        if (!target || !wantedArtist || !wantedTitle || busy) {
            return;
        }

        const gen = ++runRef.current;
        setPhase('submitting');
        setLine('Searching Soulseek for a good copy...');

        let job: TrackRequestResponse;

        try {
            job = await requestTrack(target, wantedArtist, wantedTitle, POST_TIMEOUT_MS);
        } catch (err) {
            if (gen === runRef.current) {
                setPhase('error');
                setLine(err instanceof Error ? err.message : 'request failed');
            }

            return;
        }

        if (gen !== runRef.current) {
            return;
        }

        const started = Date.now();
        let failures = 0;

        while (job.id && job.status && ACTIVE_STATUSES.includes(job.status)) {
            // every write below belongs to THIS form generation: another artist page or a new
            // submit bumps runRef, and a stale loop must neither write nor keep polling
            if (gen !== runRef.current) {
                return;
            }

            if (Date.now() - started > POLL_LIMIT_MS) {
                setPhase('error');
                setLine(
                    'Still running after 11 minutes. Check the Singles folder later instead of requesting again.',
                );

                return;
            }

            setPhase('polling');
            setLine(
                job.status === 'downloading'
                    ? 'Downloading...'
                    : job.status === 'searching'
                      ? 'Searching Soulseek...'
                      : 'Waiting in the queue...',
            );

            await sleep(POLL_MS);

            if (gen !== runRef.current) {
                return;
            }

            try {
                job = await fetchTrackJob(target, job.id);
                failures = 0;
            } catch (err) {
                failures += 1;

                if (gen !== runRef.current) {
                    return;
                }

                if (failures >= POLL_MAX_FAILURES) {
                    setPhase('error');
                    setLine(
                        err instanceof Error
                            ? err.message
                            : 'Lost contact with the bridge while the request was running',
                    );

                    return;
                }
            }

            if (gen !== runRef.current) {
                return;
            }
        }

        if (gen !== runRef.current) {
            return;
        }

        switch (job.status) {
            case 'done': {
                setPhase('done');
                setLine(
                    job.already
                        ? 'Already in the library.'
                        : `Saved to Singles: ${job.path ?? `${wantedArtist} - ${wantedTitle}`}`,
                );
                break;
            }
            case 'failed': {
                setPhase('error');
                setLine(job.error || 'No candidate could be downloaded.');
                break;
            }
            case 'interrupted': {
                setPhase('error');
                setLine(
                    'The request was interrupted (the lane restarted). Please request it again.',
                );
                break;
            }
            case 'lane_unhealthy': {
                setPhase('error');
                setLine(
                    job.error ||
                        'The Soulseek lane is unreachable right now (its tunnel is down). The song is not missing - try again later.',
                );
                break;
            }
            case 'not_found': {
                setPhase('error');
                setLine(
                    job.error ||
                        'No Soulseek peer had a file matching that artist and title. Try a slightly different spelling.',
                );
                break;
            }
            default: {
                // an unknown status must never read as success: a job we do not understand
                // may still be running, and "Request accepted." invites a duplicate request
                setPhase('error');
                setLine(job.error || `Unexpected job status from the lane: ${String(job.status)}`);
            }
        }
    }, [artist, busy, target, title]);

    const submitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            handleSubmit();
        }
    };

    // no bridge configured (or config still loading): stay silent, like the albums section
    if (serverType !== ServerType.NAVIDROME || !target) {
        return null;
    }

    return (
        <div className={styles.section}>
            <div className={styles.header}>
                <Group gap="md">
                    <TextTitle fw={700} order={3}>
                        Request a song
                    </TextTitle>
                </Group>
            </div>
            <Group align="flex-end" gap="sm">
                <TextInput
                    label="Artist"
                    onChange={(e) => setArtist(e.currentTarget.value)}
                    onKeyDown={submitOnEnter}
                    placeholder="Artist"
                    value={artist}
                    width={220}
                />
                <TextInput
                    label="Song"
                    onChange={(e) => setTitle(e.currentTarget.value)}
                    onKeyDown={submitOnEnter}
                    placeholder="Title"
                    value={title}
                    width={260}
                />
                <Button
                    disabled={!artist.trim() || !title.trim() || busy}
                    onClick={handleSubmit}
                    size="xs"
                    variant="subtle"
                >
                    {phase === 'polling'
                        ? 'Working...'
                        : phase === 'submitting'
                          ? 'Requesting...'
                          : 'Request song'}
                </Button>
            </Group>
            {line && (
                <Text isMuted size="xs">
                    {line}
                </Text>
            )}
        </div>
    );
};

export default TrackRequestForm;
