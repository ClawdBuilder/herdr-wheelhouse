<h1 align="center">
  <img src="docs/images/wheelhouse.svg" alt="Wheelhouse for Herdr" width="100%">
</h1>

<p align="center">
  <strong>See which agents share a branch, what changed, and whether the checks passed.</strong>
</p>

<p align="center">
  <a href="#install">Install on Windows</a> &nbsp;·&nbsp;
  <a href="#take-a-tour">Take a tour</a> &nbsp;·&nbsp;
  <a href="docs/audit.md">Performance</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
</p>

Wheelhouse is a Windows-first layout for [Herdr](https://herdr.dev). Your terminal stays in
the middle. Pick a branch on the left to see its pull request and checks on the right.

In the illustration above, two agents and a shell share `fix/retry`. The **×3** beside
the branch tells you that all three work in the same checkout. If one switches branches,
the other two see the change. Give an agent its own Git worktree when it needs to work
independently.

## Install

You'll need **Herdr Desktop**, **Git for Windows**, **Node.js 24** and **GitHub CLI**
signed in to the account you use for pull requests. The layout was tested on Windows 11
with Herdr 0.1.21.

**[Follow the Windows setup guide →](docs/install.md)** &nbsp; The layout uses three
Wheelhouse mods, a theme and keep-awake worker from jig-herdr, and four patches to
third-party mods. The guide links to the exact versions and explains what they access.

<details>
<summary><strong>Setting up with an agent in Herdr?</strong></summary>

Open a checkout of this repository and give your agent this prompt.

```text
Read ~/.config/herdr-app/AGENTS.md and docs/install.md in this checkout.
Explain which files, credentials and services the mods use before installing.
Set up Wheelhouse alongside my layouts. Use the pinned upstream versions,
preserve my settings and back up any existing mods before replacing them.
Check the mods, switch to Wheelhouse and verify that Herdr reports no errors.
```

</details>

> [!NOTE]
> The Usage panel reads existing agent sign-ins and contacts the providers for usage data.
> Review [what the mods access](docs/install.md#what-the-mods-reach) before setup.

## Take a tour

**Start with a space.** Expand it to see its agents, terminals and worktrees. Click the
branch line to open **PR & CI**, or click the PR number to go straight to GitHub.
Tabs wrap when the window gets narrow.

| Right panel | What you can do |
| :--- | :--- |
| **Files** | Click to preview. Double-click to keep a tab. On Windows, <kbd>Ctrl</kbd> + click a local file to open it in its default app. Common scripts and programs show a menu first. |
| **Changes** | See each checkout's branch, staged edits and line counts. Open a diff, stage a file, commit or push. **Discard all** is limited to the listed Changes files and keeps staged work. |
| **PR & CI** | Switch between **Repo** and **Mine**, or use **Workspace** across repositories. Expand a PR for checks, review status and conflicts. Incomplete results stay unconfirmed. |
| **Usage** | Check usage for Claude, Codex, Antigravity and OpenCode Go. Sandglass shows separate cards for multiple OpenCode Go accounts. |

**Running a long task?** Right-click the sun in the tab bar to keep the computer awake
while agents work. The worker runs on the computer hosting Herdr, even for a remote space.

## What runs in the background

Changes and PR & CI wait until their panel is visible before starting automatic reads.
The sidebar shares a lookup across terminals in the same worktree. GitHub requests batch
checks for several PRs at a time.

| Measured scenario | Before | After |
| :--- | ---: | ---: |
| Commands started by the two Git panels across five simulated folder switches with Usage open | 45 | **0** |
| Git commands in one simulated minute with three panes sharing a watched checkout | 196 | **8** |
| Time to list **Mine** in one Windows repository, median of three live runs | 2.78 s | **1.77 s** |

[See the audit and reproduce the measurements](docs/audit.md#measurements).
The timings depend on the network and repository. The command counts come from simulated events.

## Work on Wheelhouse

```sh
npm run check   # Validate the layout, mods, upstream patches and public files
npm test        # Run the Git and PR panel tests
```

The checks fetch the pinned upstream sources. On Windows, run the tests from Git Bash
so the Git tools are on your path. Herdr loads its installed copy. See the
[development guide](AGENTS.md) for the live edit and verification steps.

[Design decisions](docs/decisions.md) · [Patch guide](docs/patches.md) ·
[Gallery checklist](docs/publishing.md) · [Security](SECURITY.md)

---

Built on [Herdr Mods](https://github.com/munza/herdr-mods),
[Sandglass](https://github.com/Delemangi/sandglass) and
[jig-herdr](https://github.com/ClawdBuilder/jig-herdr).
Wheelhouse is [MIT licensed](LICENSE). [Third-party notices](NOTICE) cover the patched code.
