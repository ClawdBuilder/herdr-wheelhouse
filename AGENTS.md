# Wheelhouse

Wheelhouse is a layout for the Herdr desktop app: `layouts/wheelhouse.json`, the owner's own mods
`mods/keep-awake-button/`, `mods/wheelhouse-git/` and `mods/wheelhouse-prs/`, and `patches/` for
the third-party mods it uses. It is not listed in the Herdr gallery yet.
Read Herdr's guide to layouts, mods and commands in `~/.config/herdr-app/AGENTS.md` before
writing layout or mod code.

## The installed copy

Herdr runs what is in `~/.config/herdr-app`, never this folder. There the layout is
`layouts/jig-helm.json` (the project's first name; it differs from `layouts/wheelhouse.json` only
in `preview`). Make a change in the installed copy, watch it live, then bring it here:

- `herdr-app check <mod folder>` after editing a mod; Herdr reloads the mod at once.
- `herdr-app status` shows the layout on screen and its errors; `herdr-app shot <file.png>` saves
  what the window shows.

A change is finished when:

- `npm run check` passes: layout and mod files, patches against their pinned upstream, the private
  word and secret scan, and commit emails (the same checks CI runs as `ci-ok`);
- `herdr-app check` passes for every mod you touched, and `herdr-app status` shows `"errors": []`;
- this folder matches the installed copy: the layout compared as JSON apart from `preview`, each
  own mod by `diff -r`;
- each third-party mod you touched has its diff in `patches/` regenerated and verified
  ([docs/patches.md](docs/patches.md));
- a change a person would notice has a line under `[Unreleased]` in `CHANGELOG.md`.

## Rules

- The repo is public: ClawdBuilder/herdr-wheelhouse. Every change reaches `main` through a pull
  request that passes `ci-ok`; pushes to `main` are blocked. Before a push, release or public post,
  get the owner's yes and check `gh auth status`: more than one GitHub account is logged in.
- What goes public is checked for the owner's private words (`npm run scan`, list in
  `~/.config/jig/scan-words.txt`, shared with jig-herdr). Pictures escape that scan: before adding a
  screenshot, look at it for space names, terminal text and usage figures.
- jig-herdr is no longer maintained: a Herdr mod the owner keeps lives here, and a fix to one of
  jig-herdr's mods is made in a copy here.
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
