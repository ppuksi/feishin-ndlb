import { app, ipcMain, powerMonitor } from 'electron';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { access, rm } from 'fs/promises';
import uniq from 'lodash/uniq';
import MpvAPI from 'node-mpv';
import { join } from 'path';
import { pid } from 'node:process';
import process from 'process';

import { getMainWindow, sendToastToRenderer } from '../../../index';
import log from '../../../logger';
import { store } from '../settings';

import { isMacOS, isWindows } from '/@/main/env';
import { PlayerData } from '/@/shared/types/domain-types';

declare module 'node-mpv';

// function wait(timeout: number) {
//     return new Promise((resolve) => {
//         setTimeout(() => {
//             resolve('resolved');
//         }, timeout);
//     });
// }

let mpvInstance: MpvAPI | null = null;
// Set while a create is in flight. `mpvInstance` is null across that await, so callers that
// only check it would otherwise conclude mpv is absent and spawn a throwaway instance
// alongside the one being started.
let mpvCreatePromise: null | Promise<MpvAPI> = null;
let currentPlayerData: null | PlayerData = null;
// A random suffix, not just the pid: inside a flatpak sandbox every launch has the same pid (13),
// and /tmp can survive the way an orphaned mpv does. A unique socket name means a new main process
// can never connect to (or collide with) a previous session's leftover socket.
let socketCounter = 0;
const makeSocketPath = () =>
    isWindows()
        ? `\\\\.\\pipe\\mpvserver-${pid}-${++socketCounter}`
        : `/tmp/node-mpv-${pid}-${Date.now().toString(36)}-${++socketCounter}.sock`;

// Every mpv instance gets its own socket path. Two mpvs cannot share one --input-ipc-server path
// (the second fails to bind, commands reach the wrong process), and during a recovery the renderer
// may re-init while the old child is still dying. quit() removes only its own instance's socket.
const instanceSockets = new WeakMap<MpvAPI, string>();

/**
 * Kill mpv processes left behind by an earlier session (a crashed or SIGKILLed main process leaves
 * its mpv child running, which can hold the audio device / a stale socket and leave the next
 * session silent). Matched narrowly: mpv processes started with node-mpv's IPC socket argument.
 * Our own mpv is not started yet when this runs.
 */
const sweepStaleMpvProcesses = () => {
    try {
        for (const entry of readdirSync('/proc')) {
            if (!/^\d+$/.test(entry)) {
                continue;
            }
            const targetPid = Number(entry);
            if (targetPid === pid) {
                continue;
            }
            let cmdline = '';
            try {
                cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf8');
            } catch {
                continue;
            }
            const args = cmdline.split('\0');
            const looksLikeMpv = args.some((arg) => /(^|\/)mpv$/.test(arg));
            const hasNodeMpvSocket = args.some((arg) => arg.includes('--input-ipc-server=/tmp/node-mpv-'));
            if (!(looksLikeMpv && hasNodeMpvSocket)) {
                continue;
            }
            // Only orphans: an mpv whose parent main process is gone (ppid 1 or missing). A
            // second live Feishin's mpv has a live parent and must not be touched.
            try {
                const statFields = readFileSync(`/proc/${entry}/stat`, 'utf8').split(' ');
                const ppid = Number(statFields[3]);
                if (ppid !== 1 && existsSync(`/proc/${ppid}`)) {
                    continue;
                }
            } catch {
                continue;
            }
            if (looksLikeMpv && hasNodeMpvSocket) {
                try {
                    process.kill(targetPid, 'SIGKILL');
                    log.warn('killed a stale mpv process from an earlier session', { pid: targetPid });
                } catch {
                    // Already gone or not ours to kill.
                }
            }
        }
    } catch (err) {
        log.warn('could not sweep stale mpv processes', err);
    }
};

sweepStaleMpvProcesses();

// While quitting/restarting mpv, playlist-pos goes to -1 and node-mpv emits stopped/paused/
// resumed. Those look identical to a real track end and must not reach the renderer — otherwise
// handleTrackEnded runs mediaAutoNext while status is STOPPED and flips the UI back to Playing
// on the next queue item (e.g. MPV reload after mediaStop).
let suppressRendererPlaybackEvents = false;
// Bumped on quit so late events from a dying instance are ignored after a new one starts.
let playbackEventGeneration = 0;

const sendRendererPlaybackEvent = (channel: string, ...args: unknown[]) => {
    if (suppressRendererPlaybackEvents) {
        return;
    }
    getMainWindow()?.webContents.send(channel, ...args);
};

const NodeMpvErrorCode = {
    0: 'Unable to load file or stream',
    1: 'Invalid argument',
    2: 'Binary not found',
    3: 'IPC command invalid',
    4: 'Unable to bind IPC socket',
    5: 'Connection timeout',
    6: 'MPV is already running',
    7: 'Could not send IPC message',
    8: 'MPV is not running',
    9: 'Unsupported protocol',
};

