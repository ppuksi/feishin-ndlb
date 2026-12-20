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
    addGigLocation,
    deleteGigLocation,
    fetchGigEvent,
    fetchGigLocations,
    fetchGigs,
    type GigEvent,
    type GigLocation,
    gigsIcsUrl,
    type GigsQuery,
    type GigsResponse,
    loadGigsBase,
} from '/@/renderer/features/ndlb/bridge';
import { splitColumns } from '/@/renderer/features/ndlb/mix-utils';
import { useDebounced } from '/@/renderer/features/ndlb/use-debounced';
import { AppRoute } from '/@/renderer/router/routes';
import { Button } from '/@/shared/components/button/button';
import { Group } from '/@/shared/components/group/group';
import { Modal } from '/@/shared/components/modal/modal';
import { Select } from '/@/shared/components/select/select';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { Stack } from '/@/shared/components/stack/stack';
import { TextInput } from '/@/shared/components/text-input/text-input';

type SortKey = 'date' | 'distance' | 'match';
type ViewKey = 'cal' | 'list';
type WhenKey = '3m' | 'all' | 'month' | 'week' | 'weekend';
type WhereKey = 'fi' | 'nearby' | 'nordics' | 'travel';

/* Distance origin: the service's home by default, or a saved location picked in the header.
   The choice is per client (localStorage) and travels as lat/lon/label on every /events call. */
const ORIGIN_KEY = 'ndlb:gigs-origin';

const originValue = (l: GigLocation) => `${l.lat.toFixed(4)},${l.lon.toFixed(4)}`;

const readOrigin = (): GigLocation | null => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(ORIGIN_KEY) || 'null');

        if (raw && typeof raw.lat === 'number' && typeof raw.lon === 'number') {
            return { label: String(raw.label || 'Custom'), lat: raw.lat, lon: raw.lon };
        }
    } catch {
        /* ignore corrupt value */
    }

    return null;
};

const writeOrigin = (o: GigLocation | null) => {
    try {
        if (o) {
            window.localStorage.setItem(ORIGIN_KEY, JSON.stringify(o));
        } else {
            window.localStorage.removeItem(ORIGIN_KEY);
        }
    } catch {
        /* localStorage unavailable */
    }
};

/** Page size for the events list (the gigs API caps `limit` at 200; tested again 2026-12-20). */
const GIGS_PAGE = 150;

