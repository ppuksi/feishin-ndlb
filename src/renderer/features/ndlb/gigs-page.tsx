/**
 * Gigs & Festivals page (/gigs) — upcoming club nights, concerts and festivals, matched to the library.
 *
 * Data: the gigs service on CT 130 (192.168.1.40:8692, LAN only, no token) — its OWN guest, separate
 * from the bridge. Contract: docs/gigs-festivals-vision-20261220.md §5.
 *
 * Layout: stats line · When / Where / Sort chips + filter box · SOON · FESTIVALS cards ·
 * ON SALE SOON · CLUB NIGHTS & CONCERTS list · in-app event detail (title click) with Add to calendar.
 * Facets live in the URL (?when=&where=&sort=&match=1&q=) so Back from a detail keeps the view.
 */
import { type InfiniteData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import styles from './discover.module.css';

import {
    fetchGigEvent,
    fetchGigs,
    type GigEvent,
    gigsIcsUrl,
    type GigsQuery,
    type GigsResponse,
    loadGigsBase,
} from '/@/renderer/features/ndlb/bridge';
import { useDebounced } from '/@/renderer/features/ndlb/use-debounced';
import { AppRoute } from '/@/renderer/router/routes';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { TextInput } from '/@/shared/components/text-input/text-input';

type SortKey = 'date' | 'distance' | 'match';
type WhenKey = '3m' | 'all' | 'month' | 'week';
type WhereKey = 'fi' | 'nearby' | 'nordics' | 'travel';

/** Page size for the events list (the gigs API caps `limit` at 200; tested again 2026-12-20). */
const GIGS_PAGE = 150;

const WHEN: Array<[WhenKey, string, number]> = [
    ['week', 'This week', 7],
    ['month', 'This month', 30],
    ['3m', 'Next 3 months', 90],
    ['all', 'All upcoming', 365],
];

const WHERE: Array<[WhereKey, string]> = [
    ['nearby', 'Nearby ≤ 25 km'],
    ['fi', 'Finland'],
    ['nordics', 'Nordics'],
    ['travel', 'Travel-worthy'],
];

const SORTS: Array<[SortKey, string]> = [
    ['date', 'Date'],
    ['distance', 'Distance'],
    ['match', 'Match'],
];

const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

const fmtDay = (iso?: null | string): string => {
    if (!iso) {
        return '';
    }
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
        return '';
    }

    return new Intl.DateTimeFormat('en-GB', {
        day: '2-digit',
        month: '2-digit',
        weekday: 'short',
    }).format(d);
};

const fmtTime = (iso?: null | string): string => {
    if (!iso) {
        return '';
    }
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
        return '';
    }

    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(d);
};

const daysUntil = (iso?: null | string): null | number => {
    if (!iso) {
        return null;
    }
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) {
        return null;
    }

    return Math.ceil((t - Date.now()) / 86400000);
};

const fmtKm = (km?: null | number): string =>
    km === null || km === undefined ? '' : `${km.toFixed(1)} km`;

