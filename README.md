# Wheelhouse

A layout for the [Herdr](https://herdr.dev) desktop app that shows which agent is doing what, and how
much of each plan is left. Like a ship's wheelhouse, it is the room you steer from, with everything in
sight.

**Work in progress.** The right panel is still being chosen, and it is not listed on herdr.dev yet.

## What it puts on screen

- **Left:** spaces, with each space's tabs and agents beneath it ([Better Sidebar]), and beneath
  each agent its own branch and pull request. Each space has its own + (a new terminal or agent in
  that space) and × (close the space) on hover.
- **Top:** tabs that wrap so all of them stay visible ([Better Tabs]), then a keep-awake sun, the
  right-panel toggle, and the window controls last.
- **Right:** Files, Changes ([Better Files], [Better Changes]), PRs (this repo's `wheelhouse-prs`:
  pull requests and their checks) and Usage ([Sandglass]): what is left on Claude, Antigravity,
  OpenCode Go (one card per account) and Codex.
- **Theme:** `jig-lime`, black and lime, from [jig-herdr].

## Documentation

- [Install](docs/install.md): put it into Herdr, and what each mod reaches (files, network, programs).
- [Decisions](docs/decisions.md): why each piece was chosen, and what is still open.
- [Patches](docs/patches.md): the changes made to third-party mods, and how to keep them after an update.
- [Publishing](docs/publishing.md): what is left before it goes on herdr.dev.
- [AGENTS.md](AGENTS.md): how a coding agent works on this repo.
- [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Notices](NOTICE)

## License

MIT, see [LICENSE](LICENSE). The diffs in `patches/` change third-party code under its own license; see [NOTICE](NOTICE).

[Better Sidebar]: https://github.com/munza/herdr-mods
[Better Tabs]: https://github.com/munza/herdr-mods
[Better Files]: https://github.com/munza/herdr-mods
[Better Changes]: https://github.com/munza/herdr-mods
[Sandglass]: https://github.com/Delemangi/sandglass
[jig-herdr]: https://github.com/ClawdBuilder/jig-herdr
