# Wheelhouse

A layout for the [Herdr](https://herdr.dev) desktop app that shows which agent is doing what, and how
much of each plan is left. Like a ship's wheelhouse, it is the room you steer from, with everything in sight.

Not published yet. Work in progress.

## What it puts on screen

- **Left:** spaces, with each space's tabs and agents beneath it ([Better Sidebar]). Every space has
  its own + (a new terminal or agent in that space) and × (close the space) on hover.
- **Top:** tabs that wrap so all of them stay visible ([Better Tabs]), then a keep-awake sun, the
  right-panel toggle, and the window controls last.
- **Right:** Files, Changes ([Better Files], [Better Changes]) and Usage ([Sandglass]): what is left
  on Claude, Antigravity, OpenCode Go (one card per account) and Codex.
- **Theme:** `jig-lime`, black and lime.

## Contents

| Path | What |
|---|---|
| `layouts/wheelhouse.json` | The layout, with its preview picture |
| `mods/keep-awake-button/` | The keep-awake sun and the window controls, for layouts not using jig-tabs |
| `patches/` | Changes to the third-party mods, as diffs against their upstream files |

[Better Sidebar]: https://github.com/munza/herdr-mods
[Better Tabs]: https://github.com/munza/herdr-mods
[Better Files]: https://github.com/munza/herdr-mods
[Better Changes]: https://github.com/munza/herdr-mods
[Sandglass]: https://github.com/Delemangi/sandglass
