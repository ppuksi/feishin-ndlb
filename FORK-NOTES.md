# FORK-NOTES — feishin-ndlb

## Identity

| | |
|---|---|
| upstream | jeffvli/feishin, tag `v1.17.0` |
| branch | `ndlb` |
| delta | 48 files, +16,282 / -82 for the source change (`ndlb-feishin.patch`, 17136 lines,
48 file headers, `git diff v1.17.0..6bb69a7`; the docs commit is on top and not in the
patch) |
| licence | GPL-3.0, upstream's, unchanged |
| upstream tree | `src/renderer/features/ndlb/` is the whole new layer plus the settings screen (`features/settings/components/ndlb/ndlb-settings.tsx`); eight upstream files are edited (routes, settings tab list, settings store tab order, locales, player) |

## What the diff touches

New, in `src/renderer/features/ndlb/` (33 files): `bridge.ts` (the API client),
`discover-page.tsx`, `discover-artist-page.tsx`, `discover-album-page.tsx`, `charts-page.tsx`,
`dj-sets-page.tsx`, `dj-sets-section.tsx`, `gigs-page.tsx`, `missing-albums-section.tsx`,
`mixes-section.tsx`, `remix-window.tsx`, `track-request-form.tsx`, `tracklist-panel.tsx`,
`preview-button.tsx`, `song-fetch.ts`, `discover-tabs.tsx`, `discover-search-section.tsx`,
`discover-tag-page.tsx`, `artist-catalogue.tsx`, `artist-catalogue-view.tsx`,
`discover-artist-resolver.tsx`, `library-play-button.tsx`, `library-album-play-button.tsx`,
`mix-utils.ts`, `use-debounced.ts`, `discover.module.css`, `ndlb.module.css`, `track-row.tsx`,
`tag-manager.tsx` (the `+` tag overlay + settings editor), `mixed-bag.ts` (mixed-bag engines and
mix-source storage), `autofetch.ts` (auto-fetch switch and episode-id memory), `fetch-button.tsx` (the download-icon
fetch button used by every song and mix row), `gigs-view.ts` (saved Gigs & Festivals view, List or Calendar).

Also new, outside that folder: `src/renderer/features/settings/components/ndlb/ndlb-settings.tsx`
(the ndlb tab in Settings: enable switch, bridge URL, token, gigs API base, Test connection,
Mixed bag engines, Mix feeds (RSS), Auto-fetch followed shows, Discover tags).

Edited upstream files: `src/main/features/core/player/index.ts` (mpv wedge recovery),
`src/main/features/core/settings/index.ts`, `src/renderer/features/albums/routes/album-list-route.tsx`,
`src/renderer/features/artists/components/album-artist-detail-content.tsx`,
`src/renderer/features/settings/components/settings-content.tsx` (the ndlb tab),
`src/renderer/router/routes.ts`, `src/renderer/store/settings.store.ts` (tab order + Top Lists
label), `src/i18n/locales/en.json`.

## Rebase recipe

```bash
git fetch upstream --tags
git rebase upstream/v1.17.0     # branch ndlb
# the ndlb layer is additive; the eight upstream edits are small hunks
pnpm run build && pnpm exec tsc --noEmit
```

Rebase against the tag, never against `main`, and re-run the app before pushing: the upstream
settings store and routes move between releases and the tab-order edits are the first conflict.

## Upstreamable piece (do this first)

`src/main/features/core/player/index.ts` self-healing is independent of the bridge and fixes a
real wedge class (mpv alive, IPC dead, every later command queued forever). A single PR with that
file alone, a description of the failure mode and the recovery constants
(`MPV_RECOVERY_COOLDOWN_MS`, circuit breaker, SIGKILL because a wedged mpv does not process
SIGTERM) is the best goodwill move available. Check upstream's open issues for the same symptom
first.

This repo is published standalone, not as a GitHub fork: GitHub hides forks from repository search by
default (`fork:true` required). Push the branch as a normal repo, keep the GPL-3.0 LICENSE, credit
upstream in the first README line, and link the upstream tag.
