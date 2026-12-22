# Wheelhouse audit · 22 December 2026

Reviewed the running Windows installation and the complete working tree, including the new
Changes mod and tests. Herdr was 0.1.21. The setup stays local and uses the existing Herdr
timers, Git watches and GitHub CLI. No service or extra runtime is needed.

## Spec

| Priority | Finding | Outcome |
| --- | --- | --- |
| High | Discard all could delete files outside the filter or beyond the 200-file limit. A single discard could unstage and overwrite staged work. | Both actions preserve the index. Bulk confirmation uses the displayed Changes rows and expires when the view changes. [Git actions](../mods/wheelhouse-git/lib.js) and [tests](../tests/wheelhouse-git/git-review-fixes.test.ts) |
| High | A late Mine search could replace results after a folder switch. Older cached data could show PRs outside the folder. | Reads check the folder and request generation before publishing. The cache format changed and Mine retains only matching rows. [PR reads](../mods/wheelhouse-prs/main.js) |
| High | Mine dropped conflicts while updating checks. Missing or partial check data could look green. A newer PR from another fork could match the branch. | The panel keeps merge status, handles incomplete results conservatively, prefers open PRs from known heads and honors explicit Herdr PR bindings. [Matching](../mods/wheelhouse-prs/lib.js) and [tests](../tests/wheelhouse-prs/refresh.test.ts) |
| Medium | Repeating a checkout under every agent implied each agent had its own branch. | The sidebar now lists spaces, agents and tabs. Changes and PR & CI show checkout details on the right. [Sidebar patch](../patches/better-sidebar.diff) |
| Medium | Both Git panels started work behind other panels. An old terminal branch could trigger repeated Git scans in the sidebar. | Hidden panels defer automatic reads. The sidebar skips branch and PR lookups. [Visibility test](../tests/wheelhouse-git/support/visibility.mjs) |

## Measurements

The first two rows count command starts with simulated Herdr events and mocked commands.
The last two time real Git and GitHub CLI calls on one Windows repository. Timings are the
medians of three alternating runs. Network latency varies.

| Scenario | Before | After |
| --- | ---: | ---: |
| Five folder switches with Usage selected, both Git panels combined | 40 Git and 5 GitHub CLI | 0 |
| One simulated minute after loading three panes sharing a checkout and reporting a stale branch | 196 Git and 1 GitHub CLI | 0 |
| PR & CI → Repo, time to list | 2.05 s | 1.99 s |
| PR & CI → Mine, time to list | 2.78 s and 5 commands | 1.77 s and 4 commands |

The sidebar test excludes initial loading. In the same simulation the sidebar used one
`git rev-parse` call at startup for worktree grouping and no GitHub CLI calls. An earlier
version that showed one line per checkout used eight Git calls and one GitHub CLI call
during the measured minute.

The baseline Changes panel opened in 957 ms and rendered its initial list in 4.23 ms in
Herdr's engine. It started two Git commands per simulated idle minute while visible in this
checkout. Process starts and remote requests are the first places to look for further savings.
These measurements do not establish a whole-app CPU or battery reduction.

To repeat the timings from the project folder in PowerShell, use the following commands.
The scripts default to the installed mods. The test suite defaults to the repository.

```powershell
$checkout = (Get-Location).Path.Replace('\', '/')
npm run bench:changes -- --win $checkout --no-actions --herdr-render
npm run bench:prs -- --win $checkout --runs 3
```

## Standards

The installed layout and theme match the project. All three owned mod folders and the
patched files reconstructed from pinned upstream match byte for byte. Herdr's mod checks
passed and its live status reported no errors. The local private word list was unavailable.
The scan checked secret patterns and the email guard used its fallback rules. Repeat with
the private list before publishing. All 136 panel tests passed. The current CI workflow
runs the file checks and scans only, so run `npm test` separately until CI covers the suite.

## Next priorities

1. **Check Usage retry timing with mocked providers.** In the [Sandglass patch](../patches/sandglass.diff),
   displaying a stale Claude sample resets the retry count. OpenCode checks per-account
   cooldown after the helper has already sent requests. Keep cached display separate from
   successful network reads and check cooldown before starting each request. These providers
   were outside the Git fixes.
2. **Test a large workspace under load.** Changes can scan eight repositories in parallel,
   each starting several Git commands. Measure peak concurrency and time to the first visible
   row on Windows and WSL. If the machine stalls, bound simultaneous Git processes and give
   the focused checkout priority. Keep the existing batched GitHub reads.
3. **Check the narrow Changes header.** A long branch can shrink to a few letters next to
   Publish and the line counts. The tooltip retains the branch. Consider putting the branch
   on a second line only when it would otherwise be clipped.

Repo shows up to 30 open PRs, single-repository
Mine up to 100, and workspace Mine filters up to 1,000 search results. Automatic branch
matching considers five open candidates and one historical candidate. Use an explicit
Herdr PR binding for ambiguous branches. The live checks covered Windows. WSL behavior
was exercised with fixtures and shell scripts, without a live remote performance run.
