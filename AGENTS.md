# Wheelhouse

Wheelhouse is a layout for the Herdr desktop app. It includes `layouts/wheelhouse.json`,
`themes/wheelhouse.json`, `mods/wheelhouse-controls/`, `mods/wheelhouse-git/`,
`mods/wheelhouse-prs/` and `patches/` for
the third-party mods it uses. It is not listed in the Herdr gallery yet.
Read Herdr's guide to layouts, mods and commands in `~/.config/herdr-app/AGENTS.md` before
writing layout or mod code.

## The installed copy

Herdr runs the copy in `~/.config/herdr-app`. The layout and theme both use the name
`wheelhouse`. Make a change in the installed copy, watch it live, then bring it here.

- `herdr-app check <mod folder>` after editing a mod; Herdr reloads the mod at once.
- `herdr-app status` shows the layout on screen and its errors; `herdr-app shot <file.png>` saves
  what the window shows.

A change is finished when:

- `npm run check` passes: layout and mod files, patches against their pinned upstream, the private
  word and secret scan, and commit emails (the same checks CI runs as `ci-ok`);
- `herdr-app check` passes for every mod you touched, and `herdr-app status` shows `"errors": []`;
- the installed layout and theme match this folder as JSON and each owned mod matches by `diff -r`;
- each third-party mod you touched has its diff in `patches/` regenerated and verified
  ([docs/patches.md](docs/patches.md));
- a change a person would notice has a line under `[Unreleased]` in `CHANGELOG.md`.

## Rules

- The repo is public: ClawdBuilder/herdr-wheelhouse. Every change reaches `main` through a pull
  request that passes `ci-ok`; pushes to `main` are blocked. Before a push, release or public post,
  get the owner's yes and check `gh auth status`: more than one GitHub account is logged in.
- Run `npm run scan` with the private list at `~/.config/wheelhouse/scan-words.txt` or point
  `WHEELHOUSE_SCAN_WORDS` at a private file. CI passes the `SCAN_WORDS` secret through
  `WHEELHOUSE_SCAN_WORDS_TEXT`. Inspect screenshots for space names, terminal text and usage figures.
- Keep Wheelhouse self-contained. Its theme and Windows controls ship in this repository.
- Change Herdr's shipped layouts and mods through clones (`layout.clone`, `mod.clone`); Herdr
  replaces its own files on every start.
- Install a mod whose `mod.json` sets `place` to anything but `none` while the shipped `main`
  layout is on screen: Herdr docks such a mod into whichever layout is shown.
- Sandglass's helper reads API keys. Its output carries usage numbers only; keys stay out of output,
  logs and commits.

## Reference

- Setting Wheelhouse up on a machine: [docs/install.md](docs/install.md)
- Changing a third-party mod, or re-applying a patch after an update: [docs/patches.md](docs/patches.md)
- Changing what the layout shows or which mods it uses: [docs/decisions.md](docs/decisions.md)
- Preparing to publish on herdr.dev: [docs/publishing.md](docs/publishing.md)
- Timing the Changes and PR & CI panels, before and after a change: `npm run bench:changes` and
  `npm run bench:prs -- --before HEAD`; each script's header lists its options (WSL folders, runs, JSON out).
