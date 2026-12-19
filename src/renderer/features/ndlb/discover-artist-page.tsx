/**
 * Discover artist detail page (/discover/artist/:mbid).
 *
 * The rendering lives in ArtistCatalogueView (shared with the library artist page's Discography
 * tab, which resolves the artist by Navidrome id instead of a MusicBrainz id).
 */
import { useParams } from 'react-router';

import styles from './discover.module.css';

import ArtistCatalogueView from '/@/renderer/features/ndlb/artist-catalogue-view';

const DiscoverArtistPage = () => {
    const { mbid } = useParams();

    return (
        <div className={styles.page}>
            <ArtistCatalogueView mbid={mbid} />
        </div>
    );
};

export default DiscoverArtistPage;
