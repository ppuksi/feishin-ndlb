import { useMemo, useState } from 'react';
import { useParams } from 'react-router';

import ndlbStyles from '/@/renderer/features/ndlb/ndlb.module.css';
import { ArtistCatalogue } from '/@/renderer/features/ndlb/artist-catalogue';
import { ListContext } from '/@/renderer/context/list-context';
import { AlbumListContent } from '/@/renderer/features/albums/components/album-list-content';
import { AlbumListHeader } from '/@/renderer/features/albums/components/album-list-header';
import { AnimatedPage } from '/@/renderer/features/shared/components/animated-page';
import { ListWithSidebarContainer } from '/@/renderer/features/shared/components/list-with-sidebar-container';
import { PageErrorBoundary } from '/@/renderer/features/shared/components/page-error-boundary';
import { usePageSidebar } from '/@/renderer/store/app.store';
import { AlbumListQuery } from '/@/shared/types/domain-types';
import { ItemListKey } from '/@/shared/types/types';

const getPageKey = (options: { albumArtistId?: string; artistId?: string; genreId?: string }) => {
    if (options.albumArtistId || options.artistId) {
        return ItemListKey.ALBUM_ARTIST_ALBUM;
    }

    if (options.genreId) {
        return ItemListKey.GENRE_ALBUM;
    }

    return ItemListKey.ALBUM;
};

const AlbumListRoute = () => {
    const { albumArtistId, artistId, genreId } = useParams();
    const artistRouteId = albumArtistId || artistId;
    const pageKey = getPageKey({ albumArtistId, artistId, genreId });

    const [itemCount, setItemCount] = useState<number | undefined>(undefined);
    const [isSidebarOpen, setIsSidebarOpen] = usePageSidebar(pageKey);

    const customFilters: Partial<AlbumListQuery> = useMemo(() => {
        if (artistRouteId) {
            return {
                artistIds: [artistRouteId],
            };
        }

        if (genreId) {
            return {
                genreIds: [genreId],
            };
        }

        return {};
    }, [artistRouteId, genreId]);

    const providerValue = useMemo(() => {
        return {
            customFilters,
            id: artistRouteId ?? genreId,
            isSidebarOpen,
            itemCount,
            pageKey,
            setIsSidebarOpen,
            setItemCount,
        };
    }, [
        artistRouteId,
        customFilters,
        genreId,
        isSidebarOpen,
        itemCount,
        pageKey,
        setIsSidebarOpen,
    ]);

    return (
        <AnimatedPage>
            <ListContext.Provider value={providerValue}>
                <AlbumListHeader />
                <ListWithSidebarContainer>
                    {artistRouteId ? (
                        <div className={ndlbStyles.routeColumn}>
                            <ArtistCatalogue artistId={artistRouteId} />
                            <div className={ndlbStyles.routeList}>
                                <AlbumListContent />
                            </div>
                        </div>
                    ) : (
                        <AlbumListContent />
                    )}
                </ListWithSidebarContainer>
            </ListContext.Provider>
        </AnimatedPage>
    );
};

const AlbumListRouteWithBoundary = () => {
    return (
        <PageErrorBoundary>
            <AlbumListRoute />
        </PageErrorBoundary>
    );
};

export default AlbumListRouteWithBoundary;