type NodeMpvError = {
    errcode: number;
    method: string;
    stackTrace: string;
    verbose: string;
};

const mpvLog = (
    data: {
        action: string;
        level?: 'debug' | 'error' | 'info' | 'warn';
        toast?: 'info' | 'success' | 'warning';
    },
    err?: NodeMpvError,
) => {
    const { action, toast } = data;

    if (err) {
        const message =
            typeof err.errcode === 'number'
                ? `${action} - mpv errorcode ${err.errcode} - ${
                      NodeMpvErrorCode[err.errcode as keyof typeof NodeMpvErrorCode]
                  }`
                : `${action} - ${(err as any).message || 'unknown error'}`;

        sendToastToRenderer({ message, type: 'error' });
        log.error(message);
        return;
    }

    const level = data.level ?? 'info';
    log[level](action);
    if (toast) {
        sendToastToRenderer({ message: action, type: toast });
    }
};

const MPV_BINARY_PATH = store.get('mpv_path') as string | undefined;
const MACOS_MPV_BINARY_PATHS = ['/opt/homebrew/bin/mpv', '/usr/local/bin/mpv'];

const prefetchPlaylistParams = [
    '--prefetch-playlist=no',
    '--prefetch-playlist=yes',
    '--prefetch-playlist',
];

const DEFAULT_MPV_PARAMETERS = (extraParameters?: string[]) => {
    const parameters = ['--idle=yes', '--no-config', '--load-scripts=no'];

    if (!extraParameters?.some((param) => prefetchPlaylistParams.includes(param))) {
        parameters.push('--prefetch-playlist=yes');
    }

    // Without these, mpv/ffmpeg will block indefinitely on a dead TCP connection
    // instead of failing or reconnecting. This commonly happens when the OS network
    // adapter resets after the system wakes from sleep while a stream is open.
    if (!extraParameters?.some((param) => param.startsWith('--network-timeout'))) {
        parameters.push('--network-timeout=10');
    }

    if (!extraParameters?.some((param) => param.startsWith('--stream-lavf-o'))) {
        parameters.push(
            '--stream-lavf-o=reconnect=1,reconnect_streamed=1,reconnect_at_eof=1,reconnect_delay_max=5',
        );
    }

    // Keep mpv's own log next to the app logs: when mpv hangs without answering IPC this is the
    // only place its view of the audio device / stream shows up.
    if (!extraParameters?.some((param) => param.startsWith('--log-file'))) {
        try {
            parameters.push(`--log-file=${join(app.getPath('userData'), 'mpv.log')}`);
        } catch {
            // app not ready yet: no mpv log then
        }
    }

    return parameters;
};

const resolveMpvBinaryPath = async (binaryPath?: string) => {
    if (binaryPath) {
        return binaryPath;
    }

    if (MPV_BINARY_PATH) {
        return MPV_BINARY_PATH;
    }

    if (!isMacOS()) {
        return undefined;
    }

    for (const candidate of MACOS_MPV_BINARY_PATHS) {
        try {
            await access(candidate);
            return candidate;
        } catch {
            // Try the next common Homebrew location.
        }
    }

    return undefined;
};

