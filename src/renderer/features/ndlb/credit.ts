/**
 * First-credit rule for SEARCH queries (port of tempus ndlb.64 `NdlbText.firstArtist`).
 *
 * A RESOLVER splits a credit line widely (`,`, `&`, feat/with/vs, ...) and verifies each candidate
 * against `/search` — that is `splitCredits` in discover-artist-resolver.tsx and it stays as wide
 * as it is. A SEARCH-QUERY BUILDER is different: the bridge `/remixes?artist=`, the gigs `?q=` and
 * the mix searches match a NAME, so handing them a joined credit line ("Armin van Buuren • Avalan")
 * answers nothing at all. Take the first credit, splitting only on the separators that cannot be
 * part of one artist's name: `;`, `•`, `feat.`, `featuring`, `with`.
 *
 * NOT `,` and NOT `&`: "Earth, Wind & Fire" and "Simon & Garfunkel" are single artists.
 */
const FIRST_CREDIT_SPLIT = /\s*(?:;|•|\bfeat\.?\b|\bfeaturing\b|\bwith\b)\s*/i;

export const firstCredit = (artist: string): string => {
    const value = (artist || '').trim();

    if (!value) {
        return '';
    }

    const first = value.split(FIRST_CREDIT_SPLIT)[0]?.trim() || '';

    // a name that STARTS with "With ..." ("With Confidence") splits down to nothing: keep it whole
    return first || value;
};
