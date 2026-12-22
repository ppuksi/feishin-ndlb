import { useQueryClient } from '@tanstack/react-query';
import isElectron from 'is-electron';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { readAutoFetch, writeAutoFetch } from '/@/renderer/features/ndlb/autofetch';
import {
    type BridgeTarget,
    deriveBridgeUrl,
    fetchMixFeeds,
    type MixFeed,
    updateMixFeeds,
} from '/@/renderer/features/ndlb/bridge';
import { type GigsView, readGigsView, writeGigsView } from '/@/renderer/features/ndlb/gigs-view';
import { clearLocalMarkers } from '/@/renderer/features/ndlb/local-markers';
import {
    MIX_ENGINES,
    type MixedBag,
    readMixedBag,
    writeMixedBag,
} from '/@/renderer/features/ndlb/mixed-bag';
import { type TagKind, type TagLists, TagListsEditor } from '/@/renderer/features/ndlb/tag-manager';
import {
    SettingOption,
    SettingsSection,
} from '/@/renderer/features/settings/components/settings-section';
import { useCurrentServer } from '/@/renderer/store';
import { Badge } from '/@/shared/components/badge/badge';
import { Button } from '/@/shared/components/button/button';
import { Checkbox } from '/@/shared/components/checkbox/checkbox';
import { Group } from '/@/shared/components/group/group';
import { Select } from '/@/shared/components/select/select';
import { Stack } from '/@/shared/components/stack/stack';
import { Switch } from '/@/shared/components/switch/switch';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { Text } from '/@/shared/components/text/text';
import { toast } from '/@/shared/components/toast/toast';

/**
 * ndlb fork: settings screen for the ndlb bridge connection.
 *
 * The values live in Feishin's electron-store under the key `ndlb` (the same key the
 * ndlb API client in features/ndlb/bridge.ts reads), with a localStorage mirror for the
 * browser build. Saving here takes effect on the next request; no restart needed.
 */

const SETTINGS_KEY = 'ndlb';

interface NdlbStoreConfig {
    baseUrl?: string;
    enabled?: boolean;
    gigsApiBase?: string;
    token?: string;
}

const normalizeUrl = (value: string) => value.trim().replace(/\/+$/, '');

const readConfig = async (): Promise<NdlbStoreConfig> => {
    if (isElectron() && window.api?.localSettings) {
        try {
            const stored = (await window.api.localSettings.get(
                SETTINGS_KEY,
            )) as NdlbStoreConfig | null;

            if (stored && typeof stored === 'object') {
                return stored;
            }
        } catch {
            // fall through to the localStorage mirror
        }
    }

    try {
        return (JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? 'null') ??
            {}) as NdlbStoreConfig;
    } catch {
        return {};
    }
};

const writeConfig = (config: NdlbStoreConfig) => {
    if (isElectron() && window.api?.localSettings) {
        window.api.localSettings.set(SETTINGS_KEY, config as unknown as Record<string, unknown>);
    }

    try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(config));
    } catch {
        // storage unavailable: the electron store already has the value
    }
};

const probeBridge = async (baseUrl: string): Promise<string> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);

    try {
        const res = await fetch(`${baseUrl}/status`, { signal: controller.signal });

        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }

        return `Bridge answered HTTP ${res.status}`;
    } catch (error) {
        if ((error as Error).name === 'AbortError') {
            throw new Error('timed out after 8 s');
        }

        throw error;
    } finally {
        window.clearTimeout(timer);
    }
};

