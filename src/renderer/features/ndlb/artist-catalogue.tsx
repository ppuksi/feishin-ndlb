/**
 * ArtistCatalogue — the library artist page's Discography tab body.
 *
 * Resolves the Navidrome artist to a MusicBrainz artist through the bridge
 * (`GET /artist?id=<navidrome artist id>`) and renders the same catalogue the Discover artist
 * page shows: owned albums, missing studio albums (Request), the top 20 songs (Fetch), tags and
 * DJ sets. An artist Lidarr has never heard of still gets its discography instead of an empty page.
 */
import { useParams } from 'react-router';

import styles from './discover.module.css';

import ArtistCatalogueView from '/@/renderer/features/ndlb/artist-catalogue-view';

export const ArtistCatalogue = ({ artistId }: { artistId: string }) => {
    return (
        <div className={styles.page}>
            <ArtistCatalogueView artistId={artistId} />
        </div>
    );
};

export const ArtistCatalogueRoute = () => {
    const { albumArtistId, artistId } = useParams() as {
        albumArtistId?: string;
        artistId?: string;
    };

    return <ArtistCatalogue artistId={(albumArtistId || artistId) as string} />;
};

export default ArtistCatalogue;
