# Wheelhouse

Wheelhouse is a layout for the Herdr desktop app: `layouts/wheelhouse.json`, the owner's own mod
`mods/keep-awake-button/`, and `patches/` for the third-party mods it uses. It is not published
yet. Herdr's guide to layouts, mods and commands is `~/.config/herdr-app/AGENTS.md`: read it before
writing layout or mod code.

## The installed copy

Herdr runs what is in `~/.config/herdr-app`, never this folder. There the layout is
`layouts/jig-helm.json` (the project's first name; it differs from `layouts/wheelhouse.json` only
in `preview`). Make a change in the installed copy, watch it live, then bring it here:

- `herdr-app check <mod folder>` after editing a mod; Herdr reloads the mod at once.
- `herdr-app status` shows the layout on screen and its errors; `herdr-app shot <file.png>` saves
  what the window shows.

A change is finished when:

- `herdr-app check` passes for every mod you touched, and `herdr-app status` shows `"errors": []`;
- this folder matches the installed copy: the layout compared as JSON apart from `preview`, each
  own mod by `diff -r`;
- each third-party mod you touched has its diff in `patches/` regenerated and verified
  ([docs/patches.md](docs/patches.md)).

## Rules

- Before any push, release or public post, get the owner's yes and check `gh auth status`: more
  than one GitHub account is logged in.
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