export const NdlbSettings = memo(() => {
    const currentServer = useCurrentServer();
    const queryClient = useQueryClient();
    const [loaded, setLoaded] = useState(false);
    const [enabled, setEnabled] = useState(true);
    const [baseUrl, setBaseUrl] = useState('');
    const [token, setToken] = useState('');
    const [gigsApiBase, setGigsApiBase] = useState('');
    const [dirty, setDirty] = useState(false);
    const [testing, setTesting] = useState(false);
    const [status, setStatus] = useState<null | string>(null);
    const alive = useRef(true);

    useEffect(() => {
        alive.current = true;

        readConfig().then((config) => {
            if (!alive.current) return;
            setEnabled(config.enabled !== false);
            setBaseUrl(config.baseUrl ?? '');
            setToken(config.token ?? '');
            setGigsApiBase(config.gigsApiBase ?? '');
            setLoaded(true);
        });

        return () => {
            alive.current = false;
        };
    }, []);

    const handleSave = useCallback(() => {
        const config: NdlbStoreConfig = {
            enabled,
        };

        const cleanBase = normalizeUrl(baseUrl);
        const cleanToken = token.trim();
        const cleanGigs = normalizeUrl(gigsApiBase);

        if (cleanBase) config.baseUrl = cleanBase;
        if (cleanToken) config.token = cleanToken;
        if (cleanGigs) config.gigsApiBase = cleanGigs;

        writeConfig(config);
        setBaseUrl(cleanBase);
        setGigsApiBase(cleanGigs);
        setDirty(false);
        toast.success({ message: 'ndlb settings saved' });
    }, [baseUrl, enabled, gigsApiBase, token]);

    const handleTest = useCallback(async () => {
        const target = normalizeUrl(baseUrl) || deriveBridgeUrl(currentServer?.url) || '';

        if (!target) {
            toast.error({ message: 'No bridge URL and no server URL to derive one from' });
            return;
        }

        setTesting(true);
        setStatus(null);

        try {
            const reply = await probeBridge(target);
            if (alive.current) setStatus(`${reply} (${target})`);
        } catch (error) {
            const message = (error as Error).message || String(error);
            if (alive.current) setStatus(`Unreachable at ${target}: ${message}`);
            toast.error({ message: `Bridge unreachable: ${message}` });
        } finally {
            if (alive.current) setTesting(false);
        }
    }, [baseUrl, currentServer?.url]);

    const derivedHint = deriveBridgeUrl(currentServer?.url);

    const readTagLists = (): TagLists => {
        const empty: TagLists = { artists: [], collections: [], festivals: [], shows: [] };

        try {
            const raw = JSON.parse(window.localStorage.getItem('ndlb:discover-tags') || 'null');
            const colls = JSON.parse(window.localStorage.getItem('ndlb:collections') || '[]');

            return {
                artists: Array.isArray(raw?.artists) ? raw.artists : [],
                collections: Array.isArray(colls) ? colls : [],
                festivals: Array.isArray(raw?.festivals) ? raw.festivals : [],
                shows: Array.isArray(raw?.shows) ? raw.shows : [],
            };
        } catch {
            return empty;
        }
    };

    const [tags, setTags] = useState<TagLists>(() => readTagLists());
    const [bag, setBag] = useState<MixedBag>(() => readMixedBag());
    const [gigsView, setGigsView] = useState<GigsView>(() => readGigsView());
    const [autoFetch, setAutoFetch] = useState(() => readAutoFetch());
    const [feeds, setFeeds] = useState<MixFeed[]>([]);
    const [feedDraft, setFeedDraft] = useState({ label: '', url: '' });

    const feedTarget = useMemo<BridgeTarget | null>(() => {
        const url = normalizeUrl(baseUrl) || deriveBridgeUrl(currentServer?.url) || '';

        return url ? { baseUrl: url, token } : null;
    }, [baseUrl, currentServer?.url, token]);

    useEffect(() => {
        if (!feedTarget) {
            return;
        }
        let cancelled = false;

        fetchMixFeeds(feedTarget)
            .then((res) => {
                if (!cancelled) {
                    setFeeds(res.feeds);
                }
            })
            .catch(() => {});

        return () => {
            cancelled = true;
        };
    }, [feedTarget]);

    const addFeed = () => {
        const url = feedDraft.url.trim();

        if (!feedTarget || !url) {
            return;
        }
        void updateMixFeeds(feedTarget, { add: { label: feedDraft.label.trim(), url } })
            .then((res) => {
                if (res.feeds) {
                    setFeeds(res.feeds);
                }
                setFeedDraft({ label: '', url: '' });
            })
            .catch(() => {});
    };

    const removeFeed = (id: string) => {
        if (!feedTarget) {
            return;
        }
        void updateMixFeeds(feedTarget, { remove: id })
            .then((res) => res.feeds && setFeeds(res.feeds))
            .catch(() => {});
    };

    const setBagValue = (next: MixedBag) => {
        setBag(next);
        writeMixedBag(next);
    };

    const writeTags = (next: TagLists) => {
        setTags(next);

        try {
            const raw =
                JSON.parse(window.localStorage.getItem('ndlb:discover-tags') || 'null') || {};
            window.localStorage.setItem(
                'ndlb:discover-tags',
                JSON.stringify({
                    ...raw,
                    artists: next.artists,
                    festivals: next.festivals,
                    shows: next.shows,
                }),
            );
            window.localStorage.setItem('ndlb:collections', JSON.stringify(next.collections));
        } catch {
            /* localStorage unavailable: keep the in-memory list only */
        }
    };

    const tagAdd = (kind: TagKind, label: string) => {
        if (kind === 'collections') {
            writeTags({ ...tags, collections: [...tags.collections, { label, query: label }] });
            return;
        }
        if (!tags[kind].includes(label)) {
            writeTags({ ...tags, [kind]: [...tags[kind], label] });
        }
    };

    const tagRemove = (kind: TagKind, label: string) => {
        if (kind === 'collections') {
            writeTags({
                ...tags,
                collections: tags.collections.filter((c) => c.label !== label),
            });
            return;
        }
        writeTags({ ...tags, [kind]: tags[kind].filter((x) => x !== label) });
    };

    const options: SettingOption[] = [
        {
            control: (
                <Switch
                    checked={enabled}
                    disabled={!loaded}
                    onChange={(event) => {
                        setEnabled(event.currentTarget.checked);
                        setDirty(true);
                    }}
                />
            ),
            description:
                'When off, the ndlb pages (Discover, Top Lists, DJ Sets) never call the bridge and say "No bridge configured"; the client behaves like stock Feishin. Gigs & Festivals is separate: it only needs its own API base below.',
            title: 'Enable the ndlb layer',
        },
        {
            control: (
                <TextInput
                    disabled={!loaded}
                    onChange={(event) => {
                        setBaseUrl(event.currentTarget.value);
                        setDirty(true);
                    }}
                    placeholder={
                        derivedHint
                            ? `${derivedHint} (derived from server)`
                            : 'http://your-bridge:8687'
                    }
                    value={baseUrl}
                    width={360}
                />
            ),
            description:
                'Base URL of the ndlb bridge. Leave empty to derive the bridge on the music server host, port 8687.',
            title: 'Bridge URL',
        },
        {
            control: (
                <TextInput
                    autoComplete="off"
                    disabled={!loaded}
                    onChange={(event) => {
                        setToken(event.currentTarget.value);
                        setDirty(true);
                    }}
                    placeholder="the BRIDGE_TOKEN value"
                    type="password"
                    value={token}
                    width={360}
                />
            ),
            description:
                'Sent as the X-NDLB-Token header on every request and fetch. Needed to request albums, artists or tracks.',
            title: 'Bridge token',
        },
        {
            control: (
                <TextInput
                    disabled={!loaded}
                    onChange={(event) => {
                        setGigsApiBase(event.currentTarget.value);
                        setDirty(true);
                    }}
                    placeholder="http://your-gigs:8692"
                    value={gigsApiBase}
                    width={360}
                />
            ),
            description:
                'Optional. Base URL of the ndlb gigs service (its own port — the bridge has no /gigs route). Leave it empty and the Gigs & Festivals page says no gigs service is configured.',
            title: 'Gigs API base',
        },
        {
            control: (
                <Stack gap="xs">
                    <Group gap="xs">
                        {MIX_ENGINES.map((e) => (
                            <Checkbox
                                checked={bag.engines.includes(e.id)}
                                key={e.id}
                                label={e.label}
                                onChange={(ev) => {
                                    const on = ev.currentTarget.checked;

                                    setBagValue({
                                        ...bag,
                                        engines: on
                                            ? [...bag.engines, e.id]
                                            : bag.engines.filter((x) => x !== e.id),
                                    });
                                }}
                            />
                        ))}
                    </Group>
                    <Group gap="xs">
                        <span>Top per engine</span>
                        <Select
                            data={['2', '4', '6', '8'].map((v) => ({ label: v, value: v }))}
                            onChange={(value) =>
                                value && setBagValue({ ...bag, perSource: Number(value) })
                            }
                            size="xs"
                            value={String(bag.perSource)}
                            width={80}
                        />
                    </Group>
                </Stack>
            ),
            description:
                'Engines the "Mixed bag" mix source asks; the bridge fuses their top N by reciprocal rank fusion.',
            title: 'Mixed bag engines',
        },
        {
            control: (
                <Select
                    data={[
                        { label: 'List', value: 'list' },
                        { label: 'Calendar', value: 'cal' },
                    ]}
                    onChange={(value) => {
                        const next: GigsView = value === 'cal' ? 'cal' : 'list';

                        setGigsView(next);
                        writeGigsView(next);
                    }}
                    size="xs"
                    value={gigsView}
                    width={120}
                />
            ),
            description:
                'What the Gigs & Festivals page opens in. The View dropdown on the page updates this too.',
            title: 'Gigs & Festivals view',
        },
        {
            control: (
                <Switch
                    checked={autoFetch}
                    onChange={(ev) => {
                        const on = ev.currentTarget.checked;

                        setAutoFetch(on);
                        writeAutoFetch(on);
                    }}
                />
            ),
            description:
                'When a followed weekly show reports a new episode, hand it to the bridge mix download once.',
            title: 'Auto-fetch followed shows',
        },
        {
            control: (
                <Stack gap="xs">
                    <Group gap="xs">
                        <TextInput
                            onChange={(e) =>
                                setFeedDraft((d) => ({ ...d, label: e.currentTarget.value }))
                            }
                            placeholder="Label (optional)"
                            size="xs"
                            value={feedDraft.label}
                            width={150}
                        />
                        <TextInput
                            onChange={(e) =>
                                setFeedDraft((d) => ({ ...d, url: e.currentTarget.value }))
                            }
                            placeholder="https://feed.example/rss.xml"
                            size="xs"
                            value={feedDraft.url}
                            width={320}
                        />
                        <Button
                            disabled={!feedDraft.url.trim()}
                            onClick={addFeed}
                            size="xs"
                            variant="subtle"
                        >
                            +
                        </Button>
                    </Group>
                    <Group gap="xs">
                        {feeds.map((f) => (
                            <span key={f.id}>
                                <Badge variant="default">{f.label}</Badge>
                                {f.default ? null : (
                                    <Button
                                        onClick={() => removeFeed(f.id)}
                                        size="xs"
                                        variant="subtle"
                                    >
                                        ×
                                    </Button>
                                )}
                            </span>
                        ))}
                    </Group>
                </Stack>
            ),
            description:
                'Podcast-style RSS feeds the Podcast RSS source reads (audio enclosures required). The built-in RA Podcast feed is always there.',
            title: 'Mix feeds (RSS)',
        },
        {
            control: <TagListsEditor lists={tags} onAdd={tagAdd} onRemove={tagRemove} />,
            description:
                'Your own Discover tags and collections, the same lists the DJ Sets page uses.',
            title: 'Discover tags',
        },
        {
            control: (
                <Button
                    onClick={() => {
                        const removed = clearLocalMarkers();
                        // the react-query copies (landing, top songs, artist, remixes) go too, or a
                        // cleared library would still paint from memory until the next TTL
                        void queryClient.invalidateQueries({ queryKey: ['ndlb'] });
                        toast.success({
                            message:
                                removed > 0
                                    ? `Cleared ${removed} local marker${removed === 1 ? '' : 's'}`
                                    : 'No local markers stored',
                        });
                    }}
                    size="compact-sm"
                    variant="subtle"
                >
                    Clear local markers
                </Button>
            ),
            description:
                'Drops what this client remembers about your library: fetched-song ids, cached missing-album lists and the Discover landing snapshot. Your bridge settings, tags and view preferences stay. Use it when the library changed behind the app.',
            title: 'Clear local markers',
        },
    ];

    return (
        <SettingsSection
            extra={
                <Stack gap="xs">
                    <Group gap="xs">
                        <Button
                            disabled={!loaded || !dirty}
                            onClick={handleSave}
                            size="compact-sm"
                            variant="filled"
                        >
                            Save
                        </Button>
                        <Button
                            disabled={!loaded || testing}
                            loading={testing}
                            onClick={handleTest}
                            size="compact-sm"
                            variant="subtle"
                        >
                            Test connection
                        </Button>
                    </Group>
                    {status && (
                        <Text isMuted size="sm">
                            {status}
                        </Text>
                    )}
                </Stack>
            }
            options={options}
            title="ndlb"
        />
    );
});