const createMpv = async (data: {
    binaryPath?: string;
    extraParameters?: string[];
    properties?: Record<string, any>;
}): Promise<MpvAPI> => {
    const { binaryPath, extraParameters, properties } = data;
    const resolvedBinaryPath = await resolveMpvBinaryPath(binaryPath);
    const normalizedExtraParameters = (extraParameters ?? [])
        .map((param) => param.trim())
        .filter((param) => param.length > 0);

    const params = uniq([
        ...DEFAULT_MPV_PARAMETERS(normalizedExtraParameters),
        ...normalizedExtraParameters,
    ]);

    const instanceSocket = makeSocketPath();

    const mpv = new MpvAPI(
        {
            audio_only: true,
            auto_restart: false,
            binary: resolvedBinaryPath,
            socket: instanceSocket,
            time_update: 1,
        },
        params,
    );
    instanceSockets.set(mpv, instanceSocket);

    try {
        await mpv.start();
        log.info('mpv initialized', { binary: resolvedBinaryPath ?? 'bundled/default' });
    } catch (error: any) {
        log.error('mpv failed to start', error);
    } finally {
        await mpv.setMultipleProperties(properties || {});
    }

    let previousPlaylistPos: number | undefined;
    const eventGeneration = playbackEventGeneration;

    suppressRendererPlaybackEvents = false;

    const sendIfCurrent = (channel: string, ...args: unknown[]) => {
        if (eventGeneration !== playbackEventGeneration) {
            return;
        }
        sendRendererPlaybackEvent(channel, ...args);
    };

    mpv.on('status', (status) => {
        if (status.property === 'playlist-pos') {
            const currentPos = typeof status.value === 'number' ? status.value : undefined;

            // mpv uses playlist-pos = -1 when nothing is playing (ended, cleared, load failure, etc).
            if (currentPos === -1) {
                if (previousPlaylistPos === 0) {
                    sendIfCurrent('renderer-player-track-ended');
                }
                mpv?.pause();
                previousPlaylistPos = currentPos;
                return;
            }

            // In our 2-item queue model, playlist-pos should normally be 0.
            // When mpv auto-advances to the next track it becomes > 0 (typically 1).
            if (typeof currentPos === 'number' && currentPos > 0) {
                sendIfCurrent('renderer-player-auto-next');
            }

            previousPlaylistPos = currentPos;
        }
    });

    // Automatically updates the play button when the player is playing
    mpv.on('resumed', () => {
        sendIfCurrent('renderer-player-play');
    });

    // Automatically updates the play button when the player is stopped
    mpv.on('stopped', () => {
        sendIfCurrent('renderer-player-stop');
    });

    // Automatically updates the play button when the player is paused
    mpv.on('paused', () => {
        sendIfCurrent('renderer-player-pause');
    });

    // Event output every interval set by time_update, used to update the current time
    mpv.on('timeposition', (time: number) => {
        if (eventGeneration !== playbackEventGeneration) {
            return;
        }
        getMainWindow()?.webContents.send('renderer-player-current-time', time);
    });

    return mpv;
};

export const getMpvInstance = () => {
    return mpvInstance;
};

const QUIT_TIMEOUT_MS = 3000;

// --- playback engine robustness ------------------------------------------------------------
// mpv can hang without answering IPC: the process is alive, the UI says "playing", but commands
// (play / loadfile) never complete and no audio device is opened. Twice observed in the wild
// (after a crashed session left things behind, and once on a cold start). Every mpv action below
// runs with a timeout; when one expires mpv is killed, restarted with the last init settings and
// the action replayed once. A startup health probe catches a wedge before a button is pressed.
const MPV_COMMAND_TIMEOUT_MS = 4000;
const MPV_HEALTH_PROBE_DELAY_MS = 2500;
const MPV_HEALTH_PROBE_TIMEOUT_MS = 3000;
// A burst of queued commands (e.g. the start-of-track volume fade: 20 "set volume" calls) times
// out together when mpv stops answering. Without a cooldown each one ran its own recovery and sent
// its own reconnect event, and the renderer started an mpv per event (a swarm of children).
const MPV_RECOVERY_COOLDOWN_MS = 8000; // > the 4 s command timeout: one wedge burst = one recovery
let lastMpvRecoveryAt = 0;
// Circuit breaker: a persistent wedge (the incident class: mpv alive, IPC dead) would otherwise
// cycle probe -> recover -> renderer re-init forever. After MPV_MAX_RECOVERIES within
// MPV_RECOVERY_WINDOW_MS stop trying for MPV_RECOVERY_STOP_MS, tell the user once.
const MPV_MAX_RECOVERIES = 3;
const MPV_RECOVERY_WINDOW_MS = 60000;
const MPV_RECOVERY_STOP_MS = 300000;
let recoveryWindowStart = 0;
let recoveryCount = 0;
let recoveryBlockedUntil = 0;

let mpvRecoveryPromise: null | Promise<void> = null;

class MpvTimeoutError extends Error {}

const withMpvTimeout = <T>(
    promise: Promise<T> | T | undefined,
    ms: number,
    label: string,
): Promise<T | undefined> =>
    new Promise((resolve, reject) => {
        if (!promise || typeof (promise as Promise<T>).then !== 'function') {
            resolve(promise as T | undefined);
            return;
        }
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) {
                return;
            }
            settled = true;
            reject(new MpvTimeoutError(`${label} timed out after ${ms} ms`));
        }, ms);
        (promise as Promise<T>).then(
            (value) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                resolve(value);
            },
            (err) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                reject(err);
            },
        );
    });

// node-mpv keeps the spawned child on `mpvPlayer` (lib/mpv/_startStop.js); older forks used
// `process`/`mpvProcess`. Reading the wrong field makes every kill a silent no-op, which is how a
// wedged mpv used to survive a recovery (or a quit) and keep the socket / audio device.
const getMpvChildProcess = (mpv: MpvAPI): any => {
    const candidate = mpv as any;
    return candidate.mpvPlayer || candidate.process || candidate.mpvProcess || null;
};

const killMpvHard = (mpv: MpvAPI) => {
    const mpvProcess = getMpvChildProcess(mpv);
    if (mpvProcess && typeof mpvProcess.kill === 'function') {
        try {
            // SIGKILL, not SIGTERM: a wedged (or stopped) mpv may not process signals anymore.
            mpvProcess.kill('SIGKILL');
        } catch (err) {
            log.warn('could not SIGKILL mpv', err);
        }
    }
};

