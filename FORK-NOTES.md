# FORK-NOTES — feishin-ndlb

## Identity

| | |
|---|---|
| upstream | jeffvli/feishin, tag `v1.17.0` |
| branch | `ndlb` |
| delta | 58 files, +16,778 / -96 for the source change (`ndlb-feishin.patch`, 17811 lines, 58 file headers; this README, FORK-NOTES, `docs/demo/` and the patch itself are not in the patch) |
| licence | GPL-3.0, upstream's, unchanged |
| upstream tree | `src/renderer/features/ndlb/` is the whole new layer (38 files) plus the settings screen (`features/settings/components/ndlb/ndlb-settings.tsx`); 19 upstream files are edited (list below) |

## What the diff touches

New, in `src/renderer/features/ndlb/` (38 files): `bridge.ts` (the API client),
`discover-page.tsx`, `discover-artist-page.tsx`, `discover-album-page.tsx`, `charts-page.tsx`,
`dj-sets-page.tsx`, `dj-sets-section.tsx`, `gigs-page.tsx`, `missing-albums-section.tsx`,
`mixes-section.tsx`, `remix-window.tsx`, `track-request-form.tsx`, `tracklist-panel.tsx`,
`preview-button.tsx`, `fetch-registry.ts` (one in-flight fetch per track for the whole renderer:
one POST, one poll loop, one status word on every page), `landing-cache.ts` (the 5-minute Discover
landing snapshot hydrated into React Query), `prefetch.ts` (the +5 s track-settled warm-up),
`credit.ts` (first-credit rule for search queries), `local-markers.ts` (the Clear-local-markers
keys), `owned-cache.ts` (a just-fetched song stays golden after a page change), `discover-tabs.tsx`,
`discover-search-section.tsx`, `discover-tag-page.tsx`, `artist-catalogue.tsx`,
`artist-catalogue-view.tsx`, `discover-artist-resolver.tsx`, `library-play-button.tsx`,
`library-album-play-button.tsx`, `mix-utils.ts`, `use-debounced.ts`, `discover.module.css`,
`ndlb.module.css`, `track-row.tsx`, `tag-manager.tsx` (the `+` tag overlay + settings editor),
`mixed-bag.ts` (mixed-bag engines and mix-source storage), `autofetch.ts` (auto-fetch switch and
episode-id memory), `fetch-button.tsx` (the download-icon fetch button used by every song and mix
row), `gigs-view.ts` (saved Gigs & Festivals view, List or Calendar).

Also new, outside that folder: `src/renderer/features/settings/components/ndlb/ndlb-settings.tsx`
(the ndlb tab in Settings: enable switch, bridge URL, token, gigs API base, Test connection,
Mixed bag engines, Mix feeds (RSS), Auto-fetch followed shows, Discover tags, Clear local markers).

Edited upstream files (19): `.gitattributes`, `src/i18n/locales/en.json`,
`src/main/features/core/player/index.ts` (mpv wedge recovery),
`src/main/features/core/settings/index.ts`,
`src/renderer/features/albums/routes/album-list-route.tsx`,
`src/renderer/features/artists/components/album-artist-detail-content.tsx`,
`src/renderer/features/player/audio-player/engine/mpv-player-engine.tsx`,
`src/renderer/features/player/components/playerbar.tsx` (starts the warm-up watcher once),
`src/renderer/features/search/components/search-album-artists-section.tsx`,
`src/renderer/features/search/components/search-content.tsx`,
`src/renderer/features/settings/components/general/sidebar-reorder.tsx`,
`src/renderer/features/settings/components/settings-content.tsx` (the ndlb tab),
`src/renderer/lib/react-query.ts`, `src/renderer/router/app-router.tsx`,
`src/renderer/router/routes.ts`, `src/renderer/store/settings.store.ts` (tab order + Top Lists
label), `src/shared/api/navidrome/navidrome-normalize.ts`,
`src/shared/api/navidrome/navidrome-types.ts`,
`src/shared/components/image/use-native-image.ts`.

## Upstream delta (measured 2026-12-22)

Upstream's default branch is `development` (there is no `main`); `v1.17.0` is still its newest tag.
`development` is 74 commits ahead of the tag at `e9e4b742`: 5 features, the rest fixes, translation
updates and dependency bumps.

- Features the fork does NOT carry yet: playlist refresh button in the sidebar (#2683), the Up
  Next queue for Play next (#2505), fallback dates in Navidrome normalization (#2509), playlist
  icons in the collapsed sidebar (#2512), playing a playlist from the table view (#2482).
- Fixes that matter to a Navidrome user: global search with selected Navidrome folders (#2681),
  multiple Subsonic musicFolderIds on getRandomSongList (#2609), lyric lookup with missing artist
  metadata (#2705), MPRIS track-id sanitising (#2737) and DesktopEntry for the KDE taskbar (#2634),
  system font access (#2631), local-network permission for LAN servers (#2593), codec vs container
  in the codec column (#2592), skip-forward cap (#2659).
- Files the fork edits that upstream also moved since the tag: `album-artist-detail-content.tsx`
  (4 commits), `en.json` (2, translations), `navidrome-normalize.ts`, `settings.store.ts`,
  `playerbar.tsx`, `src/main/features/core/settings/index.ts` (1 each).
- A throwaway rebase of `ndlb` onto `origin/development` (2026-12-22) replays 39 commits clean and
  stops at #40 (discover v13) on ONE file, `playerbar.tsx`. So catching up is a small manual job,
  not done yet.

## Rebase recipe

```bash
git fetch origin development --tags
git rebase origin/development      # branch ndlb; expect a playerbar.tsx conflict first
pnpm run build && pnpm exec tsc --noEmit
```

Rebase against `development`, never assume the tag stays HEAD: the upstream settings store and
routes move between releases and the tab-order edits are the first conflict.

## Player wedge recovery (not offered upstream)

`src/main/features/core/player/index.ts` self-healing is independent of the bridge: mpv alive, IPC
dead, every later command queued forever. The file alone carries it (with the recovery constants
`MPV_RECOVERY_COOLDOWN_MS`, the circuit breaker and the SIGKILL, because a wedged mpv does not
process SIGTERM). It has not been offered upstream: upstream went a different way (a manual mpv
reload button), and several mpv PRs sit unreviewed there.

This repo is a standalone repo, not a GitHub fork: GitHub hides forks from repository search unless
`fork:true` is queried. The GPL-3.0 LICENSE and the upstream credit line in the README stand in
for the fork banner, and the base is the upstream tag named above.
