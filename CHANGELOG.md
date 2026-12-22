# Changelog

## [Unreleased]

### Added

- In Files on Windows, Ctrl+click a local file to open it in its default app, or choose
  **Open in → Default app** from the preview. Common scripts and programs show a menu first.
- The Wheelhouse layout: Better Sidebar on the left, wrapping tabs, a keep-awake sun beside the right-panel toggle and
  the window controls last, and Files, Changes, PRs and Usage (Sandglass) on the right.
- Wheelhouse now ships its own black-and-lime theme and Windows keep-awake controls.
  The sun in the toolbar controls sleep and the screen while agents work.
- A + and × on each space in the sidebar: a new terminal or agent in that space, and close the space.
- A chevron on each space in the sidebar that collapses its tabs and agents; it stays that way across restarts.
- One OpenCode Go usage card per account, including keys kept by Hermes and dsh.
- The sidebar lists each checkout once with its branch, pull request and checks. Click the number
  to open the pull request or the branch to open the PRs panel.
- A PRs panel, `wheelhouse-prs`, that also works in Windows spaces
  and labels its tabs Repo and Mine inside one repository. It reads GitHub in batches (several
  branches or pull requests per request, side by side), shows the checks of every one of your PRs,
  and finds repositories on Windows in a fraction of a second.
- The Changes panel, `wheelhouse-git`, shows every
  repository and worktree under the focused folder with its branch, ahead/behind and line counts, and
  per-file stage, unstage and discard, commit, fetch, pull and push. A click on a file opens its diff in
  Better Changes' diff tab. It works in Windows spaces too.
- Documentation for the owner and for coding agents, and checks for the layout, mods and patches.

### Changed

- Agents and terminals sharing one checkout now share one branch and PR line with a count.
  Separate worktrees keep their own lines, including when their branch names match.
- Hidden Changes and PR & CI panels skip automatic reads. The sidebar pauses polling while
  minimized and avoids repeated Git scans when a terminal reports an old branch.
- Mine uses one GitHub CLI call inside a single repository and keeps only in-folder PRs in its cache.
- The Files, Changes, PRs and Usage buttons in the top bar show only their icons, with their names in
  the tooltip, so the tabs have more room before they wrap.
- The Usage panel has the same rounded, bordered frame as Files, Changes and PRs.
- The PRs panel lists pull requests by repository, in the Changes panel's design: a band per repository,
  those with failing checks first and green ones folded, alphabetical within each, one line per pull
  request with its checks a click away, and repositories with no open pull request folded into one line.
- The Changes panel offers Repos | Worktrees once the folder holds a worktree: Repos lists each
  repository's worktrees inside its band, Worktrees shows each worktree on its own with the agents
  working in it.
- On a folder of many repositories, the PRs panel's Mine lists only your pull requests in that
  folder's repositories, as it does inside one repository; those elsewhere on GitHub are not shown, and
  their checks are not read, so Mine is ready sooner.

### Fixed

- Discard all respects the filter, Show all and the 200-file limit. Discarding one file also
  keeps staged edits and staged additions.
- PR & CI ignores late results from other folders, honors explicit PR bindings and checks the
  source repository before attaching a PR to a branch. Conflicts take priority over passing
  checks, and missing or incomplete results no longer show green. Windows terminal completion
  triggers a refresh even when folder paths use different slash styles.
- The Usage panel's Claude card no longer stays on "Rate limited" with no numbers. It shows the usage
  Claude Code itself received (see [Claude usage setup](docs/install.md#optional-claude-usage-setup)), and asks
  Anthropic's usage endpoint only when no session has spoken for 10 min. When the endpoint refuses,
  Sandglass waits longer each time (10, 20, then 30 min), says when it will try again, and keeps the
  last reading meanwhile.
- When Herdr can't start `gh` on a machine (installed only on a shell's PATH, such as a mise shim), the PRs
  panel says so and how to fix it, instead of gh's bare start error.
- In a small window, where the tabs wrap onto a second line, the keep-awake sun, the right-panel toggle
  and the window controls stay level with the first line instead of dropping to the middle of the bar.
- Changes and PRs always show the same folder: Terminal or Space chosen in one panel applies to the other,
  and on Windows the PRs panel's folder button shows the folder's name instead of its whole path.
