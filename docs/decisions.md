# Decisions

What Wheelhouse shows, which mods show it, and why. Read before changing either; a choice here was
made by the owner, so change it only with their yes, and record the new choice and its reason here.

The owner's setup the choices fit: Windows 11, Herdr 0.1.18. Agents run on Windows (Claude Code,
Antigravity `agy`, Codex, Hermes) and in WSL (dsh, OpenCode, Pi).

## Decided

**Goal.** See which agent is doing what. Herdr's default right panel did not show it clearly.

**Left sidebar: Better Sidebar** (munza/herdr-mods, `view: lists`): spaces, each with its tabs and
agents beneath it; the footer's Mod settings opens Better Config. The owner finds it fine as it is.
Patched:

- Each space row has + (Herdr's `new-menu`: a terminal or agent in that space) and × (`space.close`,
  which asks first), shown on hover and always on the selected space. Before, all three + buttons made
  spaces, so nothing added a terminal to an existing space.
- The header + opens `new-menu` too (terminal, agents, new space, worktree), as Herdr's own + does.
- The sort button shows a fixed A-Z icon: the Manual sort's grip icon was taken for a ⋮ menu.
- Three levels: space, then each agent and terminal, then that one's own checkout on a line beneath
  it (branch · PR, and ↑↓ on the selected space). The space row no longer shows a branch or PR.
  Several agents can run in one space, each on its own branch or PR. Herdr knows which folder a PR
  belongs to, not which agent made it, so agents sharing a folder show the same line; an agent gets
  a line of its own by working in another folder or worktree. main, master and the space's own name
  are left out, as before.
- That line is drawn like a sub-agent row (the same elbow), and acts: its PR number opens the PR on
  GitHub, and the line itself goes to that agent and opens the PRs panel. Beside the number is the
  one fact that matters most (✗ failed checks, conflicts, changes asked, ● checks running, behind,
  draft, ✓ ready, ✓ approved, ✓ checks passed); its tooltip lists them all. One fact, not all, so the
  branch name keeps room in a 268px sidebar. Chosen from Branch PR's stats line; right-click actions
  and sending a failure to the agent were offered and left out for now.

**Right panel PRs: wheelhouse-prs** (PR & CI), between Changes and Usage. It follows the focused
terminal, so the sidebar's line opens it on that agent's checkout. Read-only: `gh` reads and `git`
reads. It started as jig-herdr's jig-prs; jig-herdr is no longer maintained, so Wheelhouse keeps its
own copy. Inside one repository its tabs read **Repo** (this branch's PR first, then the repo's open
PRs) and **Mine** (only yours); on a folder of many repositories, **Workspace** (each repository on a
feature branch, with its PR and checks) and **Mine** (all your open PRs on GitHub, each with its
checks).

It is built for speed, measured on 16 feature branches and 28 open PRs:

- **GitHub reads go in batches.** Each branch still gets its own lookup, but up to 8 travel in one
  `gh api graphql` request (one alias per repository and branch), and batches run side by side:
  Workspace took 2–3 s instead of 5 s. Mine searches once, then reads the checks of every PR, 7 per
  request (3 s for all 28, where jig-prs took 5.5 s for the first 15). Small batches beat one big
  request: GitHub answers a big batch of check rollups slower.
- **Mine's search starts beside the repo search**, since it does not depend on the folder.
- **On Windows it finds repositories without `sh`**: Herdr's file reads and `git` run directly, two
  `git` calls per repository. Git for Windows' `sh` took 1.4 s for one repository and 10 s for the
  home folder; this takes 0.1–0.25 s. It passes over AppData and the home folder's old junctions
  ("My Documents" and the like), which only repeated folders. Other machines (WSL) keep the `sh`
  script, which is fast there; so does a Windows folder outside the home folder, which Herdr's file
  reads cannot list.
- **`gh` runs directly** with Herdr's timeout: no shell around each read.

**Top bar**, left to right: tabs that wrap so every tab stays visible (Better Tabs), the Files,
Changes, PRs and Usage buttons, the keep-awake sun, the right-panel toggle, the window controls. The
window controls come last, close at the far right. Better Tabs draws its own controls before any
later block, so the layout turns them off (`windowButtons: false`, patched) and keep-awake-button
draws them.

**Keep-awake sun** beside the right-panel toggle: a click turns keep-awake on or off, a right-click
opens jig-keep-awake's menu. The sun only records the wish; the `jig-keep-awake` worker, a 0px block
in the sidebar, holds the request.

**Right panel:** Files (Better Files), Changes (Better Changes), PRs (wheelhouse-prs), Usage
(Sandglass), one at a time.

**Usage: Sandglass** (Delemangi/sandglass): the only usage mod found that runs on Windows and covers
all the owner's plans (Claude, Antigravity, OpenCode Go, Codex). nozikov/herdr-usage-limits supports
macOS and Linux only; most others run `sh` or `python3`, which Herdr on Windows lacks. Patched to
show one OpenCode Go card per account: Hermes and dsh use two different accounts, and neither keeps
its key where OpenCode does.

**Theme `jig-lime`** (black and lime), from the owner's jig-herdr package, on every layout.

**Left out:** munza's Branch PR and Branch Issue helpers. They need Go, which is not installed.

**Home:** its own public repo, ClawdBuilder/herdr-wheelhouse, MIT, with jig-herdr's repository
settings, branch rules and checks.

## Open

- **Right panel:** the owner chooses slowly. Files, Changes and Usage hold the place meanwhile.
- **Listing on herdr.dev:** later, once the right panel is decided. See [publishing.md](publishing.md).
- **keep-awake-button:** fold it into jig-keep-awake as a view (proposed), which would remove the
  separate 0px worker block.
- **The patches:** offer them upstream, or publish forks. See [patches.md](patches.md).