/** Restart a wedged mpv (single-flight: concurrent failures share one restart). */
const recoverMpv = async (label: string, failedInstance?: MpvAPI | null): Promise<void> => {
    if (mpvRecoveryPromise) {
        await mpvRecoveryPromise;
        return;
    }
    // The instance that failed is already gone: another action's recovery replaced it between our
    // timeout and this call. Restarting again would spawn a second mpv and leave the first one
    // running (observed: a volume-fade ramp of queued volume calls each triggering its own
    // recovery left a swarm of mpv processes). Nothing to do here; the caller retries on the new one.
    const current = getMpvInstance();
    if (failedInstance && current && current !== failedInstance) {
        return;
    }
    const nowMs = Date.now();
    if (nowMs < recoveryBlockedUntil) {
        return;
    }
    if (nowMs - recoveryWindowStart > MPV_RECOVERY_WINDOW_MS) {
        recoveryWindowStart = nowMs;
        recoveryCount = 0;
    }
    recoveryCount += 1;
    if (recoveryCount > MPV_MAX_RECOVERIES) {
        recoveryBlockedUntil = nowMs + MPV_RECOVERY_STOP_MS;
        log.error(`mpv recovery failed ${recoveryCount - 1} times in a row - giving up for 5 minutes`);
        sendToastToRenderer({
            message: 'Playback engine keeps failing. Restart Feishin if music stays silent.',
            type: 'error',
        });
        return;
    }
    if (nowMs - lastMpvRecoveryAt < MPV_RECOVERY_COOLDOWN_MS) {
        // A recovery for this same wedge already went out moments ago; the queued commands that
        // timed out with it must not trigger another restart/reconnect each.
        return;
    }
    lastMpvRecoveryAt = nowMs;
    mpvRecoveryPromise = (async () => {
        log.warn(`mpv unresponsive (${label}) - restarting the playback engine`);
        const old = getMpvInstance();
        mpvInstance = null;
        suppressRendererPlaybackEvents = true;
        playbackEventGeneration += 1;
        if (old) {
            killMpvHard(old);
            const oldSocket = instanceSockets.get(old);
            if (oldSocket && !isWindows()) {
                try {
                    await rm(oldSocket);
                } catch {
                    // fine
                }
            }
        }
        // The replacement engine is built by the renderer's own mpv init flow (the same event the
        // wake-from-sleep path uses): it quits/initializes with the saved settings, repopulates
        // the queue and restores volume and device state, then the initialize handler arms the
        // health probe. Creating a second mpv here raced that flow and left two engines behind.
        setAudioPlayerFallback(false);
        log.info('mpv recovery: asking the renderer to re-initialize the playback engine');
        getMainWindow()?.webContents.send('renderer-mpv-reconnect');
    })();
    try {
        await mpvRecoveryPromise;
    } finally {
        mpvRecoveryPromise = null;
    }
};

/**
 * Run one mpv action with a timeout. On timeout: restart mpv and replay the action once. Other
 * errors are rethrown to the caller (so the existing error toasts keep working).
 */
const runMpvAction = async <T>(
    label: string,
    action: (mpv: MpvAPI) => Promise<T> | T | undefined,
    options?: { retry?: boolean; timeoutMs?: number },
): Promise<T | undefined> => {
    const timeoutMs = options?.timeoutMs ?? MPV_COMMAND_TIMEOUT_MS;
    const mpv = getMpvInstance();
    if (!mpv) {
        log.warn(`mpv is not running (${label})`);
        return undefined;
    }
    try {
        return await withMpvTimeout(action(mpv), timeoutMs, label);
    } catch (err) {
        if (err instanceof MpvTimeoutError) {
            // Recover, but do not replay the action: the renderer re-initializes the engine and
            // repopulates the queue from its own state (set-queue/play would race that init).
            await recoverMpv(label, mpv);
            return undefined;
        }
        throw err;
    }
};

/** After an engine (re)start: if mpv does not answer a trivial property read, restart it. */
const scheduleMpvHealthProbe = (delayMs = MPV_HEALTH_PROBE_DELAY_MS) => {
    const generation = playbackEventGeneration;
    const timer = setTimeout(async () => {
        if (generation !== playbackEventGeneration) {
            return; // an init/recovery/quit happened since: that one owns the engine now
        }
        const mpv = getMpvInstance();
        if (!mpv) {
            return;
        }
        try {
            await withMpvTimeout(mpv.getProperty('idle-active'), MPV_HEALTH_PROBE_TIMEOUT_MS, 'health probe');
            recoveryCount = 0; // a healthy engine ends the failure streak
        } catch (err) {
            if (generation !== playbackEventGeneration) {
                return;
            }
            log.warn('mpv health probe failed', err instanceof Error ? err.message : err);
            if (Date.now() >= recoveryBlockedUntil) {
                await recoverMpv('health probe', mpv);
            }
        }
    }, delayMs);
    timer.unref?.();
};

