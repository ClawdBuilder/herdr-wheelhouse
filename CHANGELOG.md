# Changelog

## [Unreleased]

### Added

- The Wheelhouse layout: Better Sidebar on the left, wrapping tabs, a keep-awake sun beside the right-panel toggle and
  the window controls last, and Files, Changes and Usage (Sandglass) on the right, in the `jig-lime` theme.
- A + and × on each space in the sidebar: a new terminal or agent in that space, and close the space.
- One OpenCode Go usage card per account, including keys kept by Hermes and dsh.
- Beneath each agent and terminal in the sidebar, its own branch and pull request, with its checks,
  review or merge state; a click opens the pull request or the new PRs panel.
- A PRs panel, `wheelhouse-prs` (started from jig-herdr's jig-prs), that also works in Windows spaces
  and labels its tabs Repo and Mine inside one repository. It reads GitHub in batches (several
  branches or pull requests per request, side by side), shows the checks of every one of your PRs,
  and finds repositories on Windows in a fraction of a second.
- Documentation for the owner and for coding agents, and checks for the layout, mods and patches.
