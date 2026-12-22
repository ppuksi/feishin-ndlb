# feishin-ndlb

Fork of [jeffvli/feishin](https://github.com/jeffvli/feishin) (Electron desktop player for
Navidrome) with the ndlb pages added: Discover, Top Lists, DJ Sets, Gigs & Festivals, missing
albums and track requests. Talks to the ndlb bridge.

- Upstream base: `v1.17.0` (the upstream tag, unmodified underneath)
- Branch: `ndlb`
- Diff: 58 files, +17,374 / -96 against the upstream tag for the source change
  (`ndlb-feishin.patch`, i.e. `git diff v1.17.0..HEAD` minus this README, FORK-NOTES, the patch
  itself and `docs/demo/`; the docs live in one commit on the branch)
- Licence: GPL-3.0 (upstream's licence, kept)

## What this fork adds

![Artist page: request a missing album, 30s preview, remixes](docs/demo/artist.gif)

| page | what it does |
|---|---|
| **Discover** | similar artists, a genre hub, an artist catalogue view, search inside the catalogue, New & Fresh and Latest tabs; the bottom of the landing is a two-column block (Similar songs on the left, Top songs on the right). The landing paints from a 5-minute local snapshot, and the playing track warms its Similar songs rail, its remixes and its artist page in the background |
| **Top Lists** (upstream id `Charts`) | monthly charts built against what you own and what you do not |
| **DJ Sets** | DJ-set search and fetch for artists in your library, with in-library detection; Discover tag manager (Artists / Weekly shows / Festivals / Collections) with a `+` overlay; Collections year dropdown (green library / red search); mixed-bag source with per-engine status strip; follow weekly shows (writes the bridge follow list) with auto-fetch of the latest episode |
| **Gigs & Festivals** | gig and festival listings (via the `gigs` service, optional); distance origin is a dropdown of saved locations with a `+` dialog (add / remove) |
| **artist page** | a *Missing albums* section (in a column that lines up with *Top songs* beside it) plus request album / request discography / request artist; an *All gigs* link that opens the Gigs page filtered to that artist; the album details of the discography are warmed in the background as the page lands, so opening one is instant; every *Singles & EPs* row has a preview button and a remixes button |
| **album page** | the tracklist rows carry preview, remixes and fetch (or the golden play); the album's genre tags open the genre dive; `‹ Prev` / `Next ›` (or the ← / → keys) walk the artist's releases in chronological order |
| **genre dive** (`/discover/tag`) | from a genre tag on an artist or album page: top tracks from the resolved chart lane (exact alias → whole-word rule → one hop through similar genres), the artists tagged with the genre (hub list, MusicBrainz probe fallback), similar genres, new releases, and chart movers when there are any — never a placeholder box with internal notes |
| **track request** | "request a song" form on the artist page |
| **remix window** | remixes of a track, merged from the catalogue sources; a `↻` reload re-runs the bridge fan-out (`refresh=1`) |
| **fetching a track** | one fetch per track for the whole app: every row for that track shows the same live state on every page, the lane's own status word sits in the row's meta line ("Queued…", "Searching…", "Downloading…", "Added, waiting for the library…"), a failed job says why ("No results, try again" with the lane's error as tooltip), and a landed track turns into the golden play button everywhere |
| **previews** | short preview clips for rows you do not own |

![Discover page: similar artists, artist cards, top songs, similar songs](docs/demo/discover.gif)

![Top Lists: four charts, download, preview, remixes](docs/demo/charts.gif)

![DJ Sets: tracklist, mixed-bag search](docs/demo/djsets.gif)

![Gigs & Festivals: filters, list, calendar](docs/demo/gigs.gif)

![Settings: the ndlb pane](docs/demo/settings.gif)

One change outside the ndlb layer: when mpv is alive but its IPC socket stops answering, the fork
restarts it (single-flight, circuit breaker, startup health probe). It is independent of the bridge
and has not been offered upstream, where the same problem went a different way (a manual mpv reload
button).

## Upstream

The fork sits on the `v1.17.0` tag. Upstream's `development` branch is ahead of that tag (see
`FORK-NOTES.md` for the current delta and what a rebase runs into); the fork works on the tag and
does not carry those later commits yet.

## It needs the bridge

Every row on these pages comes from the **ndlb bridge**
(https://github.com/ppuksi/ndlb). Without it the client behaves exactly like upstream
Feishin. Start the bridge first (its README has the install: clone, fill in `.env`,
`docker compose up -d --build`), then set the Bridge URL and token below. The full
field-level contract is [`docs/DISCOVER-CONTRACT.md`](https://github.com/ppuksi/ndlb/blob/main/docs/DISCOVER-CONTRACT.md) in the bridge repo.

## Configuration

Open **Settings -> ndlb** (the tab right after *Advanced*):

| field | what |
|---|---|
| Enable the ndlb layer | switch; off hides the Discover, Top Lists, DJ Sets and Gigs pages and the client behaves like stock Feishin |
| Bridge URL | base URL of the ndlb bridge; leave empty to derive `http://<music-server-host>:8687` |
| Bridge token | the `BRIDGE_TOKEN` value, sent as `X-NDLB-Token` on every request and fetch |
| Gigs API base | optional, only needed if you run the `gigs` service |
| Gigs & Festivals view | List or Calendar; what the Gigs page opens in (its View dropdown updates the same setting) |
| Mixed bag engines | checkbox per engine the Mixed bag mix source may ask, plus top-N per engine (2/4/6/8) |
| Mix feeds (RSS) | the podcast feeds the Podcast RSS source reads; add / remove here (POST /mix-feeds) |
| Auto-fetch followed shows | a followed weekly show's new episode is handed to the bridge once |
| Discover tags | the same Artists / Weekly shows / Festivals / Collections lists the DJ Sets page uses (add / remove) |
| Clear local markers | drops the client-side library hints (remembered fetched-song ids, cached missing-album lists, the Discover landing snapshot) and invalidates the cached ndlb answers; the bridge settings, tags and view preferences stay |

There is a **Test connection** button (`GET {bridge}/status`) and the values are saved to the
Electron store under the key `ndlb` (`{ baseUrl, token, gigsApiBase, enabled }`) with a
localStorage mirror for the browser build. Saving takes effect on the next request; no restart
needed. You can still edit the store file by hand — the settings tab reads the same key.

## Build and install

```bash
pnpm install
pnpm run build        # electron-vite build (main + remote renderer)
pnpm run package:dev  # or your packaging of choice
```

Flatpak users: the built `out/` directory can be dropped into an existing `org.jeffvli.feishin`
flatpak install's `app.asar` (replace `out/` inside the archive, keep the flatpak's own
`node_modules`). Back up the original `app.asar` first, and write the new file next to it, then
move it into place: the flatpak's `app.asar` is hardlinked to the ostree repository, so an
in-place edit corrupts the repo object too.

Patch route (cleanest if you are tracking upstream yourself):

```bash
git clone https://github.com/jeffvli/feishin && cd feishin
git checkout v1.17.0
git apply /path/to/ndlb-feishin.patch
```

## Reporting

Issues and patches for the ndlb layer go here. Bugs in the player itself belong upstream unless
this fork's diff touches them. See `FORK-NOTES.md` for the diff map and the rebase recipe.