const DiscoverGigsPage = () => {
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [base, setBase] = useState<string | undefined>(undefined);
    // The open event lives in the URL (`?event=<id>`), so the browser Back button closes the
    // detail instead of leaving the page (it was component state before 2026-12-20).
    const detailId = searchParams.get('event');
    const [term, setTerm] = useState(searchParams.get('q') || '');
    const deferredTerm = useDebounced(term, 350);

    useEffect(() => {
        let cancelled = false;

        loadGigsBase().then((resolved) => {
            if (!cancelled) {
                setBase(resolved);
            }
        });

        return () => {
            cancelled = true;
        };
    }, []);

    const when = (WHEN.find(([k]) => k === searchParams.get('when'))?.[0] || '3m') as WhenKey;
    const where = (WHERE.find(([k]) => k === searchParams.get('where'))?.[0] ||
        'travel') as WhereKey;
    const sort = (SORTS.find(([k]) => k === searchParams.get('sort'))?.[0] || 'date') as SortKey;
    const matchOnly = searchParams.get('match') === '1';

    const setParam = useCallback(
        (key: string, value: null | string, opts?: { replace?: boolean }) => {
            const params = new URLSearchParams(searchParams);

            if (value === null || value === '') {
                params.delete(key);
            } else {
                params.set(key, value);
            }

            // Facet clicks are worth a history entry (Back steps through them); the text filter
            // is not — one entry per keystroke would bury the Back button (2026-12-20 review).
            setSearchParams(params, { replace: opts?.replace ?? false });
        },
        [searchParams, setSearchParams],
    );

    const query = useMemo<GigsQuery>(() => {
        const days = WHEN.find(([k]) => k === when)?.[2] ?? 90;
        const today = new Date();
        const q: GigsQuery = {
            from: isoDate(today),
            sort,
            to: isoDate(new Date(today.getTime() + days * 86400000)),
        };

        if (where === 'nearby') {
            q.radiusKm = 25;
        } else if (where === 'fi') {
            q.country = 'FI';
        } else if (where === 'nordics') {
            q.country = 'nordics';
        }

        if (matchOnly) {
            q.match = true;
        }

        const t = deferredTerm.trim();

        if (t) {
            q.q = t;
        }

        return q;
    }, [deferredTerm, matchOnly, sort, when, where]);

    const gigsQuery = useInfiniteQuery<
        GigsResponse,
        Error,
        InfiniteData<GigsResponse>,
        readonly unknown[],
        number
    >({
        enabled: !!base,
        // The gigs API caps `limit` at 200 (asked 400, got 200): walk the rest with offset so the
        // list can reach `total` (752 events, the page used to show 150 of them and no more).
        getNextPageParam: (last, all) => {
            const fetched = all.reduce((n, p) => n + (p.events?.length ?? 0), 0);
            const got = last.events?.length ?? 0;

            return got >= GIGS_PAGE && fetched < (last.total ?? 0) ? fetched : undefined;
        },
        initialPageParam: 0,
        queryFn: ({ pageParam, signal }) =>
            fetchGigs(
                base as string,
                { ...query, limit: GIGS_PAGE, offset: pageParam },
                { signal },
            ),
        queryKey: ['ndlb', 'gigs', base, query],
        refetchInterval: (q) => (q.state.data?.pages?.[0]?.pending ? 5000 : false),
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const detailQuery = useQuery({
        enabled: !!base && !!detailId,
        queryFn: ({ signal }) => fetchGigEvent(base as string, detailId as string, { signal }),
        queryKey: ['ndlb', 'gig', base, detailId],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const data = gigsQuery.data?.pages?.[0];
    const events = useMemo(
        () => (gigsQuery.data?.pages ?? []).flatMap((p) => p.events ?? []),
        [gigsQuery.data?.pages],
    );
    const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);

    const stats = useMemo(() => {
        const festivals = events.filter((e) => e.kind === 'festival').length;
        const distances = events
            .map((e) => e.distanceKm)
            .filter((d): d is number => typeof d === 'number');
        const nearest = distances.length > 0 ? Math.min(...distances) : null;
        const starts = events.map((e) => e.start).sort();
        const next = starts.length > 0 ? starts[0] : null;

        return { festivals, nearest, next, total: data?.total ?? events.length };
    }, [data?.total, events]);

    const soon = useMemo(
        () =>
            (data?.sections?.soon ?? [])
                .map((id) => byId.get(id))
                .filter((e): e is GigEvent => !!e),
        [byId, data?.sections?.soon],
    );
    const festivals = useMemo(
        () =>
            (data?.sections?.festivals ?? [])
                .map((id) => byId.get(id))
                .filter((e): e is GigEvent => !!e),
        [byId, data?.sections?.festivals],
    );
    const onSaleSoon = useMemo(
        () =>
            (data?.sections?.onSaleSoon ?? [])
                .map((id) => byId.get(id))
                .filter((e): e is GigEvent => !!e),
        [byId, data?.sections?.onSaleSoon],
    );

    const openArtist = useCallback(
        (name: string) => {
            navigate(`${AppRoute.DISCOVER_ARTIST_NAME}?name=${encodeURIComponent(name)}`);
        },
        [navigate],
    );

    const row = (e: GigEvent, key: string) => (
        <div className={styles.gigRow} key={key}>
            <div className={styles.gigDate}>
                <span className={styles.gigDay}>{fmtDay(e.start)}</span>
                <span className={styles.gigTime}>{e.allDay ? '' : fmtTime(e.start)}</span>
            </div>
            <div className={styles.gigBody}>
                <button
                    className={`${styles.gigTitle} ${styles.textLink}`}
                    onClick={() => setParam('event', e.id)}
                    title={e.title}
                    type="button"
                >
                    {e.title}
                </button>
                <span className={styles.gigMeta}>
                    {[e.venue?.name, e.venue?.city, fmtKm(e.distanceKm), e.kind]
                        .filter(Boolean)
                        .join(' · ')}
                </span>
                {(e.lineupCount ?? 0) > 0 ? (
                    <span className={styles.gigLineup}>
                        {(e.lineup ?? []).slice(0, 8).map((a, i) => (
                            <button
                                className={
                                    a.owned
                                        ? styles.gigPipOwned
                                        : a.adjacent
                                          ? styles.gigPipAdjacent
                                          : styles.gigPip
                                }
                                key={`${key}-${a.name}-${i}`}
                                onClick={() => openArtist(a.name)}
                                title={
                                    a.owned
                                        ? 'in your library'
                                        : a.adjacent
                                          ? 'adjacent to your artists'
                                          : 'artist'
                                }
                                type="button"
                            >
                                {a.name}
                            </button>
                        ))}
                        {(e.lineupCount ?? 0) > 8 ? (
                            <span className={styles.gigPipMore}>+{(e.lineupCount ?? 0) - 8}</span>
                        ) : null}
                    </span>
                ) : null}
                <span className={styles.gigLinks}>
                    {(e.links?.tickets ?? []).map((t, i) => (
                        <a
                            className={styles.textLink}
                            href={t.url}
                            key={`${key}-t-${i}`}
                            rel="noreferrer"
                            target="_blank"
                            title={`${t.vendor || 'tickets'}${t.priceMin !== null && t.priceMin !== undefined ? ` from ${t.priceMin} ${t.currency || ''}` : ''}`}
                        >
                            Tickets
                        </a>
                    ))}
                    {e.links?.event ? (
                        <a
                            className={styles.textLink}
                            href={e.links.event}
                            rel="noreferrer"
                            target="_blank"
                        >
                            Event page
                        </a>
                    ) : null}
                    {e.links?.site ? (
                        <a
                            className={styles.textLink}
                            href={e.links.site}
                            rel="noreferrer"
                            target="_blank"
                        >
                            Site
                        </a>
                    ) : null}
                    {(e.match?.owned?.length ?? 0) > 0 ? (
                        <span className={styles.gigMatchTag}>
                            {e.match?.owned?.length} of your artists
                        </span>
                    ) : null}
                </span>
            </div>
        </div>
    );

    if (base === undefined) {
        return (
            <div className={styles.page}>
                <Spinner container size={26} />
            </div>
        );
    }

    if (detailId) {
        const ev = detailQuery.data || byId.get(detailId) || null;
        const count = ev?.start ? daysUntil(ev.start) : null;
        const mapUrl =
            ev?.venue?.lat !== null &&
            ev?.venue?.lat !== undefined &&
            ev?.venue?.lon !== null &&
            ev?.venue?.lon !== undefined
                ? `https://www.openstreetmap.org/?mlat=${ev.venue.lat}&mlon=${ev.venue.lon}#map=16/${ev.venue.lat}/${ev.venue.lon}`
                : null;

        return (
            <div className={styles.page}>
                <div className={styles.header}>
                    <div className={styles.heading}>
                        <button
                            className={styles.textLink}
                            onClick={() => setParam('event', null, { replace: true })}
                            type="button"
                        >
                            ‹ Back
                        </button>
                        <span className={styles.title}>{ev?.title || 'Event'}</span>
                    </div>
                </div>

                {detailQuery.isLoading && !ev ? (
                    <Spinner container size={24} />
                ) : !ev ? (
                    <div className={styles.info}>Event ended or not found.</div>
                ) : (
                    <div className={styles.section}>
                        <div className={styles.gigMeta}>
                            {[
                                ev.kind,
                                fmtDay(ev.start),
                                ev.allDay ? '' : fmtTime(ev.start),
                                ev.end ? `– ${fmtTime(ev.end)}` : '',
                                count === null
                                    ? ''
                                    : count === 0
                                      ? 'today'
                                      : count > 0
                                        ? `in ${count} day${count === 1 ? '' : 's'}`
                                        : '',
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        </div>
                        <div className={styles.gigMeta}>
                            {[
                                ev.venue?.name,
                                ev.venue?.address,
                                ev.venue?.city,
                                fmtKm(ev.distanceKm),
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                            {mapUrl ? (
                                <>
                                    {' '}
                                    <a
                                        className={styles.textLink}
                                        href={mapUrl}
                                        rel="noreferrer"
                                        target="_blank"
                                    >
                                        Map
                                    </a>
                                </>
                            ) : null}
                        </div>

                        {(ev.match?.owned?.length ?? 0) +
                            (ev.match?.adjacent?.length ?? 0) +
                            (ev.match?.genres?.length ?? 0) >
                        0 ? (
                            <div className={styles.gigMeta}>
                                Why this showed up: owned:{' '}
                                {(ev.match?.owned ?? []).join(', ') || '–'} · adjacent to:{' '}
                                {(ev.match?.adjacent ?? []).join(', ') || '–'} · genres:{' '}
                                {(ev.match?.genres ?? []).join(', ') || '–'}
                            </div>
                        ) : null}

                        <div className={styles.gigLineup}>
                            {(ev.lineup ?? []).map((a, i) => (
                                <button
                                    className={
                                        a.owned
                                            ? styles.gigPipOwned
                                            : a.adjacent
                                              ? styles.gigPipAdjacent
                                              : styles.gigPip
                                    }
                                    key={`${a.name}-${i}`}
                                    onClick={() => openArtist(a.name)}
                                    type="button"
                                >
                                    {a.name}
                                </button>
                            ))}
                        </div>

                        {(ev.links?.tickets ?? []).map((t, i) => (
                            <div className={styles.gigMeta} key={`t-${i}`}>
                                {t.vendor || 'Ticket'}
                                {t.priceMin !== null && t.priceMin !== undefined
                                    ? ` · ${t.priceMin}${t.priceMax !== null && t.priceMax !== undefined && t.priceMax !== t.priceMin ? `–${t.priceMax}` : ''} ${t.currency || ''}`
                                    : ''}
                                {t.soldOut ? ' · sold out' : ''}{' '}
                                <a
                                    className={styles.textLink}
                                    href={t.url}
                                    rel="noreferrer"
                                    target="_blank"
                                >
                                    Buy / info
                                </a>
                            </div>
                        ))}

                        <div className={styles.gigLinks}>
                            {ev.links?.event ? (
                                <a
                                    className={styles.textLink}
                                    href={ev.links.event}
                                    rel="noreferrer"
                                    target="_blank"
                                >
                                    Event page
                                </a>
                            ) : null}
                            {ev.links?.site ? (
                                <a
                                    className={styles.textLink}
                                    href={ev.links.site}
                                    rel="noreferrer"
                                    target="_blank"
                                >
                                    Official site
                                </a>
                            ) : null}
                            <a
                                className={styles.textLink}
                                href={gigsIcsUrl(base, ev.id)}
                                rel="noreferrer"
                                target="_blank"
                            >
                                Add to calendar
                            </a>
                        </div>

                        {ev.description ? (
                            <div className={styles.gigMeta}>{ev.description.slice(0, 1200)}</div>
                        ) : null}

                        <div className={styles.gigMeta}>
                            {(ev.sources ?? [])
                                .map((s) => s.source)
                                .filter(Boolean)
                                .join(' · ')}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className={styles.page}>
            <div className={styles.header}>
                <div className={styles.heading}>
                    <span className={styles.title}>Gigs &amp; Festivals</span>
                    <span className={styles.seed}>
                        {data?.home?.label ? `nearby = ${data.home.label}` : ''}
                    </span>
                </div>
            </div>

            {gigsQuery.isError ? (
                <div className={styles.info}>
                    Event source is unreachable —{' '}
                    {(gigsQuery.error as Error)?.message || 'no answer'}.{' '}
                    <button
                        className={styles.textLink}
                        onClick={() => {
                            void gigsQuery.refetch();
                        }}
                        type="button"
                    >
                        Try again
                    </button>
                </div>
            ) : null}

            {data ? (
                <div className={styles.gigStats}>
                    <span>
                        <b>{stats.total}</b> upcoming
                    </span>
                    <span>
                        <b>{stats.festivals}</b> festivals
                    </span>
                    {stats.nearest !== null ? (
                        <span>
                            nearest <b>{stats.nearest.toFixed(1)} km</b>
                        </span>
                    ) : null}
                    {stats.next ? (
                        <span>
                            next <b>{fmtDay(stats.next)}</b>
                        </span>
                    ) : null}
                </div>
            ) : null}

            {data?.pending ? (
                <div className={styles.info}>
                    <Spinner container size={18} /> the crawler is filling the events in…
                </div>
            ) : null}

            <div className={styles.chipRow}>
                {WHEN.map(([key, label]) => (
                    <button
                        className={when === key ? styles.chipActive : styles.chip}
                        key={key}
                        onClick={() => setParam('when', key === '3m' ? null : key)}
                        type="button"
                    >
                        {label}
                    </button>
                ))}
            </div>

            <div className={styles.chipRow}>
                {WHERE.map(([key, label]) => (
                    <button
                        className={where === key ? styles.chipActive : styles.chip}
                        key={key}
                        onClick={() => setParam('where', key === 'travel' ? null : key)}
                        type="button"
                    >
                        {label}
                    </button>
                ))}
            </div>

            <div className={styles.chipRow}>
                {SORTS.map(([key, label]) => (
                    <button
                        className={sort === key ? styles.chipActive : styles.chip}
                        key={key}
                        onClick={() => setParam('sort', key === 'date' ? null : key)}
                        type="button"
                    >
                        {label}
                    </button>
                ))}
                <button
                    className={matchOnly ? styles.chipActive : styles.chip}
                    onClick={() => setParam('match', matchOnly ? null : '1')}
                    type="button"
                >
                    only with a library match
                </button>
                <TextInput
                    miw={220}
                    onChange={(e) => {
                        setTerm(e.currentTarget.value);
                        setParam('q', e.currentTarget.value || null, { replace: true });
                    }}
                    placeholder="filter: artist, venue, city…"
                    value={term}
                />
            </div>

            {gigsQuery.isLoading ? (
                <Spinner container size={24} />
            ) : gigsQuery.isError ? null : events.length === 0 ? (
                <div className={styles.info}>
                    Nothing here yet.{' '}
                    {where === 'nearby' ? (
                        <button
                            className={styles.textLink}
                            onClick={() => setParam('where', null)}
                            type="button"
                        >
                            widen the range
                        </button>
                    ) : null}{' '}
                    {matchOnly ? (
                        <button
                            className={styles.textLink}
                            onClick={() => setParam('match', null)}
                            type="button"
                        >
                            turn off the library-match filter
                        </button>
                    ) : null}
                </div>
            ) : (
                <>
                    {soon.length > 0 ? (
                        <div className={styles.gigSection}>
                            <div className={styles.sectionTitle}>
                                Soon — the next {soon.length} events
                            </div>
                            {soon.map((e) => row(e, e.id))}
                        </div>
                    ) : null}

                    {festivals.length > 0 ? (
                        <div className={styles.gigSection}>
                            <div className={styles.sectionTitle}>
                                Festivals — upcoming, sorted by date
                            </div>
                            <div className={styles.festivalGrid}>
                                {festivals.map((e) => (
                                    <div className={styles.festivalCard} key={`f-${e.id}`}>
                                        <button
                                            className={`${styles.gigTitle} ${styles.textLink}`}
                                            onClick={() => setParam('event', e.id)}
                                            title={e.title}
                                            type="button"
                                        >
                                            {e.title}
                                        </button>
                                        <span className={styles.gigMeta}>
                                            {[fmtDay(e.start), e.venue?.city, fmtKm(e.distanceKm)]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </span>
                                        {(e.match?.owned?.length ?? 0) > 0 ? (
                                            <span className={styles.gigMatchTag}>
                                                {e.match?.owned?.length} of your artists
                                            </span>
                                        ) : null}
                                        <span className={styles.gigLinks}>
                                            {e.links?.site ? (
                                                <a
                                                    className={styles.textLink}
                                                    href={e.links.site}
                                                    rel="noreferrer"
                                                    target="_blank"
                                                >
                                                    Site
                                                </a>
                                            ) : null}
                                            {(e.links?.tickets ?? []).map((t, i) => (
                                                <a
                                                    className={styles.textLink}
                                                    href={t.url}
                                                    key={`ft-${i}`}
                                                    rel="noreferrer"
                                                    target="_blank"
                                                >
                                                    Tickets
                                                </a>
                                            ))}
                                            {e.links?.event ? (
                                                <a
                                                    className={styles.textLink}
                                                    href={e.links.event}
                                                    rel="noreferrer"
                                                    target="_blank"
                                                >
                                                    Event page
                                                </a>
                                            ) : null}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : null}

                    {onSaleSoon.length > 0 ? (
                        <div className={styles.gigSection}>
                            <div className={styles.sectionTitle}>
                                On sale soon — announced, ticket window opens later
                            </div>
                            {onSaleSoon.map((e) => row(e, `sale-${e.id}`))}
                        </div>
                    ) : null}

                    <div className={styles.gigSection}>
                        <div className={styles.sectionTitle}>
                            Club nights &amp; concerts — the list ({events.length} of {stats.total})
                        </div>
                        {events.map((e) => row(e, e.id))}
                        {gigsQuery.hasNextPage ? (
                            <div className={styles.gigLinks}>
                                <button
                                    className={styles.textLink}
                                    disabled={gigsQuery.isFetchingNextPage}
                                    onClick={() => {
                                        void gigsQuery.fetchNextPage();
                                    }}
                                    type="button"
                                >
                                    {gigsQuery.isFetchingNextPage
                                        ? 'Loading…'
                                        : `Show more (${events.length} of ${stats.total})`}
                                </button>
                            </div>
                        ) : null}
                    </div>
                </>
            )}
        </div>
    );
};

export default DiscoverGigsPage;