const WHEN: Array<[WhenKey, string, number]> = [
    ['week', 'This week', 7],
    ['weekend', 'This weekend', 0],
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

const VIEWS: Array<[ViewKey, string]> = [
    ['list', 'List'],
    ['cal', 'Calendar'],
];

const MONTH_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Local-date key YYYY-MM-DD (the event's `start` is an ISO string with offset). */
const dayKeyOf = (iso: string): string => iso.slice(0, 10);

const dateKey = (d: Date): string =>
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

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
    const [origin, setOrigin] = useState<GigLocation | null>(() => readOrigin());
    const [locModal, setLocModal] = useState(false);
    const [locLabel, setLocLabel] = useState('');
    const [locLat, setLocLat] = useState('');
    const [locLon, setLocLon] = useState('');
    const [locBusy, setLocBusy] = useState(false);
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
    const view = (searchParams.get('view') === 'cal' ? 'cal' : 'list') as ViewKey;
    const monthParam = searchParams.get('month');
    // The calendar browses one month at a time: ?month=YYYY-MM (defaults to the current month).
    const monthStart = useMemo(() => {
        const m = /^(\d{4})-(\d{2})$/.exec(monthParam || '');
        if (m) {
            return new Date(Number(m[1]), Number(m[2]) - 1, 1);
        }
        const d = new Date();

        return new Date(d.getFullYear(), d.getMonth(), 1);
    }, [monthParam]);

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

        if (when === 'weekend') {
            // through the end of the coming Sunday (Mon=0 … Sun=6)
            const dow = (today.getDay() + 6) % 7;
            const toSunday = (6 - dow + 7) % 7;
            q.to = isoDate(new Date(today.getTime() + (toSunday + 1) * 86400000));
        }

        if (view === 'cal') {
            // calendar mode asks for the month on screen (+ the first week of the next one)
            q.from = isoDate(today);
            q.to = isoDate(new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 7));
        }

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

        if (origin) {
            q.label = origin.label;
            q.lat = origin.lat;
            q.lon = origin.lon;
        }

        const t = deferredTerm.trim();

        if (t) {
            q.q = t;
        }

        return q;
    }, [deferredTerm, matchOnly, monthStart, origin, sort, view, when, where]);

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

    const {
        fetchNextPage: fetchMoreGigs,
        hasNextPage: hasNextGigs,
        isFetchingNextPage,
    } = gigsQuery;

    // Calendar view needs the whole month in memory: walk the remaining pages while there is more.
    useEffect(() => {
        if (view === 'cal' && hasNextGigs && !isFetchingNextPage) {
            void fetchMoreGigs();
        }
    }, [fetchMoreGigs, hasNextGigs, isFetchingNextPage, view]);

    const detailQuery = useQuery({
        enabled: !!base && !!detailId,
        queryFn: ({ signal }) => fetchGigEvent(base as string, detailId as string, { signal }),
        queryKey: ['ndlb', 'gig', base, detailId],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const locationsQuery = useQuery({
        enabled: !!base,
        queryFn: ({ signal }) => fetchGigLocations(base as string, { signal }),
        queryKey: ['ndlb', 'gig-locations', base],
        retry: 1,
        staleTime: 5 * 60 * 1000,
    });

    const originOptions = useMemo(() => {
        const home = locationsQuery.data?.home;
        const out = [{ label: home?.label ? `${home.label} (home)` : 'Home', value: 'home' }];

        (locationsQuery.data?.locations ?? []).forEach((l) => {
            out.push({ label: l.label, value: originValue(l) });
        });

        // A remembered origin that was deleted from the DB still needs an option, otherwise the
        // Select value matches nothing, Mantine warns and the choice looks reset.
        if (origin && !out.some((o) => o.value === originValue(origin))) {
            out.push({ label: origin.label, value: originValue(origin) });
        }

        return out;
    }, [locationsQuery.data, origin]);

    const saveLoc = () => {
        const label = locLabel.trim();
        const lat = Number(locLat.replace(',', '.'));
        const lon = Number(locLon.replace(',', '.'));

        if (!base || !label || !Number.isFinite(lat) || !Number.isFinite(lon)) {
            return;
        }
        setLocBusy(true);
        void addGigLocation(base, { label, lat, lon })
            .then(() => {
                setLocLabel('');
                setLocLat('');
                setLocLon('');
                setLocModal(false);

                return locationsQuery.refetch();
            })
            .catch(() => {
                /* the modal stays open on a refused save */
            })
            .finally(() => setLocBusy(false));
    };

    const dropLoc = (id?: number) => {
        if (!base || !id) {
            return;
        }
        void deleteGigLocation(base, id)
            .then(() => locationsQuery.refetch())
            .catch(() => {
                /* ignore */
            });
    };

    const data = gigsQuery.data?.pages?.[0];
    const events = useMemo(
        () => (gigsQuery.data?.pages ?? []).flatMap((p) => p.events ?? []),
        [gigsQuery.data?.pages],
    );
    const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
    const byDay = useMemo(() => {
        const map = new Map<string, GigEvent[]>();

        events.forEach((e) => {
            const key = dayKeyOf(e.start);
            const list = map.get(key);

            if (list) {
                list.push(e);
            } else {
                map.set(key, [e]);
            }
        });

        return map;
    }, [events]);

    const monthLabel = useMemo(
        () =>
            new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(monthStart),
        [monthStart],
    );

    const calWeeks = useMemo(() => {
        const first = new Date(monthStart.getFullYear(), monthStart.getMonth(), 1);
        const startOffset = (first.getDay() + 6) % 7; // Monday first
        let cursor = new Date(first.getFullYear(), first.getMonth(), 1 - startOffset);
        const weeks: Date[][] = [];

        for (let w = 0; w < 6; w++) {
            const row: Date[] = [];

            for (let d = 0; d < 7; d++) {
                row.push(cursor);
                cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1);
            }

            weeks.push(row);

            if (cursor.getMonth() !== first.getMonth()) {
                break;
            }
        }

        return weeks;
    }, [monthStart]);

    const moveMonth = useCallback(
        (delta: number) => {
            const d = new Date(monthStart.getFullYear(), monthStart.getMonth() + delta, 1);
            const params = new URLSearchParams(searchParams);
            params.set('month', `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`);
            params.delete('day');
            setSearchParams(params);
        },
        [monthStart, searchParams, setSearchParams],
    );

    const selectedDay = searchParams.get('day');
    const dayLongLabel = useMemo(() => {
        if (!selectedDay) {
            return '';
        }
        const d = new Date(`${selectedDay}T12:00:00`);

        return new Intl.DateTimeFormat('en-GB', {
            day: 'numeric',
            month: 'long',
            weekday: 'long',
        }).format(d);
    }, [selectedDay]);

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
            {e.image ? (
                <img alt="" className={styles.gigThumb} loading="lazy" src={e.image} />
            ) : (
                <span className={styles.gigThumbEmpty}>
                    {(e.kind || '?').slice(0, 1).toUpperCase()}
                </span>
            )}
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

    const calendar = (
        <div className={styles.calWrap}>
            <div className={styles.calHead}>
                <button className={styles.chip} onClick={() => moveMonth(-1)} type="button">
                    ‹ Prev
                </button>
                <span className={styles.calTitle}>{monthLabel}</span>
                <button className={styles.chip} onClick={() => moveMonth(1)} type="button">
                    Next ›
                </button>
                {monthParam ? (
                    <button
                        className={styles.chip}
                        onClick={() => setParam('month', null)}
                        type="button"
                    >
                        This month
                    </button>
                ) : null}
                {isFetchingNextPage || hasNextGigs ? (
                    <span className={styles.gigMeta}>loading the month…</span>
                ) : null}
                <span className={styles.gigMeta}>{events.length} events in view</span>
            </div>
            <div className={styles.calGrid}>
                {MONTH_DAYS.map((d) => (
                    <div className={styles.calDow} key={d}>
                        {d}
                    </div>
                ))}
                {calWeeks.map((week) =>
                    week.map((day) => {
                        const key = dateKey(day);
                        const dayEvents = byDay.get(key) ?? [];
                        const inMonth = day.getMonth() === monthStart.getMonth();
                        const isToday = key === dateKey(new Date());

                        const isSelected = selectedDay === key;

                        return (
                            <div
                                className={`${styles.calCell} ${inMonth ? '' : styles.calCellOut} ${isToday ? styles.calToday : ''} ${isSelected ? styles.calSelected : ''}`}
                                key={key}
                                onClick={() => setParam('day', isSelected ? null : key)}
                                role="presentation"
                                title={`${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
                            >
                                <div className={styles.calDay}>{day.getDate()}</div>
                                {dayEvents.slice(0, 2).map((e) => (
                                    <button
                                        className={`${styles.calChip} ${
                                            e.kind === 'festival'
                                                ? styles.calChipFestival
                                                : e.kind === 'club'
                                                  ? styles.calChipClub
                                                  : ''
                                        }`}
                                        key={e.id}
                                        onClick={(ev) => {
                                            ev.stopPropagation();
                                            setParam('event', e.id);
                                        }}
                                        title={`${e.allDay ? '' : `${fmtTime(e.start)} `}${e.title}${e.venue?.city ? ` · ${e.venue.city}` : ''}`}
                                        type="button"
                                    >
                                        {e.image ? (
                                            <img
                                                alt=""
                                                className={styles.calChipImg}
                                                loading="lazy"
                                                src={e.image}
                                            />
                                        ) : null}
                                        <span className={styles.calChipText}>{e.title}</span>
                                    </button>
                                ))}
                                {dayEvents.length > 2 ? (
                                    <span className={styles.calMore}>
                                        +{dayEvents.length - 2} more
                                    </span>
                                ) : null}
                            </div>
                        );
                    }),
                )}
            </div>
            {selectedDay && (byDay.get(selectedDay) ?? []).length > 0 ? (
                <div className={styles.gigSection}>
                    <div className={styles.sectionTitle}>
                        {dayLongLabel} — {(byDay.get(selectedDay) ?? []).length} events{' '}
                        <button
                            className={styles.textLink}
                            onClick={() => setParam('day', null)}
                            type="button"
                        >
                            close
                        </button>
                    </div>
                    {(byDay.get(selectedDay) ?? []).map((e) => row(e, `day-${e.id}`))}
                </div>
            ) : (
                <span className={styles.gigMeta}>Click a day to list everything on it.</span>
            )}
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
                        {ev.image ? <img alt="" className={styles.gigHero} src={ev.image} /> : null}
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
                    <Select
                        data={originOptions}
                        onChange={(value) => {
                            if (!value) {
                                return;
                            }
                            if (value === 'home') {
                                setOrigin(null);
                                writeOrigin(null);
                                return;
                            }
                            const hit = (locationsQuery.data?.locations ?? []).find(
                                (l) => originValue(l) === value,
                            );

                            if (hit) {
                                setOrigin({ label: hit.label, lat: hit.lat, lon: hit.lon });
                                writeOrigin({ label: hit.label, lat: hit.lat, lon: hit.lon });
                            }
                        }}
                        placeholder={locationsQuery.data?.home?.label || 'origin'}
                        size="xs"
                        value={origin ? originValue(origin) : 'home'}
                        width={190}
                    />
                    <button
                        className={styles.addBtn}
                        onClick={() => setLocModal(true)}
                        title="Add or remove saved locations"
                        type="button"
                    >
                        +
                    </button>
                </div>
            </div>

            {locModal ? (
                <Modal
                    handlers={{
                        close: () => setLocModal(false),
                        open: () => {},
                        toggle: () => {},
                    }}
                    opened
                    size="md"
                    title="Search locations"
                >
                    <Stack gap="xs">
                        <TextInput
                            label="Label"
                            onChange={(e) => setLocLabel(e.currentTarget.value)}
                            placeholder="Helsinki"
                            size="xs"
                            value={locLabel}
                        />
                        <TextInput
                            label="Latitude"
                            onChange={(e) => setLocLat(e.currentTarget.value)}
                            placeholder="60.1699"
                            size="xs"
                            value={locLat}
                        />
                        <TextInput
                            label="Longitude"
                            onChange={(e) => setLocLon(e.currentTarget.value)}
                            placeholder="24.9384"
                            size="xs"
                            value={locLon}
                        />
                        <Group gap="xs">
                            <Button
                                disabled={locBusy || !locLabel.trim() || !locLat || !locLon}
                                onClick={saveLoc}
                                size="xs"
                                variant="filled"
                            >
                                Save
                            </Button>
                            <Button onClick={() => setLocModal(false)} size="xs" variant="subtle">
                                Cancel
                            </Button>
                        </Group>
                        <div>
                            {(locationsQuery.data?.locations ?? []).map((l) => (
                                <div className={styles.upcomingRow} key={l.id ?? l.label}>
                                    <span className={styles.upcomingName}>{l.label}</span>
                                    <button
                                        className={styles.tagStar}
                                        onClick={() => dropLoc(l.id)}
                                        title="Remove this location"
                                        type="button"
                                    >
                                        ×
                                    </button>
                                </div>
                            ))}
                        </div>
                    </Stack>
                </Modal>
            ) : null}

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

            <div className={styles.filterRow}>
                <div className={styles.filterField}>
                    <span className={styles.filterLabel}>When</span>
                    <Select
                        data={WHEN.map(([key, label]) => ({ label, value: key }))}
                        onChange={(value) =>
                            setParam('when', !value || value === '3m' ? null : value)
                        }
                        size="xs"
                        value={when}
                        width={150}
                    />
                </div>
                <div className={styles.filterField}>
                    <span className={styles.filterLabel}>Where</span>
                    <Select
                        data={WHERE.map(([key, label]) => ({ label, value: key }))}
                        onChange={(value) =>
                            setParam('where', !value || value === 'travel' ? null : value)
                        }
                        size="xs"
                        value={where}
                        width={150}
                    />
                </div>
                <div className={styles.filterField}>
                    <span className={styles.filterLabel}>Sort</span>
                    <Select
                        data={SORTS.map(([key, label]) => ({ label, value: key }))}
                        onChange={(value) =>
                            setParam('sort', !value || value === 'date' ? null : value)
                        }
                        size="xs"
                        value={sort}
                        width={120}
                    />
                </div>
                <div className={styles.filterField}>
                    <span className={styles.filterLabel}>View</span>
                    <Select
                        data={VIEWS.map(([key, label]) => ({ label, value: key }))}
                        onChange={(value) =>
                            setParam('view', !value || value === 'list' ? null : value)
                        }
                        size="xs"
                        value={view}
                        width={120}
                    />
                </div>
                <div className={styles.filterField}>
                    <span className={styles.filterLabel}>Library match</span>
                    <Select
                        data={[
                            { label: 'Any event', value: 'any' },
                            { label: 'Only with a library match', value: 'match' },
                        ]}
                        onChange={(value) => setParam('match', value === 'match' ? '1' : null)}
                        size="xs"
                        value={matchOnly ? 'match' : 'any'}
                        width={170}
                    />
                </div>
                <div className={styles.filterField}>
                    <span className={styles.filterLabel}>Filter</span>
                    <TextInput
                        miw={220}
                        onChange={(e) => {
                            setTerm(e.currentTarget.value);
                            setParam('q', e.currentTarget.value || null, { replace: true });
                        }}
                        placeholder="artist, venue, city…"
                        size="xs"
                        value={term}
                    />
                </div>
            </div>

            {gigsQuery.isLoading ? (
                <Spinner container size={24} />
            ) : gigsQuery.isError ? null : view === 'cal' ? (
                calendar
            ) : events.length === 0 ? (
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
                            <div className={styles.twoCol}>
                                {splitColumns(soon).map((col, ci) => (
                                    <div key={`sooncol-${ci}`}>{col.map((e) => row(e, e.id))}</div>
                                ))}
                            </div>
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
                                        {e.image ? (
                                            <img
                                                alt=""
                                                className={styles.festivalImg}
                                                loading="lazy"
                                                src={e.image}
                                            />
                                        ) : null}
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
                            <div className={styles.twoCol}>
                                {splitColumns(onSaleSoon).map((col, ci) => (
                                    <div key={`salecol-${ci}`}>
                                        {col.map((e) => row(e, `sale-${e.id}`))}
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : null}

                    <div className={styles.gigSection}>
                        <div className={styles.sectionTitle}>
                            Club nights &amp; concerts — the list ({events.length} of {stats.total})
                        </div>
                        <div className={styles.twoCol}>
                            {splitColumns(events).map((col, ci) => (
                                <div key={`gigcol-${ci}`}>{col.map((e) => row(e, e.id))}</div>
                            ))}
                        </div>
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
