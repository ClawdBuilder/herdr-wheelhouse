# Publishing on herdr.dev

Wheelhouse is not ready to publish: the right panel is still open ([decisions.md](decisions.md)).
Herdr's rules for sharing a layout are in `~/.config/herdr-app/AGENTS.md`, under "Layouts and mods
other people made": a public GitHub repo with `layouts/<name>.json`, every `mods/<name>/` the layout
needs, a `RECIPE.md` written in Herdr's order, a `preview.png`, and the topic `herdr-layout`.

Publishing is done when every item below holds and the owner has said yes to making the repo public:

- [ ] The right panel is decided.
- [ ] The owner has chosen the home: a repo of its own or inside jig-herdr, and which GitHub account
      or organisation owns it.
- [ ] The third-party mods are settled. Herdr's format ships the mods a layout needs, while the plan
      so far was to point at them: either the patches are upstream and unchanged copies ship, or
      patched copies ship as forks. Either way, keep their licenses and notices (munza/herdr-mods is
      Apache-2.0, Sandglass is MIT).
- [ ] `jig-lime` and `jig-keep-awake` ship with Wheelhouse, or jig-herdr is a stated requirement.
- [ ] Wheelhouse has a license of its own (`LICENSE`).
- [ ] `RECIPE.md` is written from the real files, in Herdr's order, and a fresh build from it passes
      its own "Done when" checks.
- [ ] `preview.png` is a fresh `herdr-app shot` at the repo root, showing no private space names,
      terminal contents or usage figures.
- [ ] The Sandglass patch is safe on machines without Hermes, dsh or WSL: no keys there, no card,
      no error.