const killMpvProcess = (mpv: MpvAPI) => {
    const mpvProcess = getMpvChildProcess(mpv);
    if (mpvProcess && typeof mpvProcess.kill === 'function') {
        try {
            mpvProcess.kill('SIGTERM');
        } catch (killErr) {
            mpvLog({ action: 'Failed to kill mpv process' }, killErr as NodeMpvError);
        }
    }
};

const quit = async (instance?: MpvAPI | null) => {
    const mpv = instance || getMpvInstance();
    if (mpv) {
        suppressRendererPlaybackEvents = true;
        playbackEventGeneration += 1;
        try {
            // mpv.quit() resolves only when mpv replies over IPC. If mpv's command queue
            // is wedged (e.g. blocked on a dead network stream after the system resumes
            // from sleep), that reply never arrives, so this must not be allowed to hang
            // forever - fall back to killing the process directly.
            let timedOut = false;
            await Promise.race([
                mpv.quit(),
                new Promise((resolve) => {
                    setTimeout(() => {
                        timedOut = true;
                        resolve(undefined);
                    }, QUIT_TIMEOUT_MS);
                }),
            ]);

            if (timedOut) {
                // a wedged mpv may never process SIGTERM; the timeout means it did not answer IPC
                killMpvHard(mpv);
            }
        } catch {
            // If quit() fails, try to kill the process directly
            killMpvProcess(mpv);
        }
        const ownSocket = instanceSockets.get(mpv);
        if (!isWindows() && ownSocket) {
            try {
                await rm(ownSocket);
            } catch {
                // Ignore errors when removing socket file
            }
        }
    }
};

const setAudioPlayerFallback = (isError: boolean) => {
    if (isError) {
        log.warn('Falling back to web player');
    }
    getMainWindow()?.webContents.send('renderer-player-fallback', isError);
};

ipcMain.on('player-set-properties', async (_event, data: Record<string, any>) => {
    mpvLog({ action: `Setting properties: ${JSON.stringify(data)}`, level: 'debug' });
    if (data.length === 0) {
        return;
    }

    try {
        if (data.length === 1) {
            getMpvInstance()?.setProperty(Object.keys(data)[0], Object.values(data)[0]);
        } else {
            getMpvInstance()?.setMultipleProperties(data);
        }
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to set properties: ${JSON.stringify(data)}` }, err);
    }
});

ipcMain.handle(
    'player-restart',
    async (_event, data: { extraParameters?: string[]; properties?: Record<string, any> }) => {
        try {
            mpvLog({
                action: `Attempting to initialize mpv with parameters: ${JSON.stringify(data)}`,
                level: 'debug',
            });

            // Clean up previous mpv instance
            suppressRendererPlaybackEvents = true;
            playbackEventGeneration += 1;
            getMpvInstance()?.stop();
            getMpvInstance()
                ?.quit()
                .catch((error) => {
                    mpvLog({ action: 'Failed to quit existing MPV' }, error);
                });
            mpvInstance = null;

            mpvCreatePromise = createMpv(data);
            try {
                mpvInstance = await mpvCreatePromise;
            } finally {
                mpvCreatePromise = null;
            }
            mpvLog({ action: 'Restarted mpv', toast: 'success' });
            setAudioPlayerFallback(false);
            scheduleMpvHealthProbe();
        } catch (err: any | NodeMpvError) {
            mpvLog({ action: 'Failed to restart mpv, falling back to web player' }, err);
            setAudioPlayerFallback(true);
        }
    },
);

ipcMain.handle(
    'player-initialize',
    async (_event, data: { extraParameters?: string[]; properties?: Record<string, any> }) => {
        try {
            mpvLog({
                action: `Attempting to initialize mpv with parameters: ${JSON.stringify(data)}`,
                level: 'debug',
            });
            // One engine at a time: an initialize arriving while an earlier instance still lives
            // (a reconnect event racing a still-starting init) kills the old child first, so no mpv
            // is ever left running without an owner.
            if (mpvCreatePromise) {
                try {
                    await mpvCreatePromise;
                } catch {
                    // ignore, the new attempt below will report its own failure
                }
            }
            if (mpvInstance) {
                killMpvHard(mpvInstance);
                mpvInstance = null;
            }
            mpvCreatePromise = createMpv(data);
            try {
                mpvInstance = await mpvCreatePromise;
            } finally {
                mpvCreatePromise = null;
            }
            setAudioPlayerFallback(false);
            scheduleMpvHealthProbe();
        } catch (err: any | NodeMpvError) {
            mpvLog({ action: 'Failed to initialize mpv, falling back to web player' }, err);
            setAudioPlayerFallback(true);
        }
    },
);

ipcMain.on('player-quit', async () => {
    // stop() also drives playlist-pos to -1; suppress before that so reload does not look like a track end.
    suppressRendererPlaybackEvents = true;
    playbackEventGeneration += 1;
    try {
        await getMpvInstance()?.stop();
        await quit();
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to quit mpv' }, err);
    } finally {
        mpvInstance = null;
    }
});

ipcMain.handle('player-is-running', async () => {
    return getMpvInstance()?.isRunning();
});

ipcMain.handle('player-clean-up', async () => {
    getMpvInstance()?.stop();
    getMpvInstance()?.clearPlaylist();
});

ipcMain.on('player-start', async () => {
    try {
        await runMpvAction('start playback', (mpv) => mpv.play());
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to start mpv playback' }, err);
    }
});

// Starts the player
ipcMain.on('player-play', async () => {
    try {
        await runMpvAction('start playback', (mpv) => mpv.play());
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to start mpv playback' }, err);
    }
});

// Pauses the player
ipcMain.on('player-pause', async () => {
    try {
        await runMpvAction('pause', (mpv) => mpv.pause());
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to pause mpv playback' }, err);
    }
});

// Stops the player
ipcMain.on('player-stop', async () => {
    try {
        await runMpvAction('stop', (mpv) => mpv.stop());
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to stop mpv playback' }, err);
    }
});

// Goes to the next track in the playlist
ipcMain.on('player-next', async () => {
    try {
        await runMpvAction('next', (mpv) => mpv.next());
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to go to next track' }, err);
    }
});

// Goes to the previous track in the playlist
ipcMain.on('player-previous', async () => {
    try {
        await runMpvAction('previous', (mpv) => mpv.prev());
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: 'Failed to go to previous track' }, err);
    }
});

// Seeks forward or backward by the given amount of seconds
ipcMain.on('player-seek', async (_event, time: number) => {
    try {
        await runMpvAction(`seek by ${time} seconds`, (mpv) => mpv.seek(time));
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to seek by ${time} seconds` }, err);
    }
});

