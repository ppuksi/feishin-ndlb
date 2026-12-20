/**
 * DJ Sets page (/dj-sets) — the library's mix shelf, made to feel like a shelf.
 *
 * Layout (top to bottom):
 *   1. collection stats + "Set of the day" (a stable pick per calendar day)
 *   2. the library sets: search, category chips, sort chips, cover thumbnails, golden play
 *   3. Collections: recurring series (ASOT Yearmix, Essential Mix) as year chips — a filled chip
 *      opens the owned album, an empty one starts a search for the missing year
 *   4. Incoming: weekly radio shows and big festivals (chips -> newest-first full-mix search)
 *   5. Fresh sets: the newest uploaded full sets from the scene (mixlane, newest first)
 *   6. free search box
 */
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { generatePath, useNavigate } from 'react-router';

import styles from './discover.module.css';

import { getItemImageUrl } from '/@/renderer/components/item-image/item-image';
import {
    type BridgeTarget,
    type DjSetRow,
    fetchAdjacentArtists,
    fetchDjSets,
    fetchGigs,
    fetchShows,
    fetchTracklist,
    loadBridgeTarget,
    loadGigsBase,
} from '/@/renderer/features/ndlb/bridge';
import { LibraryAlbumPlayButton } from '/@/renderer/features/ndlb/library-album-play-button';
import { formatDur, splitColumns } from '/@/renderer/features/ndlb/mix-utils';
import { MixesSection } from '/@/renderer/features/ndlb/mixes-section';
import { TracklistPanel, type TracklistState } from '/@/renderer/features/ndlb/tracklist-panel';
import { useDebounced } from '/@/renderer/features/ndlb/use-debounced';
import { AppRoute } from '/@/renderer/router/routes';
import { useCurrentServer } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { Select } from '/@/shared/components/select/select';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { LibraryItem, ServerType } from '/@/shared/types/domain-types';

type SortKey = 'added' | 'artist' | 'az' | 'long' | 'year';

const SORTS: Array<[SortKey, string]> = [
    ['added', 'Recently added'],
    ['year', 'Year'],
    ['long', 'Longest'],
    ['artist', 'Artist'],
    ['az', 'A–Z'],
];

/** Category chips: the FIRST matching pattern owns a set, "All" shows everything. */
const CATEGORIES: Array<{ key: string; label: string; test: RegExp }> = [
    { key: 'essential', label: 'Essential Mix', test: /essential mix/i },
    { key: 'yearmix', label: 'Year mixes', test: /year\s*mix/i },
    { key: 'asot', label: 'A State of Trance', test: /state of trance/i },
    {
        key: 'festival',
        label: 'Festivals / live',
        test: /defqon|qlimax|tomorrowland|ultra|edc\b|creamfields|dreamstate|festival|live at|amf\b|(?:\bade\b)/i,
    },
    {
        key: 'compilation',
        label: 'Mix compilations',
        test: /mixed by|\bmix\b|volume|\bvol\.?\b|compilation|classix|clubland/i,
    },
];

/** Recurring series whose gaps are worth filling: owned years are chips, gaps a search. */
const SERIES: Array<{
    from: number;
    key: string;
    label: string;
    query: (year: number) => string;
    test: RegExp;
    to: number;
}> = [
    {
        from: 2004,
        key: 'asot-yearmix',
        label: 'ASOT Yearmix',
        query: (year) => `A State of Trance Yearmix ${year}`,
        test: /year\s*mix/i,
        to: 2026,
    },
    {
        from: 2004,
        key: 'essential-mix',
        label: 'Essential Mix',
        query: (year) => `BBC Essential Mix ${year}`,
        test: /essential mix/i,
        to: 2026,
    },
];

const INCOMING: {
    festivals: Array<{ label: string; query: string }>;
    shows: Array<{ label: string; query: string }>;
} = {
    festivals: [
        { label: 'Defqon.1', query: 'Defqon.1 live set' },
        { label: 'Qlimax', query: 'Qlimax live set' },
        { label: 'Dreamstate', query: 'Dreamstate live set' },
        { label: 'Tomorrowland', query: 'Tomorrowland live set' },
        { label: 'Ultra Miami', query: 'Ultra Miami live set' },
        { label: 'EDC', query: 'EDC live set' },
        { label: 'Creamfields', query: 'Creamfields live set' },
    ],
    shows: [
        { label: 'A State of Trance', query: 'A State of Trance episode' },
        { label: 'Group Therapy', query: 'Group Therapy Above & Beyond radio' },
        { label: 'VONYC Sessions', query: 'VONYC Sessions Paul van Dyk' },
        { label: 'Find Your Harmony', query: 'Find Your Harmony Andrew Rayel' },
        { label: 'ASOT Yearmix', query: 'A State of Trance Yearmix' },
        { label: 'Essential Mix', query: 'BBC Essential Mix' },
    ],
};

const textOf = (m: DjSetRow): string => `${m.name || ''} ${m.artist || ''}`;

