import clsx from 'clsx';
import { lazy, MouseEvent, Suspense, useEffect, useState } from 'react';

import styles from './playerbar.module.css';

import { startNdlbPrefetch } from '/@/renderer/features/ndlb/prefetch';
import {
    remixEligible,
    RemixRButton,
    type RemixTarget,
    RemixWindow,
} from '/@/renderer/features/ndlb/remix-window';
import { CenterControls } from '/@/renderer/features/player/components/center-controls';
import { LeftControls } from '/@/renderer/features/player/components/left-controls';
import { RightControls } from '/@/renderer/features/player/components/right-controls';
import { useIsMobile } from '/@/renderer/hooks/use-is-mobile';
import { Spinner } from '/@/shared/components/spinner/spinner';

const MobilePlayerbar = lazy(() =>
    import('./mobile-playerbar').then((module) => ({
        default: module.MobilePlayerbar,
    })),
);
import {
    useFullScreenPlayerStore,
    usePlayerSong,
    useSetFullScreenPlayerStore,
} from '/@/renderer/store';
import { usePlayerbarOpenDrawer } from '/@/renderer/store';
import { PlaybackSelectors } from '/@/shared/constants/playback-selectors';

export const Playerbar = () => {
    const playerbarOpenDrawer = usePlayerbarOpenDrawer();
    const { expanded: isFullScreenPlayerExpanded } = useFullScreenPlayerStore();
    const setFullScreenPlayerStore = useSetFullScreenPlayerStore();
    const isMobile = useIsMobile();
    const currentSong = usePlayerSong();
    const [remixTarget, setRemixTarget] = useState<null | RemixTarget>(null);

    // the ndlb +5 s track-settled warm-up watches the player once for the whole app
    useEffect(() => {
        startNdlbPrefetch();
    }, []);

    const handleToggleFullScreenPlayer = (e?: KeyboardEvent | MouseEvent<HTMLDivElement>) => {
        e?.stopPropagation();
        setFullScreenPlayerStore({ expanded: !isFullScreenPlayerExpanded });
    };

    if (isMobile) {
        return (
            <Suspense fallback={<Spinner />}>
                <MobilePlayerbar />
            </Suspense>
        );
    }

    return (
        <div
            className={clsx(styles.container, PlaybackSelectors.mediaPlayer)}
            onClick={playerbarOpenDrawer ? handleToggleFullScreenPlayer : undefined}
        >
            <div className={styles.controlsGrid}>
                <div className={styles.leftGridItem}>
                    <LeftControls />
                </div>
                <div className={styles.centerGridItem}>
                    <CenterControls />
                </div>
                <div className={styles.rightGridItem}>
                    {currentSong?.name && remixEligible((currentSong.duration || 0) * 1000) ? (
                        <div style={{ alignItems: 'center', display: 'flex', gap: 8 }}>
                            <RemixRButton
                                onOpen={() =>
                                    setRemixTarget({
                                        artist: currentSong.artistName || '',
                                        title: currentSong.name,
                                    })
                                }
                                title={currentSong.name}
                            />
                            <RightControls />
                        </div>
                    ) : (
                        <RightControls />
                    )}
                </div>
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