// Seeks to the given time in seconds
ipcMain.on('player-seek-to', async (_event, time: number) => {
    try {
        await runMpvAction(`seek to ${time} seconds`, (mpv) => mpv.goToPosition(time));
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to seek to ${time} seconds` }, err);
    }
});

// Sets the queue in position 0 and 1 to the given data. Used when manually starting a song or using the next/prev buttons
ipcMain.on('player-set-queue', async (_event, current?: string, next?: string, pause?: boolean) => {
    if (!current && !next) {
        try {
            await runMpvAction('clear play queue', async (mpv) => {
                await mpv.clearPlaylist();
                await mpv.pause();
            });
            return;
        } catch (err: any | NodeMpvError) {
            mpvLog({ action: `Failed to clear play queue` }, err);
        }
    }

    const applyQueue = async (mpv: MpvAPI) => {
        if (current) {
            try {
                await mpv.load(current, 'replace');
            } catch (error: any | NodeMpvError) {
                mpvLog({ action: `Failed to load current song` }, error);
                await mpv.play();
            }

            if (next) {
                await mpv.load(next, 'append');
            }
        }

        if (pause) {
            await mpv.pause();
        } else if (pause === false) {
            // Only force play if pause is explicitly false
            await mpv.play();
        }
    };

    // When pause is requested (e.g. preload after reload while UI is STOPPED/PAUSED), mpv still
    // briefly resumes on load. Suppress those events so they do not overwrite renderer status.
    const shouldSuppressLoadEvents = pause === true;
    if (shouldSuppressLoadEvents) {
        suppressRendererPlaybackEvents = true;
    }

    try {
        // Longer timeout: load + append + pause/play is several IPC round trips. A wedged mpv is
        // restarted and the whole queue applied again.
        await runMpvAction('set queue', applyQueue, { timeoutMs: 8000 });
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to set play queue` }, err);
    } finally {
        if (shouldSuppressLoadEvents) {
            suppressRendererPlaybackEvents = false;
        }
    }
});

// Replaces the queue in position 1 to the given data
ipcMain.on('player-set-queue-next', async (_event, url?: string) => {
    try {
        await runMpvAction('set next song', async (mpv) => {
            const size = await mpv.getPlaylistSize();

            if (size && size > 1) {
                await mpv.playlistRemove(1);
            }

            if (url) {
                await mpv.load(url, 'append');
            }
        });
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to set play queue` }, err);
    }
});

// Sets the next song in the queue when reaching the end of the queue
ipcMain.on('player-auto-next', async (_event, url?: string) => {
    // Always keep the current song as position 0 in the mpv queue
    // This allows us to easily set update the next song in the queue without
    // disturbing the currently playing song

    try {
        await runMpvAction('auto next', async (mpv) => {
            await mpv.playlistRemove(0).catch(() => {
                mpv.pause();
            });

            if (url) {
                await mpv.load(url, 'append');
            }
        });
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to load next song` }, err);
    }
});