const yearOf = (m: DjSetRow): number => {
    const explicit = Number(m.year);
    if (Number.isFinite(explicit) && explicit > 1900) {
        return explicit;
    }
    const hit = /(19|20)\d{2}/.exec(textOf(m));

    return hit ? Number(hit[0]) : 0;
};

const dateOf = (created?: string): string => (created ? created.slice(0, 10) : '');

/** Underscore scene names read badly in a shelf: "A_State_of_Trance_Year_Mix_2009" -> spaces. */
const prettyName = (name?: string): string =>
    (name || '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();

const DiscoverDjSetsPage = () => {
    const navigate = useNavigate();
    const server = useCurrentServer();
    const serverUrl = server?.url;
    const serverId = server?.id;

    const [target, setTarget] = useState<BridgeTarget | null | undefined>(undefined);
    const [term, setTerm] = useState('');
    const [category, setCategory] = useState('all');
    const [sort, setSort] = useState<SortKey>('added');
    const [page, setPage] = useState(1);
    const [ownColls, setOwnColls] = useState<Array<{ label: string; query: string }>>([]);
    const [collTerm, setCollTerm] = useState('');
    const [gigsBase, setGigsBase] = useState<string | undefined>(undefined);
    const discoverRef = useRef<HTMLElement>(null);
    const [gapQuery, setGapQuery] = useState<null | { label: string; query: string }>(null);
    const [searchTerm, setSearchTerm] = useState('');
    const searchTyped = useDebounced(searchTerm.trim(), 400);
    const [selArtists, setSelArtists] = useState<string[]>([]);
    const [selShows, setSelShows] = useState<string[]>([]);
    const [selFests, setSelFests] = useState<string[]>([]);
    const [myTags, setMyTags] = useState<{
        artists: string[];
        festivals: string[];
        shows: string[];
    }>({
        artists: [],
        festivals: [],
        shows: [],
    });
    const [followed, setFollowed] = useState<string[]>([]);
    const [tagDraft, setTagDraft] = useState({ artists: '', festivals: '', shows: '' });
    const [tlOpen, setTlOpen] = useState<Record<string, boolean>>({});
    const [tlStates, setTlStates] = useState<Record<string, TracklistState>>({});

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

    useEffect(() => {
        let cancelled = false;

        loadGigsBase().then((resolved) => {
            if (!cancelled) {
                setGigsBase(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        setPage(1);
    }, [category, sort, term]);

    useEffect(() => {
        try {
            const stored = JSON.parse(window.localStorage.getItem('ndlb:collections') || '[]');
            if (Array.isArray(stored)) {
                setOwnColls(stored as Array<{ label: string; query: string }>);
            }
        } catch {
            // no saved collections yet
        }
    }, []);

    useEffect(() => {
        try {
            const raw = JSON.parse(window.localStorage.getItem('ndlb:discover-tags') || 'null');

            if (raw && typeof raw === 'object') {
                setMyTags({
                    artists: Array.isArray(raw.artists) ? raw.artists : [],
                    festivals: Array.isArray(raw.festivals) ? raw.festivals : [],
                    shows: Array.isArray(raw.shows) ? raw.shows : [],
                });
                setFollowed(Array.isArray(raw.followed) ? raw.followed : []);
            }
        } catch {
            // no saved tags yet
        }
    }, []);

    const setsQuery = useQuery({
        enabled: !!target && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchDjSets(target as BridgeTarget, 400, { signal }),
        queryKey: ['ndlb', 'dj-sets', target?.baseUrl],
        // the very first library scan runs in the bridge worker; poll until it lands
        refetchInterval: (query) => (query.state.data?.pending ? 5000 : false),
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    const showsQuery = useQuery({
        enabled: !!target && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchShows(target as BridgeTarget, { signal }),
        queryKey: ['ndlb', 'shows', target?.baseUrl],
        // the first check runs in the bridge worker (4 mixlane searches); poll until it lands
        refetchInterval: (query) => (query.state.data?.pending ? 5000 : false),
        retry: 1,
        staleTime: 10 * 60 * 1000,
    });

    const adjQuery = useQuery({
        enabled: !!target && server?.type === ServerType.NAVIDROME,
        queryFn: ({ signal }) => fetchAdjacentArtists(target as BridgeTarget, { signal }),
        queryKey: ['ndlb', 'adjacent-artists', target?.baseUrl],
        refetchInterval: (query) => (query.state.data?.pending ? 5000 : false),
        retry: 1,
        staleTime: 20 * 60 * 1000,
    });

    const sets = useMemo(() => setsQuery.data?.items ?? [], [setsQuery.data]);

    const stats = useMemo(() => {
        const hours = sets.reduce((sum, m) => sum + (m.durationSec || 0), 0) / 3600;
        const artists = new Set(sets.map((m) => (m.artist || '').trim()).filter(Boolean));
        const added = sets
            .map((m) => dateOf(m.created))
            .filter(Boolean)
            .sort()
            .pop();
        const years = sets.map(yearOf).filter((y) => y > 1900);

        return {
            added,
            artists: artists.size,
            firstYear: years.length > 0 ? Math.min(...years) : 0,
            hours,
            latestYear: years.length > 0 ? Math.max(...years) : 0,
        };
    }, [sets]);

    // "Set of the day": a stable pick per calendar day so the shelf opens on something new.
    // Named sets only (radio shows, yearmixes, live sets) — a "Various Artists" comp is not a hero.
    const pickOfDay = useMemo(() => {
        if (sets.length === 0) {
            return null;
        }
        const pool = sets.filter((m) => {
            const cat = CATEGORIES.find((c) => c.test.test(textOf(m)))?.key;

            return cat !== 'compilation' && !/various/i.test(m.artist || '');
        });
        const from = pool.length > 0 ? pool : sets;
        const day = new Date().toISOString().slice(0, 10);
        let hash = 0;
        for (let i = 0; i < day.length; i += 1) {
            hash = (hash * 31 + day.charCodeAt(i)) % 100003;
        }

        return from[hash % from.length];
    }, [sets]);

    const visible = useMemo(() => {
        const needle = term.trim().toLowerCase();
        let out = sets.filter((m) => {
            if (needle && !textOf(m).toLowerCase().includes(needle)) {
                return false;
            }
            if (category === 'all') {
                return true;
            }
            const cat = CATEGORIES.find((c) => c.test.test(textOf(m)));

            return cat?.key === category;
        });
        out = [...out].sort((a, b) => {
            switch (sort) {
                case 'added':
                    return dateOf(b.created).localeCompare(dateOf(a.created));
                case 'artist':
                    return (a.artist || '').localeCompare(b.artist || '');
                case 'long':
                    return (b.durationSec || 0) - (a.durationSec || 0);
                case 'year':
                    return yearOf(b) - yearOf(a);
                default:
                    return (a.name || '').localeCompare(b.name || '');
            }
        });

        return out;
    }, [category, sets, sort, term]);

    const SET_PAGE_SIZE = 50;
    const pageCount = Math.max(1, Math.ceil(visible.length / SET_PAGE_SIZE));
    const safePage = Math.min(Math.max(1, page), pageCount);
    const shown = visible.slice((safePage - 1) * SET_PAGE_SIZE, safePage * SET_PAGE_SIZE);
    const coverOf = (albumId?: string): string | undefined =>
        albumId
            ? getItemImageUrl({
                  id: albumId,
                  itemType: LibraryItem.ALBUM,
                  serverId,
                  type: 'table',
              })
            : undefined;

    const todayIso = new Date().toISOString().slice(0, 10);
    const nextYearIso = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
    const festQuery = useQuery({
        enabled: !!gigsBase,
        queryFn: ({ signal }) =>
            fetchGigs(
                gigsBase as string,
                { from: todayIso, kind: 'festival', limit: 200, sort: 'date', to: nextYearIso },
                { signal },
            ),
        queryKey: ['ndlb', 'gigs-festivals', gigsBase],
        retry: 1,
        staleTime: 30 * 60 * 1000,
    });

    if (server?.type !== ServerType.NAVIDROME) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>
                    DJ sets need a Navidrome server (the bridge runs on the Navidrome host).
                </div>
            </div>
        );
    }

    if (target === undefined) {
        return (
            <div className={styles.page}>
                <Spinner container size={26} />
            </div>
        );
    }

    if (target === null) {
        return (
            <div className={styles.page}>
                <div className={styles.info}>No bridge configured for DJ sets.</div>
            </div>
        );
    }

    const year = new Date().getFullYear();
    const customYears = Array.from({ length: 16 }, (_, i) => year - i);
    const scanPending = setsQuery.isLoading || setsQuery.data?.pending;

    const openAlbum = (albumId: string) =>
        navigate(generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, { albumId }));

    const toggleTracklist = async (albumId: string) => {
        const opening = !tlOpen[albumId];
        setTlOpen((prev) => ({ ...prev, [albumId]: opening }));
        if (!opening || tlStates[albumId]) {
            return;
        }
        setTlStates((prev) => ({ ...prev, [albumId]: { state: 'loading' } }));
        try {
            const data = await fetchTracklist(target, { albumId });
            setTlStates((prev) => ({ ...prev, [albumId]: { data, state: 'done' } }));
        } catch (err) {
            setTlStates((prev) => ({
                ...prev,
                [albumId]: {
                    error: err instanceof Error ? err.message : 'lookup failed',
                    state: 'error',
                },
            }));
        }
    };

    const followItems = showsQuery.data?.items ?? [];
    const adjItems = adjQuery.data?.items ?? [];

    const saveCollections = (next: Array<{ label: string; query: string }>) => {
        setOwnColls(next);
        try {
            window.localStorage.setItem('ndlb:collections', JSON.stringify(next));
        } catch {
            // storage unavailable: the chips last for this session only
        }
    };

    const addCollection = () => {
        const label = collTerm.trim();
        if (!label) {
            return;
        }
        saveCollections([...ownColls.filter((c) => c.label !== label), { label, query: label }]);
        setCollTerm('');
    };

    const saveTags = (
        next: { artists: string[]; festivals: string[]; shows: string[] },
        nextFollowed: string[] = followed,
    ) => {
        setMyTags(next);
        setFollowed(nextFollowed);
        try {
            window.localStorage.setItem(
                'ndlb:discover-tags',
                JSON.stringify({ ...next, followed: nextFollowed }),
            );
        } catch {
            // storage unavailable: the tags last for this session only
        }
    };

    const addTag = (kind: 'artists' | 'festivals' | 'shows') => {
        const label = tagDraft[kind].trim();
        if (!label) {
            return;
        }
        if (!myTags[kind].includes(label)) {
            saveTags({ ...myTags, [kind]: [...myTags[kind], label] });
        }
        setTagDraft((d) => ({ ...d, [kind]: '' }));
    };

    const removeTag = (kind: 'artists' | 'festivals' | 'shows', label: string) => {
        saveTags({ ...myTags, [kind]: myTags[kind].filter((x) => x !== label) });
        if (kind === 'artists') setSelArtists((prev) => prev.filter((x) => x !== label));
        if (kind === 'shows') setSelShows((prev) => prev.filter((x) => x !== label));
        if (kind === 'festivals') setSelFests((prev) => prev.filter((x) => x !== label));
    };

    const toggleSel = (list: string[], setList: (v: string[]) => void, label: string) =>
        setList(list.includes(label) ? list.filter((x) => x !== label) : [...list, label]);

    const toggleFollow = (label: string) =>
        saveTags(
            myTags,
            followed.includes(label) ? followed.filter((x) => x !== label) : [...followed, label],
        );

    const artistTags = Array.from(new Set([...adjItems.map((a) => a.name), ...myTags.artists]));
    const showTags = Array.from(
        new Set([
            ...followItems.map((f) => f.label),
            ...INCOMING.shows.map((s) => s.label),
            ...myTags.shows,
        ]),
    );
    const festTags = Array.from(
        new Set([...INCOMING.festivals.map((f) => f.label), ...myTags.festivals]),
    );
    const discoverPick = [...selArtists, ...selShows, ...selFests];
    const discoverQuery = [...discoverPick, searchTyped.length >= 2 ? searchTyped : '']
        .filter(Boolean)
        .join(' ');

    const festDate = (label: string): string => {
        const esc = label.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i');
        const ev = (festQuery.data?.events ?? [])
            .filter((e) => re.test(e.title || ''))
            .sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')))[0];
        if (!ev?.start) {
            return '';
        }
        const d = new Date(ev.start);

        return Number.isNaN(d.getTime())
            ? ''
            : d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit' });
    };

    const showRows = Array.from(
        new Set([
            ...followed,
            ...followItems.map((f) => f.label),
            ...INCOMING.shows.map((s) => s.label),
            ...myTags.shows,
        ]),
    ).map((label) => {
        const f = followItems.find((x) => x.label === label);
        const ep = f?.latest?.episode ? `#${f.latest.episode}` : '';
        const date = f?.latest?.uploadDate ? String(f.latest.uploadDate).slice(0, 10) : '';
        const own = f?.ownedMax ? `have #${f.ownedMax}` : '';

        return { label, meta: [ep, date, own].filter(Boolean).join(' · ') };
    });

    const pickShow = (label: string) => {
        setSelShows((prev) => (prev.includes(label) ? prev : [...prev, label]));
        requestAnimationFrame(() =>
            discoverRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        );
    };

    const pickFest = (label: string) => {
        setSelFests((prev) => (prev.includes(label) ? prev : [...prev, label]));
        requestAnimationFrame(() =>
            discoverRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
        );
    };

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <span className={styles.title}>DJ Sets</span>
                </div>
            </div>

            {sets.length > 0 ? (
                <div className={styles.djStats}>
                    <span>
                        <b>{sets.length}</b> sets
                    </span>
                    <span>
                        <b>{stats.hours.toFixed(1)}</b> hours of music
                    </span>
                    <span>
                        <b>{stats.artists}</b> artists
                    </span>
                    {stats.firstYear > 0 ? (
                        <span>
                            span{' '}
                            <b>
                                {stats.firstYear}–{stats.latestYear}
                            </b>
                        </span>
                    ) : null}
                    {stats.added ? (
                        <span>
                            last added <b>{stats.added}</b>
                        </span>
                    ) : null}
                </div>
            ) : null}

            {pickOfDay ? (
                <div className={styles.djHero}>
                    <img
                        alt={pickOfDay.name}
                        className={styles.djHeroCover}
                        onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = 'none';
                        }}
                        src={coverOf(pickOfDay.albumId)}
                    />
                    <div className={styles.djHeroBody}>
                        <span className={styles.djHeroKicker}>Set of the day</span>
                        <button
                            className={`${styles.djHeroTitle} ${styles.textLink}`}
                            onClick={() => openAlbum(pickOfDay.albumId)}
                            title={`Open ${pickOfDay.name}`}
                            type="button"
                        >
                            {prettyName(pickOfDay.name)}
                        </button>
                        <span className={styles.djHeroMeta}>
                            {[
                                pickOfDay.artist,
                                pickOfDay.year,
                                formatDur(pickOfDay.durationSec),
                                `${pickOfDay.songCount ?? 0} track${
                                    (pickOfDay.songCount ?? 0) === 1 ? '' : 's'
                                }`,
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </span>
                        <div className={styles.djHeroActions}>
                            <LibraryAlbumPlayButton
                                albumId={pickOfDay.albumId}
                                serverId={serverId}
                                title={pickOfDay.name}
                            />
                            {pickOfDay.artist ? (
                                <Button
                                    onClick={() => {
                                        setTerm((pickOfDay.artist || '').trim());
                                        setPage(1);
                                        setCategory('all');
                                    }}
                                    size="xs"
                                    variant="subtle"
                                >
                                    More from {pickOfDay.artist}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                </div>
            ) : null}

            <section className={styles.section}>
                <div className={styles.sectionTitle}>
                    <span>Library</span>
                </div>

                {scanPending ? (
                    <div className={styles.info}>
                        <Spinner container size={22} /> The bridge is scanning the library for DJ
                        sets…
                    </div>
                ) : setsQuery.error ? (
                    <div className={styles.info}>
                        DJ sets lookup failed:{' '}
                        {setsQuery.error instanceof Error ? setsQuery.error.message : 'unknown'}
                    </div>
                ) : sets.length === 0 ? (
                    <div className={styles.empty}>No DJ sets found in your library.</div>
                ) : (
                    <>
                        <div className={styles.chipRow}>
                            <button
                                className={category === 'all' ? styles.chipActive : styles.chip}
                                onClick={() => setCategory('all')}
                                type="button"
                            >
                                All ({sets.length})
                            </button>
                            {CATEGORIES.map((c) => {
                                const count = sets.filter(
                                    (m) =>
                                        c.test.test(textOf(m)) &&
                                        CATEGORIES.find((k) => k.test.test(textOf(m)))?.key ===
                                            c.key,
                                ).length;
                                if (count === 0) {
                                    return null;
                                }

                                return (
                                    <button
                                        className={
                                            category === c.key ? styles.chipActive : styles.chip
                                        }
                                        key={c.key}
                                        onClick={() => setCategory(c.key)}
                                        type="button"
                                    >
                                        {c.label} ({count})
                                    </button>
                                );
                            })}
                        </div>
                        <div className={styles.chipRow}>
                            {SORTS.map(([key, label]) => (
                                <button
                                    className={sort === key ? styles.chipActive : styles.chip}
                                    key={key}
                                    onClick={() => setSort(key)}
                                    type="button"
                                >
                                    {label}
                                </button>
                            ))}
                            <TextInput
                                miw={240}
                                onChange={(e) => {
                                    setTerm(e.currentTarget.value);
                                }}
                                placeholder="Filter sets (artist, show, year)…"
                                size="sm"
                                value={term}
                            />
                        </div>

                        {shown.length === 0 ? (
                            <div className={styles.empty}>Nothing matches that filter.</div>
                        ) : (
                            <div className={styles.twoCol}>
                                {splitColumns(shown).map((col, ci) => (
                                    <div className={styles.mixList} key={`setcol${ci}`}>
                                        {col.map((m) => (
                                            <div key={m.albumId || m.name}>
                                                <div className={styles.mixRow}>
                                                    <img
                                                        alt=""
                                                        className={styles.mixRowThumb}
                                                        loading="lazy"
                                                        onError={(e) => {
                                                            (
                                                                e.currentTarget as HTMLImageElement
                                                            ).style.display = 'none';
                                                        }}
                                                        src={coverOf(m.albumId)}
                                                    />
                                                    <div className={styles.mixRowCols}>
                                                        <button
                                                            className={`${styles.mixRowTitle} ${styles.textLink}`}
                                                            onClick={() => openAlbum(m.albumId)}
                                                            title={`Open ${m.name}`}
                                                            type="button"
                                                        >
                                                            {prettyName(m.name)}
                                                        </button>
                                                        <span className={styles.mixRowMeta}>
                                                            {[
                                                                m.artist,
                                                                m.year,
                                                                formatDur(m.durationSec),
                                                                `${m.songCount ?? 0} track${
                                                                    (m.songCount ?? 0) === 1
                                                                        ? ''
                                                                        : 's'
                                                                }`,
                                                                m.created
                                                                    ? `added ${dateOf(m.created)}`
                                                                    : '',
                                                            ]
                                                                .filter(Boolean)
                                                                .join(' · ')}
                                                        </span>
                                                    </div>
                                                    <span className={styles.mixRowSlot}>
                                                        <Button
                                                            onClick={() =>
                                                                toggleTracklist(m.albumId)
                                                            }
                                                            size="xs"
                                                            variant="subtle"
                                                        >
                                                            {tlOpen[m.albumId]
                                                                ? 'Hide tracks'
                                                                : 'Tracklist'}
                                                        </Button>
                                                        <LibraryAlbumPlayButton
                                                            albumId={m.albumId}
                                                            serverId={serverId}
                                                            title={m.name}
                                                        />
                                                    </span>
                                                </div>
                                                {tlOpen[m.albumId] && tlStates[m.albumId] ? (
                                                    <TracklistPanel state={tlStates[m.albumId]} />
                                                ) : null}
                                            </div>
                                        ))}
                                    </div>
                                ))}
                            </div>
                        )}

                        {pageCount > 1 ? (
                            <div className={styles.chipRow}>
                                <Button
                                    disabled={safePage <= 1}
                                    onClick={() => setPage(safePage - 1)}
                                    size="xs"
                                    variant="subtle"
                                >
                                    Previous
                                </Button>
                                <span className={styles.info}>
                                    {safePage} / {pageCount}
                                </span>
                                <Button
                                    disabled={safePage >= pageCount}
                                    onClick={() => setPage(safePage + 1)}
                                    size="xs"
                                    variant="subtle"
                                >
                                    Next
                                </Button>
                            </div>
                        ) : null}
                    </>
                )}
            </section>

            <section className={styles.section}>
                <div className={styles.threeCol}>
                    <div>
                        <div className={styles.sectionTitle}>
                            <span>Collections</span>
                        </div>
                        {SERIES.map((series) => {
                            const owned = new Map<number, DjSetRow>();
                            sets.filter((m) => series.test.test(textOf(m))).forEach((m) => {
                                const y = yearOf(m);
                                if (y >= series.from && y <= series.to && !owned.has(y)) {
                                    owned.set(y, m);
                                }
                            });
                            const years: number[] = [];
                            for (let y = series.from; y <= series.to; y += 1) {
                                years.push(y);
                            }
                            const selYear = gapQuery?.label.startsWith(`${series.label} `)
                                ? gapQuery.label.slice(series.label.length + 1)
                                : null;

                            return (
                                <div key={series.key}>
                                    <div className={styles.colSubTitle}>
                                        {series.label} {owned.size}/{years.length}
                                    </div>
                                    <Select
                                        data={years.map((y) => ({
                                            label: owned.has(y)
                                                ? `${y} · library`
                                                : `${y} · search`,
                                            value: String(y),
                                        }))}
                                        onChange={(value) => {
                                            if (!value) {
                                                return;
                                            }
                                            const y = Number(value);
                                            const hit = owned.get(y);

                                            if (hit) {
                                                openAlbum(hit.albumId);
                                            } else {
                                                setGapQuery({
                                                    label: `${series.label} ${y}`,
                                                    query: series.query(y),
                                                });
                                            }
                                        }}
                                        placeholder="year…"
                                        renderOption={({ option }) => {
                                            const hit = owned.get(Number(option.value));

                                            return (
                                                <span
                                                    className={
                                                        hit ? styles.optLibrary : styles.optSearch
                                                    }
                                                >
                                                    {option.label}
                                                </span>
                                            );
                                        }}
                                        size="xs"
                                        value={selYear}
                                        width={170}
                                    />
                                </div>
                            );
                        })}
                        {ownColls.length > 0 ? (
                            <div>
                                {ownColls.map((c) => (
                                    <div className={styles.ownCollRow} key={c.label}>
                                        <span className={styles.tagWrap}>
                                            <button
                                                className={
                                                    gapQuery?.label === c.label
                                                        ? styles.chipActive
                                                        : styles.chip
                                                }
                                                onClick={() => {
                                                    setGapQuery(
                                                        gapQuery?.label === c.label
                                                            ? null
                                                            : { label: c.label, query: c.query },
                                                    );
                                                }}
                                                title={`Search ${c.query}`}
                                                type="button"
                                            >
                                                {c.label}
                                            </button>
                                            <button
                                                className={styles.tagStar}
                                                onClick={() =>
                                                    saveCollections(
                                                        ownColls.filter((x) => x.label !== c.label),
                                                    )
                                                }
                                                title="Remove this collection"
                                                type="button"
                                            >
                                                ×
                                            </button>
                                        </span>
                                        <Select
                                            data={customYears.map((y) => ({
                                                label: `${y} · search`,
                                                value: String(y),
                                            }))}
                                            onChange={(value) => {
                                                if (!value) {
                                                    return;
                                                }
                                                setGapQuery({
                                                    label: `${c.label} ${value}`,
                                                    query: `${c.query} ${value}`,
                                                });
                                            }}
                                            placeholder="year…"
                                            size="xs"
                                            value={
                                                gapQuery?.label.startsWith(`${c.label} `)
                                                    ? gapQuery.label.slice(c.label.length + 1)
                                                    : null
                                            }
                                            width={120}
                                        />
                                    </div>
                                ))}
                            </div>
                        ) : null}
                        <div className={styles.artistLookup}>
                            <TextInput
                                miw={140}
                                onChange={(e) => setCollTerm(e.currentTarget.value)}
                                placeholder="Add a collection…"
                                size="sm"
                                value={collTerm}
                            />
                            <Button
                                disabled={!collTerm.trim()}
                                onClick={addCollection}
                                size="xs"
                                variant="subtle"
                            >
                                +
                            </Button>
                        </div>
                    </div>
                    <div>
                        <div className={styles.sectionTitle}>
                            <span>Upcoming weekly shows</span>
                        </div>
                        {showRows.map((r) => (
                            <div className={styles.upcomingRow} key={`up-s-${r.label}`}>
                                <button
                                    className={styles.upcomingMain}
                                    onClick={() => pickShow(r.label)}
                                    title="Add this show to Discover and search"
                                    type="button"
                                >
                                    <span className={styles.upcomingName}>{r.label}</span>
                                    {r.meta ? (
                                        <span className={styles.upcomingMeta}>{r.meta}</span>
                                    ) : null}
                                </button>
                                {myTags.shows.includes(r.label) ? (
                                    <button
                                        className={styles.tagStar}
                                        onClick={() => removeTag('shows', r.label)}
                                        title="Remove this show tag"
                                        type="button"
                                    >
                                        ×
                                    </button>
                                ) : null}
                            </div>
                        ))}
                        {showsQuery.data?.pending ? (
                            <div className={styles.info}>
                                <Spinner container size={16} /> checking shows…
                            </div>
                        ) : null}
                        <div className={styles.artistLookup}>
                            <TextInput
                                miw={120}
                                onChange={(e) =>
                                    setTagDraft((d) => ({ ...d, shows: e.currentTarget.value }))
                                }
                                placeholder="Add weekly show…"
                                size="xs"
                                value={tagDraft.shows}
                            />
                            <Button
                                disabled={!tagDraft.shows.trim()}
                                onClick={() => addTag('shows')}
                                size="xs"
                                variant="subtle"
                            >
                                +
                            </Button>
                        </div>
                    </div>
                    <div>
                        <div className={styles.sectionTitle}>
                            <span>Upcoming festivals</span>
                        </div>
                        {festTags.map((label) => (
                            <div className={styles.upcomingRow} key={`up-f-${label}`}>
                                <button
                                    className={styles.upcomingMain}
                                    onClick={() => pickFest(label)}
                                    title="Add this festival to Discover and search"
                                    type="button"
                                >
                                    <span className={styles.upcomingName}>{label}</span>
                                    {festDate(label) ? (
                                        <span className={styles.upcomingMeta}>
                                            {festDate(label)}
                                        </span>
                                    ) : null}
                                </button>
                                {myTags.festivals.includes(label) ? (
                                    <button
                                        className={styles.tagStar}
                                        onClick={() => removeTag('festivals', label)}
                                        title="Remove this festival tag"
                                        type="button"
                                    >
                                        ×
                                    </button>
                                ) : null}
                            </div>
                        ))}
                        <div className={styles.artistLookup}>
                            <TextInput
                                miw={120}
                                onChange={(e) =>
                                    setTagDraft((d) => ({
                                        ...d,
                                        festivals: e.currentTarget.value,
                                    }))
                                }
                                placeholder="Add festival…"
                                size="xs"
                                value={tagDraft.festivals}
                            />
                            <Button
                                disabled={!tagDraft.festivals.trim()}
                                onClick={() => addTag('festivals')}
                                size="xs"
                                variant="subtle"
                            >
                                +
                            </Button>
                        </div>
                    </div>
                </div>
                {gapQuery ? (
                    <MixesSection
                        defaultSort="newest"
                        query={gapQuery.query}
                        title={gapQuery.label}
                    />
                ) : null}
            </section>

            <section className={styles.section} ref={discoverRef}>
                <div className={styles.sectionTitle}>
                    <span>Discover</span>
                </div>
                <div className={styles.artistLookup}>
                    <TextInput
                        miw={320}
                        onChange={(e) => setSearchTerm(e.currentTarget.value)}
                        placeholder="Find a DJ set: artist, festival or show name…"
                        size="sm"
                        value={searchTerm}
                    />
                    {searchTerm ? (
                        <Button onClick={() => setSearchTerm('')} size="xs" variant="subtle">
                            Clear
                        </Button>
                    ) : null}
                </div>
                <div className={styles.threeCol}>
                    <div>
                        <div className={styles.colTitle}>Artist</div>
                        {artistTags.length > 0 ? (
                            <div className={styles.chipRow}>
                                {artistTags.map((label) => {
                                    const from = adjItems.find((a) => a.name === label)?.from;
                                    const custom = myTags.artists.includes(label);

                                    return (
                                        <span className={styles.tagWrap} key={`a-${label}`}>
                                            <button
                                                className={
                                                    selArtists.includes(label)
                                                        ? styles.chipActive
                                                        : styles.chip
                                                }
                                                onClick={() =>
                                                    toggleSel(selArtists, setSelArtists, label)
                                                }
                                                title={from ? `Next to ${from}` : label}
                                                type="button"
                                            >
                                                {label}
                                            </button>
                                            {custom ? (
                                                <button
                                                    className={styles.tagStar}
                                                    onClick={() => removeTag('artists', label)}
                                                    title="Remove this tag"
                                                    type="button"
                                                >
                                                    ×
                                                </button>
                                            ) : null}
                                        </span>
                                    );
                                })}
                            </div>
                        ) : adjQuery.data?.pending ? (
                            <div className={styles.info}>
                                <Spinner container size={18} /> Looking up adjacent artists…
                            </div>
                        ) : null}
                        <div className={styles.artistLookup}>
                            <TextInput
                                miw={150}
                                onChange={(e) =>
                                    setTagDraft((d) => ({
                                        ...d,
                                        artists: e.currentTarget.value,
                                    }))
                                }
                                placeholder="Add artist…"
                                size="sm"
                                value={tagDraft.artists}
                            />
                            <Button
                                disabled={!tagDraft.artists.trim()}
                                onClick={() => addTag('artists')}
                                size="xs"
                                variant="subtle"
                            >
                                +
                            </Button>
                        </div>
                    </div>
                    <div>
                        <div className={styles.colTitle}>Weekly shows</div>
                        <div className={styles.chipRow}>
                            {showTags.map((label) => (
                                <span className={styles.tagWrap} key={`s-${label}`}>
                                    <button
                                        className={
                                            selShows.includes(label)
                                                ? styles.chipActive
                                                : styles.chip
                                        }
                                        onClick={() => toggleSel(selShows, setSelShows, label)}
                                        type="button"
                                    >
                                        {label}
                                    </button>
                                    <button
                                        className={styles.tagStar}
                                        onClick={() => toggleFollow(label)}
                                        title={
                                            followed.includes(label)
                                                ? 'Following (click to stop)'
                                                : 'Follow this show'
                                        }
                                        type="button"
                                    >
                                        {followed.includes(label) ? '★' : '☆'}
                                    </button>
                                    {myTags.shows.includes(label) ? (
                                        <button
                                            className={styles.tagStar}
                                            onClick={() => removeTag('shows', label)}
                                            title="Remove this tag"
                                            type="button"
                                        >
                                            ×
                                        </button>
                                    ) : null}
                                </span>
                            ))}
                        </div>
                        <div className={styles.artistLookup}>
                            <TextInput
                                miw={150}
                                onChange={(e) =>
                                    setTagDraft((d) => ({
                                        ...d,
                                        shows: e.currentTarget.value,
                                    }))
                                }
                                placeholder="Add weekly show…"
                                size="sm"
                                value={tagDraft.shows}
                            />
                            <Button
                                disabled={!tagDraft.shows.trim()}
                                onClick={() => addTag('shows')}
                                size="xs"
                                variant="subtle"
                            >
                                +
                            </Button>
                        </div>
                    </div>
                    <div>
                        <div className={styles.colTitle}>Festival</div>
                        <div className={styles.chipRow}>
                            {festTags.map((label) => (
                                <span className={styles.tagWrap} key={`f-${label}`}>
                                    <button
                                        className={
                                            selFests.includes(label)
                                                ? styles.chipActive
                                                : styles.chip
                                        }
                                        onClick={() => toggleSel(selFests, setSelFests, label)}
                                        type="button"
                                    >
                                        {label}
                                    </button>
                                    {myTags.festivals.includes(label) ? (
                                        <button
                                            className={styles.tagStar}
                                            onClick={() => removeTag('festivals', label)}
                                            title="Remove this tag"
                                            type="button"
                                        >
                                            ×
                                        </button>
                                    ) : null}
                                </span>
                            ))}
                        </div>
                        <div className={styles.artistLookup}>
                            <TextInput
                                miw={150}
                                onChange={(e) =>
                                    setTagDraft((d) => ({
                                        ...d,
                                        festivals: e.currentTarget.value,
                                    }))
                                }
                                placeholder="Add festival…"
                                size="sm"
                                value={tagDraft.festivals}
                            />
                            <Button
                                disabled={!tagDraft.festivals.trim()}
                                onClick={() => addTag('festivals')}
                                size="xs"
                                variant="subtle"
                            >
                                +
                            </Button>
                        </div>
                    </div>
                </div>
                {discoverQuery ? (
                    <MixesSection
                        defaultSort="newest"
                        query={discoverQuery}
                        title={(n) => `${n} match${n === 1 ? '' : 'es'} for ${discoverQuery}`}
                    />
                ) : null}
            </section>

            <section className={styles.section}>
                <MixesSection
                    defaultSort="newest"
                    query={`full dj set ${year}`}
                    title="Fresh sets"
                />
            </section>
        </div>
    );
};

export default DiscoverDjSetsPage;