// Sets the volume to the given value (0-100)
ipcMain.on('player-volume', async (_event, value: number) => {
    try {
        if (!value || value < 0 || value > 100) {
            return;
        }

        await runMpvAction(`set volume ${value}`, (mpv) => mpv.volume(value));
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to set volume to ${value}` }, err);
    }
});

// Toggles the mute status
ipcMain.on('player-mute', async (_event, mute: boolean) => {
    try {
        await runMpvAction(`mute ${mute}`, (mpv) => mpv.mute(mute));
    } catch (err: any | NodeMpvError) {
        mpvLog({ action: `Failed to set mute status` }, err);
    }
});

ipcMain.handle('player-get-time', async (): Promise<number | undefined> => {
    try {
        const mpv = getMpvInstance();
        if (!mpv) {
            return undefined;
        }
        const isIdle =
            (await withMpvTimeout(
                mpv.getProperty('idle-active').catch(() => true),
                2000,
                'get-time idle probe',
            )) ?? true;
        if (isIdle) {
            return undefined;
        }
        return await mpv.getTimePosition();
    } catch (err: any | NodeMpvError) {
        // Err 3: IPC command invalid — e.g. time-pos unavailable when idle / between tracks
        if (err?.errcode === 3) {
            return undefined;
        }
        mpvLog({ action: `Failed to get current time` }, err);
        return undefined;
    }
});

// Updates the current player metadata (song data)
ipcMain.on('player-update-metadata', (_event, data: PlayerData) => {
    currentPlayerData = data;
});

// Returns the current player metadata (song data)
ipcMain.handle('player-metadata', async (): Promise<null | PlayerData> => {
    return currentPlayerData;
});

// Returns the stream metadata from mpv (for radio streams)
ipcMain.handle(
    'player-stream-metadata',
    async (): Promise<null | { artist: null | string; title: null | string }> => {
        try {
            const metadata = await getMpvInstance()?.getProperty('metadata');
            if (metadata && typeof metadata === 'object') {
                // Try to get separate title and artist fields first
                let artist: null | string =
                    (metadata['artist'] as string) ||
                    (metadata['ARTIST'] as string) ||
                    (metadata['icy-artist'] as string) ||
                    null;
                let title: null | string =
                    (metadata['title'] as string) || (metadata['TITLE'] as string) || null;

                // If we don't have separate fields, try to parse from combined formats
                if (!title && !artist) {
                    const combinedTitle =
                        (metadata['icy-title'] as string) ||
                        (metadata['StreamTitle'] as string) ||
                        (metadata['stream-title'] as string) ||
                        null;

                    if (combinedTitle && typeof combinedTitle === 'string') {
                        // Try to parse "Artist - Title" format
                        const match = combinedTitle.match(/^(.*?)\s*[-–—]\s*(.+)$/);
                        if (match) {
                            artist = match[1].trim() || null;
                            title = match[2].trim() || null;
                        } else {
                            // If no separator found, treat the whole thing as title
                            title = combinedTitle;
                        }
                    }
                } else if (!title) {
                    // If we have artist but no title, try to get from combined format
                    const combinedTitle =
                        (metadata['icy-title'] as string) ||
                        (metadata['StreamTitle'] as string) ||
                        (metadata['stream-title'] as string) ||
                        null;
                    if (combinedTitle && typeof combinedTitle === 'string') {
                        title = combinedTitle;
                    }
                } else if (!artist) {
                    // If we have title but no artist, try to get from combined format
                    const combinedTitle =
                        (metadata['icy-title'] as string) ||
                        (metadata['StreamTitle'] as string) ||
                        (metadata['stream-title'] as string) ||
                        null;
                    if (
                        combinedTitle &&
                        typeof combinedTitle === 'string' &&
                        combinedTitle !== title
                    ) {
                        // Try to parse artist from combined format
                        const match = combinedTitle.match(/^(.*?)\s*[-–—]\s*(.+)$/);
                        if (match && match[2].trim() === title) {
                            artist = match[1].trim() || null;
                        }
                    }
                }

                return { artist, title };
            }
            return null;
        } catch (err: any | NodeMpvError) {
            mpvLog({ action: `Failed to get stream metadata` }, err);
            return null;
        }
    },
);

ipcMain.handle(
    'player-get-audio-devices',
    async (): Promise<{ label: string; value: string }[]> => {
        try {
            // Wait out an in-flight startup so the real instance is reused instead of racing it.
            if (mpvCreatePromise) {
                try {
                    await mpvCreatePromise;
                } catch {
                    // Startup failed; fall through to the temporary-instance path below.
                }
            }

            const instance = getMpvInstance();
            let tempInstance: MpvAPI | null = null;
            let mpvToUse: MpvAPI | null = null;

            if (instance && instance.isRunning()) {
                mpvToUse = instance;
            } else {
                try {
                    tempInstance = await createMpv({});
                    mpvToUse = tempInstance;
                } catch (err: any | NodeMpvError) {
                    mpvLog(
                        { action: 'Failed to create temporary MPV instance for audio device list' },
                        err,
                    );
                    return [];
                }
            }

            try {
                const deviceList = await mpvToUse.getProperty('audio-device-list');

                if (!deviceList || !Array.isArray(deviceList)) {
                    return [];
                }

                const devices = deviceList.map((device: any) => {
                    const name = device.name || device.description || 'Unknown Device';
                    const description = device.description || '';
                    const label = description ? `${name} (${description})` : name;
                    return {
                        label,
                        value: name,
                    };
                });

                return devices;
            } finally {
                if (tempInstance && tempInstance !== instance) {
                    try {
                        await quit(tempInstance);
                    } catch {
                        // Ignore
                    }
                }
            }
        } catch (err: any | NodeMpvError) {
            mpvLog({ action: 'Failed to get audio devices' }, err);
            return [];
        }
    },
);

enum MpvState {
    STARTED,
    IN_PROGRESS,
    DONE,
}

let mpvState = MpvState.STARTED;

// Cleanup function that can be called from multiple places
const cleanupMpv = async (force = false) => {
    if (mpvState === MpvState.DONE && !force) {
        return;
    }

    const instance = getMpvInstance();
    if (instance) {
        try {
            if (!force) {
                await instance.stop();
            }
            await quit(instance);
        } catch (err: any | NodeMpvError) {
            mpvLog({ action: `Failed to cleanup mpv` }, err);
            // Force kill as fallback
            const instance2 = getMpvChildProcess(instance);
            if (instance2 && typeof instance2.kill === 'function') {
                try {
                    instance2.kill('SIGKILL');
                } catch {
                    // Ignore kill errors
                }
            }
        } finally {
            mpvInstance = null;
        }
    }
};

// When the OS resumes from sleep, any network stream mpv had open is likely dead
// (the connection silently dropped while the network adapter was suspended). Tell
// the renderer to reload mpv so it reconnects with a fresh stream instead of staying
// stuck on the old, now-dead connection until the app is manually restarted.
powerMonitor.on('resume', () => {
    mpvLog({ action: 'System resumed from sleep, notifying renderer to reconnect mpv' });
    getMainWindow()?.webContents.send('renderer-mpv-reconnect');
});

app.on('before-quit', async (event) => {
    switch (mpvState) {
        case MpvState.DONE:
            return;
        case MpvState.IN_PROGRESS:
            event.preventDefault();
            break;
        case MpvState.STARTED: {
            try {
                mpvState = MpvState.IN_PROGRESS;
                event.preventDefault();
                await cleanupMpv();
            } catch (err: any | NodeMpvError) {
                mpvLog({ action: `Failed to cleanly before-quit` }, err);
            } finally {
                mpvState = MpvState.DONE;
                app.quit();
            }
            break;
        }
    }
});

// Handle process exit events to ensure mpv is killed even if app crashes
process.on('exit', () => {
    const instance = getMpvInstance();
    if (instance) {
        // Try to access and kill the process directly
        const mpvProcess = getMpvChildProcess(instance);
        if (mpvProcess && typeof mpvProcess.kill === 'function') {
            try {
                mpvProcess.kill('SIGKILL');
            } catch {
                // Ignore errors during exit
            }
        }
    }
});

// Handle signals that can terminate the process
process.on('SIGINT', async () => {
    await cleanupMpv(true);
    process.exit(0);
});

process.on('SIGTERM', async () => {
    await cleanupMpv(true);
    process.exit(0);
});

// Handle uncaught exceptions - cleanup mpv before crashing
process.on('uncaughtException', async (error) => {
    log.error('Uncaught exception:', error);
    await cleanupMpv(true).catch(() => {
        // Ignore cleanup errors during crash
    });
});

// Handle unhandled rejections - cleanup mpv
process.on('unhandledRejection', (reason) => {
    // Do NOT cleanupMpv here: recoverMpv's SIGKILL rejects every in-flight node-mpv promise, and
    // some calls are fire-and-forget (status handler pause, set-properties). A stray rejection
    // from the killed instance used to force-quit the NEW engine mid-recovery. Log only: the
    // process-exit handler still kills mpv when the app really leaves.
    log.error('Unhandled rejection:', reason);
});
