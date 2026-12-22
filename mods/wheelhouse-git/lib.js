import { execBudget, friendlyError, insideFolder, parseRefreshConfig, reasonLine } from "./refresh.js";

export { execBudget };

// Helpers of the Git panel that need no Herdr: the read script and its parsing, how checkouts nest, and the git
// actions. They live apart from main.js so the tests can load them outside Herdr and run the actions on real repositories.

// Most changed files listed per checkout; the rest become "+N more".
export const CAP = 200;

// File rows an open band draws before its "Show all N files" row, so one busy checkout cannot push the rest off screen.
export const BAND_ROWS = 10;

/** How many rows of each of a band's sections (conflicts, staged, unstaged: `counts`) it draws under one cap: a row
 *  each in turn, the first sections first, so each gets its share and what one leaves unused goes to the others. */
export function bandRows(counts, cap = BAND_ROWS) {
    if (counts.reduce((sum, n) => sum + n, 0) <= cap) return [...counts];
    const rows = counts.map(() => 0);
    for (let left = cap; left > 0; )
        for (let i = 0; i < counts.length && left > 0; i++)
            if (rows[i] < counts[i]) {
                rows[i]++;
                left--;
            }
    return rows;
}

// SCRIPT's search: folders one to three levels below $root holding a `.git` (a folder for a main checkout, a file for a
// linked worktree), never inside a checkout, node_modules or a dot folder. Dollar-braces are escaped: a JS template.
const FIND_REPOS = `find_repos() {
  for a in "$root"/*/; do
    case $a in */node_modules/) continue;; esac
    if [ -e "$a.git" ]; then echo "\${a%/}"; continue; fi
    for b in "$a"*/; do
      case $b in */node_modules/) continue;; esac
      if [ -e "$b.git" ]; then echo "\${b%/}"; continue; fi
      for c in "$b"*/; do
        case $c in */node_modules/) continue;; esac
        [ -e "$c.git" ] && echo "\${c%/}"
      done
    done
  done
}`;

/** The search alone, `sh -c FIND_SCRIPT sh <root>`: one checkout per line. */
export const FIND_SCRIPT = `root=$1
${FIND_REPOS}
find_repos`;

// Run with `sh -c SCRIPT sh <root> [<checkouts>]` on the space's machine, once per refresh; on Windows, where Herdr has no
// sh, discover.js prints the same without one. The checkouts are a search below root, or the ones named (one per line).
// Output: "@@root <root as a physical path>", then per checkout a line "@@repo <absolute path>", a line
// "@@git <common git dir><tab><own git dir>" (the same for a main checkout, different for a linked worktree), a line
// "@@remote origin" when the checkout has that remote, a line "@@head <short hash><unit separator><subject><unit
// separator><commit time in seconds>" (nothing before the first commit), then `git status --porcelain=v1 -b` (branch
// line, then one line per changed file, at most CAP; git's complaint instead when it fails, and never its warnings), then
// "=<changed file count>".
// A checkout with commits its base branch lacks also has "@@base <base ref><tab><merge base><tab><commit count>" after
// its "@@git" line. The base is the closest of the candidates that exist (origin/develop, origin's HEAD branch,
// origin/main, origin/master, develop, main, master): the one whose merge base with HEAD leaves the fewest commits, the
// earlier one on a tie; a local branch is skipped when its origin/ twin is the same commit. Nothing is printed for a
// checkout on develop, main, master or origin's HEAD branch, or with no commit ahead.
// Last come the changed lines: "@@n <added><tab><removed><tab><path>" per file of `git diff --numstat` (unstaged) and
// "@@s ..." of `git diff --cached --numstat` (staged), at most CAP of each ("-" for a binary file), "@@nt" and "@@st"
// with each one's totals over every file, and "@@u <path>:<lines>" for the new files listed (`git grep -c`, which prints
// nothing for a binary or empty file).
// The checkouts are FIND_REPOS's, a linked worktree's "@@git" line putting it under its main checkout; a root inside a
// checkout is read alone (the active checkout). No fetch and no network: each checkout is read from its own disk, many
// at a time, its status beside its other reads, and only what the status lists is diffed.
// (No dollar-brace in here except escaped ones: this is a JS template string.)
export const SCRIPT = `root=$(cd "$1" 2>/dev/null && pwd -P) || root=$1
printf '@@root %s\\n' "$root"
top=$(git -C "$root" rev-parse --show-toplevel 2>/dev/null)
${FIND_REPOS}
branch_base() {
  cur=$(git -C "$1" symbolic-ref -q --short HEAD 2>/dev/null)
  case $cur in develop|main|master) return 0;; esac
  # The candidates that exist, in order, as "<name> <commit>": one read of their refs, origin's HEAD branch named by
  # origin/HEAD; a local branch whose origin/ twin is the same commit, and a commit already listed, are left out (the
  # earlier one wins a tie anyway). None at all on origin's HEAD branch.
  git -C "$1" for-each-ref --format='%(refname) %(objectname) %(symref)' refs/remotes/origin/HEAD \\
    refs/remotes/origin/develop refs/remotes/origin/main refs/remotes/origin/master refs/heads/develop refs/heads/main \\
    refs/heads/master 2>/dev/null | awk -v cur="$cur" '
      { at[$1] = $2; if ($1 == "refs/remotes/origin/HEAD" && $3 != "") hd = substr($3, 14) }
      END {
        if (hd != "" && cur == substr(hd, 8)) exit
        if (hd != "") at["refs/remotes/" hd] = at["refs/remotes/origin/HEAD"]
        n = split("origin/develop " hd " origin/main origin/master develop main master", names, " ")
        for (i = 1; i <= n; i++) {
          c = names[i]; s = c ~ /^origin\\// ? at["refs/remotes/" c] : at["refs/heads/" c]
          if (s == "" || (c !~ /^origin\\// && at["refs/remotes/origin/" c] == s) || seen[s]++) continue
          print c, s
        }
      }' > "$2.c"
  bn=
  while read -r c sha; do
    mb=$(git -C "$1" merge-base "$sha" HEAD 2>/dev/null) || continue
    n=$(git -C "$1" rev-list --count "$mb..HEAD" 2>/dev/null) || continue
    if [ -z "$bn" ] || [ "$n" -lt "$bn" ]; then best=$c; bmb=$mb; bn=$n; fi
  done < "$2.c"
  [ -n "$bn" ] && [ "$bn" -gt 0 ] && printf '@@base %s\\t%s\\t%s\\n' "$best" "$bmb" "$bn"
  return 0
}
numstat() {
  awk -v cap=${CAP} -v tag="$1" 'NR <= cap { print "@@" tag " " $0 } $1 != "-" { a += $1; d += $2 } END { printf "@@%st %d\\t%d\\n", tag, a, d }'
}
scan() {
  # A warning (a folder git may not open) stays out of the status, where it would read as the checkout's error and hide
  # its files; a status that fails leaves its complaint there instead, which parseRepos shows as the error.
  { git -C "$1" --no-optional-locks -c core.fsmonitor=false -c core.quotePath=false status --porcelain=v1 -b --no-renames > "$2.st" 2> "$2.e" || cat "$2.e" > "$2.st"; } &
  printf '@@git %s\\n' "$(git -C "$1" rev-parse --path-format=absolute --git-common-dir --absolute-git-dir 2>/dev/null | tr '\\n' '\\t')"
  git -C "$1" remote get-url origin >/dev/null 2>&1 && printf '@@remote origin\\n'
  head=$(git -C "$1" log -1 --format='%h%x1f%s%x1f%ct' 2>/dev/null) && printf '@@head %s\\n' "$head"
  branch_base "$1" "$2"
  wait
  # The status as read (at most CAP files) and its count; beside it, in "$2.f", what to count lines of: "s" for the
  # index's changes, "n" for the working tree's; and in "$2.u" the new files listed (simple quotes undone, folders and
  # escaped names left out).
  awk -v cap=${CAP} -v flags="$2.f" -v new="$2.u" '
    NR <= cap + 1 { print }
    NR > 1 && substr($0, 1, 3) == "?? " {
      p = substr($0, 4)
      if (p ~ /^".*"$/ && !index(p, sprintf("%c", 92))) p = substr(p, 2, length(p) - 2)
      if (NR <= cap + 1 && p !~ /\\/$/ && p !~ /^"/) print p > new
      next
    }
    NR > 1 { if (substr($0, 1, 1) != " ") s = "s"; if (substr($0, 2, 1) != " ") w = "n" }
    END { print "=" (NR > 0 ? NR - 1 : 0); print s w > flags }' "$2.st"
  read -r changed < "$2.f"
  case $changed in *s*) git -C "$1" --no-optional-locks -c core.fsmonitor=false -c core.quotePath=false diff --cached --numstat --no-renames --no-ext-diff --no-textconv 2>/dev/null | numstat s > "$2.s" & ;; esac
  case $changed in *n*) git -C "$1" --no-optional-locks -c core.fsmonitor=false -c core.quotePath=false diff --numstat --no-renames --no-ext-diff --no-textconv 2>/dev/null | numstat n > "$2.n" & ;; esac
  [ -s "$2.u" ] && tr '\\n' '\\0' < "$2.u" \\
    | xargs -0 git -C "$1" --literal-pathspecs -c core.quotePath=false grep --untracked -I -c -e '^' -- 2>/dev/null | sed 's/^/@@u /'
  wait
}
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
if [ -n "\${2-}" ]; then
  printf '%s\n' "$2" > "$tmp/list"
else
  { if [ -n "$top" ]; then echo "$top"; else find_repos; fi; } | awk '!seen[$0]++' > "$tmp/list"
fi
cap=\${WHEELHOUSE_SCAN_JOBS:-$((4 * $(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || echo 8)))}
case $cap in ''|*[!0-9]*) cap=32;; esac
[ "$cap" -ge 1 ] || cap=32
n=0
running=0
while IFS= read -r repo; do
  [ -d "$repo" ] || continue
  printf '%s' "$repo" > "$tmp/$n.path"
  scan "$repo" "$tmp/$n" > "$tmp/$n.out" &
  n=$((n + 1))
  running=$((running + 1))
  if [ "$running" -ge "$cap" ]; then
    wait
    running=0
  fi
done < "$tmp/list"
wait
i=0
while [ $i -lt $n ]; do
  printf '@@repo %s\\n' "$(cat "$tmp/$i.path")"
  cat "$tmp/$i.out" "$tmp/$i.n" "$tmp/$i.s" 2>/dev/null
  i=$((i + 1))
done`;

// Git writes a path with a quote or backslash in "quotes" with backslash escapes.
export function unquote(path) {
    if (!path.startsWith('"') || !path.endsWith('"')) return path;
    return path.slice(1, -1).replace(/\\(["\\tn])/g, (_m, c) => (c === "t" ? "\t" : c === "n" ? "\n" : c));
}

// "## main...origin/main [ahead 1, behind 2]", "## HEAD (no branch)", "## No commits yet on main". `upstream` is null
// without one (a branch nobody published yet), and `gone` says origin no longer has it.
function parseBranch(line) {
    const text = line.slice(3);
    if (text.startsWith("HEAD (no branch)"))
        return {
            branch: "(detached)",
            detached: true,
            ahead: 0,
            behind: 0,
            unborn: false,
            upstream: null,
            gone: false,
        };
    const unborn = text.startsWith("No commits yet on ");
    const [name, rest] = text.replace(/^No commits yet on /, "").split("...");
    const track = /\[(.*)\]\s*$/.exec(rest ?? "")?.[1] ?? "";
    return {
        branch: name,
        detached: false,
        unborn,
        upstream: (rest ?? "").replace(/\s*\[.*\]\s*$/, "").trim() || null,
        gone: track.includes("gone"),
        ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
        behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
    };
}

/** Whether porcelain's XY is a merge conflict (both sides changed the file): until `git add` marks it resolved. */
export const isConflict = (xy) => xy.includes("U") || xy === "AA" || xy === "DD";

// One changed file: the letter to show, whether it is untracked, and its staged state from porcelain's XY:
// X (the index) says what is staged, Y (the working tree) what is not. A conflict is neither: it is listed on its own,
// as VS Code's Merge Changes, since unstaging it drops the conflict and staging it marks it resolved.
function parseFile(line) {
    const xy = line.slice(0, 2),
        fresh = xy === "??";
    const conflict = isConflict(xy);
    const status = conflict
        ? "U"
        : fresh
          ? "??"
          : xy.includes("D")
            ? "D"
            : xy.includes("R")
              ? "R"
              : xy.includes("A")
                ? "A"
                : "M";
    return {
        status,
        fresh,
        conflict,
        xy,
        staged: !conflict && !fresh && xy[0] !== " ",
        unstaged: !conflict && (fresh || xy[1] !== " "),
        path: unquote(line.slice(3)),
        added: null,
        removed: null,
    };
}

// The changed lines from the "@@n", "@@s" and "@@u" lines: { added, removed } per path, where an unstaged and a staged
// change add up and a binary file is null, and the checkout's totals, new files included (null when no line came).
function lineCounts(lines) {
    const files = new Map();
    let added = null,
        removed = null;
    const count = (path, plus, minus) => {
        const was = files.get(path);
        files.set(path, {
            added: plus === null || was?.added === null ? null : (was?.added ?? 0) + plus,
            removed: minus === null || was?.removed === null ? null : (was?.removed ?? 0) + minus,
        });
    };
    for (const line of lines) {
        const [, tag, text] = /^@@(nt|st|n|s|u) (.*)$/.exec(line) ?? [];
        if (tag === "n" || tag === "s") {
            const [plus, minus, ...path] = text.split("\t");
            count(unquote(path.join("\t")), plus === "-" ? null : Number(plus), minus === "-" ? null : Number(minus));
        } else if (tag === "nt" || tag === "st") {
            const [plus, minus] = text.split("\t").map(Number);
            added = (added ?? 0) + plus;
            removed = (removed ?? 0) + minus;
        } else if (tag === "u") {
            const colon = text.lastIndexOf(":"),
                plus = Number(text.slice(colon + 1));
            count(unquote(text.slice(0, colon)), plus, 0);
            added = (added ?? 0) + plus;
        }
    }
    return { files, added, removed };
}

// The script's output as checkouts: { path, name, folder, common, linked, branch, detached, upstream, gone, ahead,
// behind, unborn, head, remote, files, total, staged, added, removed, base, error }. `base` is null, or { ref, name,
// mergeBase, count }: the commits this checkout has over its base branch. `head` is null, or { hash, subject, at } (at in
// ms). `remote` is "origin" when the checkout has that remote. `name` is the path below root (the folder name when it is
// root or outside it). Each file has `added` and `removed`, its changed lines (null when git cannot count them: a binary
// file, a new folder, a new empty file); `added` and `removed` of the checkout are the totals of every changed file.
export function parseRepos(stdout, root) {
    const [head, ...blocks] = stdout.split("@@repo ");
    const said = /^@@root (.*)$/m.exec(head ?? "")?.[1];
    const base = (said || root || "").replace(/\/+$/, "");
    return blocks.map((block) => {
        const [first, ...rest] = block.split("\n");
        const path = first.trim(),
            folder = path.split("/").pop();
        const name = base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : folder;
        const gitLine = rest.find((l) => l.startsWith("@@git "));
        const [common = null, own = null] = (gitLine?.slice(6) ?? "").split("\t").filter(Boolean);
        const baseLine = rest.find((l) => l.startsWith("@@base "));
        const [ref, mergeBase, count] = (baseLine?.slice(7) ?? "").split("\t");
        const headLine = rest.find((l) => l.startsWith("@@head "));
        const [sha, subject, seconds] = (headLine?.slice(7) ?? "").split("\x1f");
        const remote =
            rest
                .find((l) => l.startsWith("@@remote "))
                ?.slice(9)
                .trim() || null;
        const lines = rest.filter((l) => !l.startsWith("@@"));
        const repo = {
            path,
            name,
            folder,
            common,
            linked: Boolean(common && own && common !== own),
            worktreeOf: common && own && common !== own ? common.replace(/[\\/]\.git[\\/]?$/, "") : null,
            branch: "?",
            detached: false,
            upstream: null,
            gone: false,
            ahead: 0,
            behind: 0,
            unborn: false,
            head: sha ? { hash: sha, subject: subject ?? "", at: Number(seconds) * 1000 || null } : null,
            remote,
            files: [],
            total: 0,
            staged: 0,
            added: null,
            removed: null,
            base:
                ref && mergeBase && Number(count) > 0
                    ? {
                          ref,
                          name: ref.replace(/^origin\//, ""),
                          mergeBase,
                          count: Number(count),
                      }
                    : null,
            error: null,
        };
        const counted = lines.filter((l) => l.startsWith("=")).pop();
        const body = lines.filter((l) => l && !l.startsWith("="));
        if (!body.length || !body[0].startsWith("## ")) {
            repo.error = body[0] || "git status failed";
            return repo;
        }
        Object.assign(repo, parseBranch(body[0]));
        const counts = lineCounts(rest);
        repo.files = body.slice(1).map((line) => {
            const file = parseFile(line);
            return Object.assign(file, counts.files.get(file.path));
        });
        repo.total = Number(counted?.slice(1) ?? repo.files.length);
        repo.staged = repo.files.filter((f) => f.staged).length;
        // A checkout whose status lists nothing to diff ran no diff: no line came, and nothing changed.
        repo.added = counts.added ?? 0;
        repo.removed = counts.removed ?? 0;
        return repo;
    });
}

// Checkouts as groups: a main checkout with its linked worktrees under it ({ main, worktrees }). A worktree whose main
// checkout is not in the list is a group of its own. Groups keep the order of their main checkout; worktrees go by path.
export function groupRepos(repos) {
    const mains = new Set(repos.filter((r) => r.common && !r.linked).map((r) => r.common));
    const under = new Map();
    const groups = [];
    for (const r of repos) {
        if (r.linked && mains.has(r.common)) {
            if (!under.has(r.common)) under.set(r.common, []);
            under.get(r.common).push(r);
        } else groups.push({ main: r, worktrees: [] });
    }
    for (const g of groups) {
        if (!g.main.linked && g.main.common)
            g.worktrees = (under.get(g.main.common) ?? []).sort((a, b) => a.name.localeCompare(b.name));
    }
    return groups;
}

/** The checkouts of a group, main first. */
export const checkoutsOf = (group) => [group.main, ...group.worktrees];

/** The list groups: a checkout is in the first group that applies. */
export function groupCheckouts(repos) {
    const groups = { needs: [], changed: [], ahead: [], clean: [] };
    for (const repo of repos ?? []) {
        const conflict = (repo.files ?? []).some((file) => file.status === "U" || file.conflict);
        const unpublishedNew = !repo.upstream && (repo.base?.count ?? 0) > 0;
        const key =
            repo.error || conflict || isDiverged(repo)
                ? "needs"
                : repo.files?.length
                  ? "changed"
                  : !repo.detached && (repo.ahead || repo.behind || unpublishedNew)
                    ? "ahead"
                    : "clean";
        groups[key].push(repo);
    }
    return groups;
}

/** Whether a read holds a linked worktree: only then does the list offer its Repos | Worktrees switch. */
export const hasWorktrees = (repos) => (repos ?? []).some((repo) => repo.linked);

/** The worktrees a band stands for in the Repos view: its group's, or none for a checkout that heads no group. */
export const worktreesOf = (groups, repo) => groups.find((group) => group.main === repo)?.worktrees ?? [];

/**
 * The bands the list draws, in order, and the clean ones its fold line stands for, for the switch's view (`scope`):
 *  - "all" (no worktrees, so no switch): every checkout, a main checkout's worktrees right after it, indented when the
 *    main checkout is drawn in the same part of the list;
 *  - "repos": one band per repository, its main checkout; its worktrees are listed inside that band, not as bands;
 *  - "worktrees": the linked worktrees only, none indented.
 * A band with something to show comes first, the most urgent first (needs you, changed, ahead or behind, from `states`,
 * groupCheckouts' groups); a clean one keeps a band while `keep` says so (the focused one, one with an action's result).
 * In "repos" a repository ranks by its most urgent checkout, worktrees included, so a worktree's changes raise its band.
 * Returns `{ bands, clean }`, each `{ repo, nested }`.
 */
export function arrangeBands(groups, states, { scope = "all", keep = () => false } = {}) {
    const rank = new Map();
    ["needs", "changed", "ahead", "clean"].forEach((name, i) => {
        for (const repo of states?.[name] ?? []) rank.set(repo.path, i);
    });
    const rankOf = (repo) => rank.get(repo.path) ?? 3;
    const own = (repo) => rankOf(repo) < 3 || keep(repo);
    // What a group draws in this view, and which of its checkouts decide its place.
    const unitsOf = (group) =>
        scope === "repos"
            ? [group.main]
            : scope === "worktrees"
              ? checkoutsOf(group).filter((repo) => repo.linked)
              : checkoutsOf(group);
    const judged = (group) => (scope === "worktrees" ? unitsOf(group) : checkoutsOf(group));
    const ordered = groups
        .map((group, at) => ({
            group,
            at,
            rank: Math.min(4, ...judged(group).filter(own).map(rankOf)),
        }))
        .sort((a, b) => a.rank - b.rank || a.at - b.at)
        .map(({ group }) => group);
    const bands = [],
        clean = [];
    for (const group of ordered) {
        if (scope === "repos") {
            (checkoutsOf(group).some(own) ? bands : clean).push({ repo: group.main, nested: false });
            continue;
        }
        for (const repo of unitsOf(group)) {
            if (scope === "worktrees") (own(repo) ? bands : clean).push({ repo, nested: false });
            else if (own(repo)) bands.push({ repo, nested: repo !== group.main && own(group.main) });
            else clean.push({ repo, nested: repo !== group.main && !own(group.main) });
        }
    }
    return { bands, clean };
}

/** The agents running on a machine's terminals, as agentsByCheckout takes them: `{ cwd, status, name, icon, tint }`. */
export function agentPanes(panes, spaces, on) {
    const machineOf = new Map((spaces ?? []).flatMap((s) => (s.tabs ?? []).map((tab) => [tab.id, s.machine ?? null])));
    return (panes ?? [])
        .filter((p) => p.terminal && p.cwd && p.program?.agent && machineOf.get(p.tab) === (on ?? null))
        .map((p) => ({
            cwd: p.cwd,
            status: p.status ?? null,
            name: p.program.name || p.title || "Agent",
            icon: p.program.icon ?? null,
            tint: Boolean(p.program.tint),
        }));
}

/** Each agent under the deepest checkout its folder is in (a worktree inside a checkout keeps its own): a Map from a
 * checkout's path to its agents. */
export function agentsByCheckout(repos, agents) {
    const found = new Map();
    for (const agent of agents ?? []) {
        let best = null;
        for (const repo of repos ?? [])
            if (repo?.path && insideFolder(agent.cwd, repo.path) && (!best || repo.path.length > best.length))
                best = repo.path;
        if (best) found.set(best, [...(found.get(best) ?? []), agent]);
    }
    return found;
}

/** The row's detail line: why it is in its group, then the file count. */
export function checkoutDetail(repo) {
    const hasNew = Boolean(repo.ahead || repo.behind || (repo.base?.count ?? 0) > 0);
    return [
        repo.worktreeOf ? `worktree of ${repo.worktreeOf.split(/[\\/]/).filter(Boolean).pop()}` : null,
        repo.detached ? "detached" : repo.branch || "?",
        badgeText(repo),
        !repo.detached && !repo.upstream ? (hasNew ? "not published" : "no upstream") : null,
        repo.total ? `${repo.total} file${repo.total === 1 ? "" : "s"}` : null,
    ]
        .filter(Boolean)
        .join(" · ");
}

/** A group is clean when its main checkout and every worktree has no change, no error and no commit over its base branch. */
export const isClean = (group) => checkoutsOf(group).every((r) => !r.error && !r.files.length && !r.base);

// ---- The list's look: short names, badges and the one commit line ----

const segmentsOf = (path) =>
    String(path ?? "")
        .split(/[\\/]+/)
        .filter(Boolean);
const folderOf = (path) => segmentsOf(path).pop() ?? "";
const parentOf = (path) => segmentsOf(path).slice(0, -1).join("/") || "/";

/**
 * How one checkout is named in the list: its folder; a worktree drops its main checkout's name ("app-dark" -> "dark",
 * "orders-api-42" -> "42") when something is left, and takes its parent folder when the folder is the main's name again
 * ("worktrees/PROJ-42/orders-api" -> "PROJ-42"); `dir` is the caller's tag for two rows that would otherwise read the
 * same.
 */
export function rowName(repo, { main = null, dir = null } = {}) {
    const path = repo?.path ?? repo?.name ?? "",
        folder = folderOf(path);
    let name = folder;
    if (main) {
        const prefix = folderOf(main.path ?? main.name),
            rest =
                prefix && folder.toLowerCase().startsWith(prefix.toLowerCase())
                    ? folder.slice(prefix.length).replace(/^[-_.]/, "")
                    : "";
        if (rest) name = rest;
        else if (prefix && folder.toLowerCase() === prefix.toLowerCase()) {
            const parent = folderOf(parentOf(path));
            if (parent && parent !== folder) name = parent;
        }
    }
    return { name: name || folder || "/", dir };
}

/**
 * The shortest parent-folder suffix that tells same-named rows apart: `[{ path, name }]` -> Map(path -> tag). Rows whose
 * names are unique get no tag.
 */
export function disambiguators(rows) {
    const out = new Map(),
        byName = new Map();
    for (const row of rows ?? []) {
        const list = byName.get(row.name) ?? [];
        list.push(row);
        byName.set(row.name, list);
    }
    const parents = (path) => segmentsOf(parentOf(path));
    for (const list of byName.values()) {
        if (list.length < 2) continue;
        for (const row of list) {
            const mine = parents(row.path),
                others = list.filter((r) => r.path !== row.path).map((r) => parents(r.path));
            let tag = mine.slice(-1).join("/") || folderOf(row.path);
            for (let n = 1; n <= 3 && tag; n++) {
                const suffix = mine.slice(-n).join("/");
                if (suffix && others.every((other) => other.slice(-n).join("/") !== suffix)) {
                    tag = suffix;
                    break;
                }
                if (n === 3) tag = mine.slice(-2).join("/") || tag;
            }
            out.set(row.path, tag);
        }
    }
    return out;
}

/** The branch as a chip shows it: optionally the conventional prefix apart, and the rest whole — the chip's layout cuts
 * the start when space runs out, so the end (the ticket number) survives without a fixed character budget. */
export function branchLabel(branch, { lead = true } = {}) {
    const said = String(branch ?? ""),
        prefix = /^(feature|bugfix|hotfix|release)\//.exec(said)?.[1] ?? null;
    return { lead: lead && prefix ? `${prefix}/` : null, text: prefix ? said.slice(prefix.length + 1) : said };
}

/** Whether a branch is the name a row already shows (its last part, case aside): then the chip is only its icon. */
export function branchMatchesName(name, branch) {
    const said =
            String(branch ?? "")
                .split("/")
                .pop() ?? "",
        shown = String(name ?? "");
    return Boolean(said) && Boolean(shown) && said.toLowerCase() === shown.toLowerCase();
}

/** The checkout the focused folder belongs to (the deepest), or null. */
export function focusedCheckout(repos, folder) {
    let best = null;
    for (const repo of repos ?? []) {
        if (!repo?.path) continue;
        const path = repo.path.replace(/\/+$/, "");
        if (insideFolder(String(folder ?? ""), path) && (!best || path.length > best.length)) best = path;
    }
    return best;
}

/** Whether a row shows its last commit: the focused one, or every row when the person asks for the full look. */
export const showsCommit = (repo, focusedPath, detail = "compact") =>
    detail === "full" || (Boolean(repo?.path) && repo.path === focusedPath);

/** The ahead/behind text ("↑9 ↓17"), empty when level. */
export const badgeText = (repo) =>
    [repo?.ahead ? `↑${repo.ahead}` : null, repo?.behind ? `↓${repo.behind}` : null].filter(Boolean).join(" ");

/** A checkout is diverged when it has commits of its own and commits to take. */
export const isDiverged = (repo) => Boolean(repo) && repo.ahead > 0 && repo.behind > 0;

/** The changed-file count shown as a badge, or null. */
export const changedBadge = (repo) => ((repo?.total ?? 0) > 0 ? String(repo.total) : null);

/** The chip beside a checkout's branch: "3 commits vs develop" ("3 vs develop" compact), or null when it has no commit
 * over its base. */
export const aheadChip = (repo, compact = false) =>
    repo.base
        ? compact
            ? `${repo.base.count} vs ${repo.base.name}`
            : `${repo.base.count} commit${repo.base.count === 1 ? "" : "s"} vs ${repo.base.name}`
        : null;

// Repos that match a filter by name or by one of their files; a repo matched by name keeps all its files.
export function filterRepos(repos, text) {
    const q = text.trim().toLowerCase();
    if (!q) return repos;
    return repos.flatMap((r) => {
        if (r.name.toLowerCase().includes(q)) return [r];
        const files = r.files.filter((f) => f.path.toLowerCase().includes(q));
        return files.length ? [{ ...r, files }] : [];
    });
}

// Groups that match a filter: a main checkout matched by name keeps its whole group; otherwise the matching worktrees
// stay under their main checkout, which keeps only its own matching files.
export function filterGroups(groups, text) {
    if (!text.trim()) return groups;
    return groups.flatMap((g) => {
        const [main] = filterRepos([g.main], text);
        if (main === g.main) return [g];
        const worktrees = filterRepos(g.worktrees, text);
        if (!main && !worktrees.length) return [];
        return [{ main: main ?? { ...g.main, files: [] }, worktrees }];
    });
}

// A file path as its folders (dimmed) and its name.
export function splitPath(path) {
    const parts = path.split("/"),
        name = parts.pop();
    return { dir: parts.length ? `${parts.join("/")}/` : "", name };
}

// ---- Where to look ----

/** Whether the panel follows the focused terminal in this space (the default) rather than the space's folder: the
 * header's choice, kept per space in the mod's localStorage. */
export function readFollow(spaceId) {
    try {
        return localStorage.getItem(`follow.${spaceId ?? "none"}`) !== "space";
    } catch {
        return true;
    }
}

export function writeFollow(spaceId, follow) {
    try {
        localStorage.setItem(`follow.${spaceId ?? "none"}`, follow ? "terminal" : "space");
    } catch {
        // storage full or unavailable: the panel just starts in Terminal next time
    }
}

/** The folder the panel lists. Following the terminal (`follow`) prefers where the focused terminal is now, then the
 * space's folder, then the space's first terminal; otherwise the space's folder comes first. */
export function pickRoot({ follow, focusedCwd, spaceFolder, first }) {
    if (follow) return focusedCwd || spaceFolder || first || null;
    return spaceFolder || first || focusedCwd || null;
}

/** The panes of terminals on a machine, as busyAgents takes them. Panes belong to tabs, and a tab to a space on the
 * machine where it lives. */
export function panesOn(panes, spaces, on) {
    const machineOf = new Map(spaces.flatMap((s) => s.tabs.map((tab) => [tab.id, s.machine ?? null])));
    return panes
        .filter((p) => p.terminal && machineOf.get(p.tab) === (on ?? null))
        .map((p) => ({ cwd: p.cwd, status: p.status, name: p.program?.name || p.title }));
}

/** A past time in words: "just now", "5m ago", "3h ago", "2d ago", "3w ago", "5mo ago", "2y ago". */
export function ago(at, now = Date.now()) {
    if (!Number.isFinite(at)) return "";
    const s = Math.max(0, Math.floor((now - at) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400 / 7)}w ago`;
    if (s < 86400 * 365) return `${Math.floor(s / 86400 / 30)}mo ago`;
    return `${Math.floor(s / 86400 / 365)}y ago`;
}

// ---- Settings ----

const DEFAULTS = {
    newBranchPrefix: "feature/",
    baseBranch: null,
    remote: "origin",
    networkTimeoutSeconds: 60,
    rowDetail: "compact",
    refreshSeconds: 60,
};

/** config.json next to the mod: `{ newBranchPrefix, baseBranch, remote, networkTimeoutSeconds, rowDetail,
 * refreshSeconds }`. A wrong field keeps its default and is reported. `rowDetail` is "compact" (one line per checkout) or "full" (a commit line for
 * every row, as the panel looked before). */
export function parseConfig(text) {
    const config = { ...DEFAULTS, problems: [] };
    if (text == null || text.trim() === "") return config;
    let raw;
    try {
        raw = JSON.parse(text);
    } catch (e) {
        config.problems.push(`config.json is not valid JSON: ${e.message}`);
        return config;
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        config.problems.push("config.json must hold an object");
        return config;
    }
    if (raw.newBranchPrefix != null) {
        if (typeof raw.newBranchPrefix === "string") config.newBranchPrefix = raw.newBranchPrefix;
        else config.problems.push('"newBranchPrefix" must be a string, such as "feature/"');
    }
    if (raw.baseBranch != null) {
        if (typeof raw.baseBranch === "string" && raw.baseBranch.trim())
            config.baseBranch = raw.baseBranch.trim().replace(/^origin\//, "");
        else config.problems.push('"baseBranch" must be a branch name, such as "main", or null');
    }
    if (raw.remote != null) {
        if (
            typeof raw.remote === "string" &&
            raw.remote.trim() &&
            !/\s/.test(raw.remote) &&
            !raw.remote.startsWith("-")
        )
            config.remote = raw.remote.trim();
        else config.problems.push('"remote" must be a remote name, such as "origin"');
    }
    if (raw.rowDetail != null) {
        if (raw.rowDetail === "compact" || raw.rowDetail === "full") config.rowDetail = raw.rowDetail;
        else config.problems.push('"rowDetail" must be "compact" or "full"');
    }
    const refresh = parseRefreshConfig(raw, DEFAULTS.refreshSeconds);
    config.refreshSeconds = refresh.seconds;
    config.problems.push(...refresh.problems);
    if (raw.networkTimeoutSeconds != null) {
        if (
            Number.isInteger(raw.networkTimeoutSeconds) &&
            raw.networkTimeoutSeconds >= 5 &&
            raw.networkTimeoutSeconds <= 600
        )
            config.networkTimeoutSeconds = raw.networkTimeoutSeconds;
        else config.problems.push('"networkTimeoutSeconds" must be a whole number from 5 to 600');
    }
    return config;
}

// ---- Who is working where ----

const WORKING = new Set(["working", "blocked"]);
/** Whether `path` is `dir` or inside it: a Windows folder whatever its slashes and case (insideFolder). */
const inside = (dir, path) => insideFolder(path, dir);

/** The panes (`{ cwd, status, name }`, on the checkout's machine) where an agent is working or blocked inside a
 * checkout. A pane inside another checkout nested in this one (a worktree in a subfolder) is that one's, not this one's. */
export function busyAgents(checkout, panes, others = []) {
    const nested = others.filter((o) => o !== checkout && inside(checkout, o));
    return panes.filter(
        (p) => WORKING.has(p.status) && inside(checkout, p.cwd) && !nested.some((n) => inside(n, p.cwd)),
    );
}

// ---- Git actions ----
// Each takes `exec(cmd, args, { cwd })` (Herdr's exec, or child_process in the tests) and returns { ok, message }.
// None of them uses --force, -D, reset, --discard-changes, --amend, --no-verify or push; a refusal runs no write.

const firstLine = (r) => reasonLine(r) || `git exited with ${r.code}`;
/** A git reason inside our own sentence: no severity prefix and no doubled full stop. */
const reasonSentence = (r) =>
    firstLine(r)
        .replace(/^(?:fatal|error|remote):\s*/i, "")
        .replace(/[.\s]+$/, "");
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const git = (exec, cwd, extra) => (args) => exec("git", args, { cwd, ...extra });

/** How long a local write may run: a commit's hooks, or a switch's checkout (LFS, a large tree), can outlast Herdr's
 *  30 s default. */
export const LOCAL_TIMEOUT = 120000;

/** `git` under LOCAL_TIMEOUT. Herdr rejects a command it stopped; that comes back as exit 124, which tookTooLong words,
 *  so a slow hook is never reported as the network failing. */
const slowGit = (exec, cwd) => async (args) => {
    const started = Date.now();
    try {
        return await exec("git", args, { cwd, timeout: LOCAL_TIMEOUT });
    } catch (e) {
        const said = String(e?.message ?? e);
        if (Date.now() - started < LOCAL_TIMEOUT - 1000 && !/timed? ?out/i.test(said)) throw e;
        return { code: 124, stdout: "", stderr: said };
    }
};
const tookTooLong = (what) =>
    `${what} took longer than ${LOCAL_TIMEOUT / 1000} s and was stopped: run it in a terminal to see what it waits for.`;

/** File names are never patterns: `*.ts` names the file called `*.ts`. */
const LITERAL = "--literal-pathspecs";
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];

/** Why a branch name is not acceptable, or null. `git check-ref-format --branch` decides, after a few refusals of
 * our own: an option-looking name, `@{...}` shorthands it would expand, and HEAD. */
async function invalidBranchName(exec, cwd, name) {
    if (!name?.trim()) return "Give the branch a name.";
    if (name.startsWith("-") || name.startsWith("+") || name.includes("@{") || name === "HEAD")
        return `"${name}" is not a valid branch name.`;
    const r = await git(exec, cwd)(["check-ref-format", "--branch", name]);
    if (r.code !== 0 || r.stdout.trim() !== name) return `"${name}" is not a valid branch name.`;
    return null;
}

/** The reason not to change branch now, or null: an agent working in the checkout, or uncommitted changes there. */
export async function switchRefusal(exec, checkout, busy) {
    if (busy?.length) {
        const who = busy[0];
        return `${who.name || "An agent"} is ${who.status} in ${who.cwd}: wait until it stops before changing branch.`;
    }
    const st = await git(exec, checkout)([...READ, "status", "--porcelain"]);
    if (st.code !== 0) return `Cannot read the checkout's status: ${firstLine(st)}`;
    const n = st.stdout.split("\n").filter(Boolean).length;
    if (n) return `${plural(n, "file")} with uncommitted changes here: commit or discard them before changing branch.`;
    return null;
}

/** The branches a checkout can switch to: local ones (the current one marked, ones checked out in another worktree
 * marked with that worktree's folder), then origin's branches that have no local branch. */
export async function listBranches(exec, checkout) {
    const run = git(exec, checkout);
    const top = await run(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) return { ok: false, message: firstLine(top), branches: [] };
    const here = top.stdout.trim();
    const head = await run(["symbolic-ref", "-q", "--short", "HEAD"]);
    const current = head.code === 0 ? head.stdout.trim() : null;
    const refs = await run([
        "for-each-ref",
        "--format=%(refname)%09%(worktreepath)",
        "refs/heads",
        "refs/remotes/origin",
    ]);
    if (refs.code !== 0) return { ok: false, message: firstLine(refs), branches: [] };
    const local = [],
        remote = [];
    for (const line of refs.stdout.split("\n").filter(Boolean)) {
        const [ref, worktree = ""] = line.split("\t");
        if (ref.startsWith("refs/heads/")) {
            const name = ref.slice(11);
            const elsewhere = worktree && worktree !== here ? worktree.split("/").pop() : null;
            local.push({
                name,
                remote: false,
                current: name === current,
                inUse: elsewhere,
            });
        } else {
            const name = ref.slice("refs/remotes/origin/".length);
            if (name !== "HEAD") remote.push(name);
        }
    }
    const names = new Set(local.map((b) => b.name));
    local.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
    const branches = [
        ...local,
        ...remote
            .filter((n) => !names.has(n))
            .sort()
            .map((name) => ({ name, remote: true, current: false, inUse: null })),
    ];
    return { ok: true, message: "", current, branches };
}

/** A path on a Windows machine (C:\ or C:/). There Herdr has no sh, so what the scripts here do runs as git commands of
 * its own, side by side: Git for Windows' sh would run each through its POSIX layer, seconds for a refresh. */
export const isWindowsPath = (path) => /^[A-Za-z]:[\\/]/.test(path ?? "");

const shells = new Map();
/** Git for Windows' own sh, for what needs a shell on Windows: a network command's no-prompt environment and timeout,
 * and listing a folder Herdr's file reads cannot. It is <git>/bin/sh.exe, two folders above `git --exec-path`
 * (<git>/mingw64/libexec/git-core), else <git>/usr/bin/sh.exe (MinGit has only that one): the first that starts. "sh"
 * when neither does. Only a shell that started is kept for the machine; a look that found none is made again next time. */
export function gitShell(exec, on = null) {
    const key = on ?? "";
    if (!shells.has(key)) {
        const found = findGitShell(exec, on);
        shells.set(key, found);
        found.then((shell) => shell === "sh" && shells.get(key) === found && shells.delete(key));
    }
    return shells.get(key);
}

async function findGitShell(exec, on) {
    const starts = (cmd, args) =>
        Promise.resolve()
            .then(() => exec(cmd, args, { on }))
            .then(
                (r) => (r?.code === 0 ? r : null),
                () => null,
            );
    const said = await starts("git", ["--exec-path"]);
    const execPath = said ? String(said.stdout).trim().replace(/\\/g, "/") : "";
    const gitRoot = execPath.replace(/\/(mingw64|mingw32|clangarm64)\/libexec\/git-core\/?$/, "");
    if (!gitRoot || gitRoot === execPath) return "sh";
    for (const shell of [`${gitRoot}/bin/sh.exe`, `${gitRoot}/usr/bin/sh.exe`])
        if (await starts(shell, ["-c", "exit 0"])) return shell;
    return "sh";
}

/** `sh -c script sh args...` for Git for Windows' sh, which reads its own command line: there it splits an argument at a
 * newline, and expands quotes, braces and wildcards in one with no space (Herdr quotes only an argument with a space).
 * So the arguments go inside the script, set as bash's $'...' words with every byte but a letter or digit in octal. */
export function gitShellArgs(script, args) {
    const word = (value) =>
        `$'${encodeURIComponent(String(value)).replace(/%([0-9A-F]{2})|[^A-Za-z0-9]/g, (c, hex) =>
            `\\${(hex ? parseInt(hex, 16) : c.charCodeAt(0)).toString(8).padStart(3, "0")}`,
        )}'`;
    return ["-c", `set -- ${args.map(word).join(" ")}\n${script}`];
}

/** One exec for everything the picker and a switch need: top, current, refs, origin HEAD, main/master, dirty count. */
export const BRANCH_SCRIPT = `root=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || { printf '@@error\\n'; exit 0; }
printf '@@top %s\\n' "$root"
printf '@@current %s\\n' "$(git -C "$1" symbolic-ref -q --short HEAD 2>/dev/null)"
git -C "$1" for-each-ref --format='%(refname)%09%(worktreepath)' refs/heads refs/remotes/origin 2>/dev/null | while IFS= read -r line; do printf '@@ref %s\\n' "$line"; done
printf '@@originhead %s\\n' "$(git -C "$1" symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null)"
git -C "$1" show-ref --verify -q refs/remotes/origin/main && printf '@@has-main\\n'
git -C "$1" show-ref --verify -q refs/remotes/origin/master && printf '@@has-master\\n'
status_out=$(git -C "$1" --no-optional-locks -c core.fsmonitor=false status --porcelain 2>/dev/null)
status_code=$?
printf '@@dirty %s\\n' "$(printf '%s\\n' "$status_out" | awk 'NF { n++ } END { print n + 0 }')"
[ "$status_code" -eq 0 ] || printf '@@status-error\\n'
if [ -n "\${2-}" ]; then
  checked=$(git -C "$1" check-ref-format --branch "$2" 2>/dev/null)
  checked_code=$?
  printf '@@checked-name %s\\n' "$checked"
  [ "$checked_code" -eq 0 ] && [ "$checked" = "$2" ] && printf '@@valid-name\\n' || printf '@@invalid-name\\n'
fi`;

/** The one-exec read as one state object, including the list `listBranches` used to build. */
export function parseBranchState(stdout) {
    const lines = stdout.split("\n").filter(Boolean);
    const one = (key) => lines.find((line) => line.startsWith(`@@${key} `))?.slice(key.length + 3) ?? "";
    const top = one("top");
    const current = one("current") || null;
    const local = [],
        remote = [];
    for (const line of lines.filter((line) => line.startsWith("@@ref "))) {
        const [ref, worktree = ""] = line.slice(6).split("\t");
        if (ref.startsWith("refs/heads/")) {
            const name = ref.slice(11);
            local.push({
                name,
                remote: false,
                current: name === current,
                inUse: worktree && worktree !== top ? worktree.split("/").pop() : null,
            });
        } else if (ref.startsWith("refs/remotes/origin/") && ref !== "refs/remotes/origin/HEAD") {
            remote.push(ref.slice("refs/remotes/origin/".length));
        }
    }
    const names = new Set(local.map((b) => b.name));
    local.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
    return {
        ok: Boolean(top),
        top,
        current,
        originHead: one("originhead"),
        hasMain: lines.includes("@@has-main"),
        hasMaster: lines.includes("@@has-master"),
        dirty: Number(one("dirty")) || 0,
        statusError: lines.includes("@@status-error"),
        checkedName: one("checked-name"),
        validName: lines.includes("@@valid-name"),
        invalidName: lines.includes("@@invalid-name"),
        branches: [
            ...local,
            ...remote
                .filter((name) => !names.has(name))
                .sort()
                .map((name) => ({ name, remote: true, current: false, inUse: null })),
        ],
    };
}

/** BRANCH_SCRIPT's output from its git commands run side by side, for Windows. */
async function branchStateHere(exec, checkout, branch) {
    const run = git(exec, checkout);
    const [top, current, refs, originHead, status, checked] = await Promise.all([
        run(["rev-parse", "--show-toplevel"]),
        run(["symbolic-ref", "-q", "--short", "HEAD"]),
        run(["for-each-ref", "--format=%(refname)%09%(worktreepath)", "refs/heads", "refs/remotes/origin"]),
        run(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]),
        run([...READ, "status", "--porcelain"]),
        branch === undefined ? null : run(["check-ref-format", "--branch", branch]),
    ]);
    if (top.code !== 0) return { code: 0, stdout: "@@error\n", stderr: "" };
    const said = (r) => r.stdout.replace(/\n+$/, "");
    const refLines = refs.code === 0 ? said(refs).split("\n").filter(Boolean) : [];
    const has = (ref) => refLines.some((line) => line.split("\t")[0] === ref);
    const lines = [
        `@@top ${said(top)}`,
        `@@current ${current.code === 0 ? said(current) : ""}`,
        ...refLines.map((line) => `@@ref ${line}`),
        `@@originhead ${originHead.code === 0 ? said(originHead) : ""}`,
        has("refs/remotes/origin/main") && "@@has-main",
        has("refs/remotes/origin/master") && "@@has-master",
        `@@dirty ${status.code === 0 ? status.stdout.split("\n").filter((line) => line.trim()).length : 0}`,
        status.code !== 0 && "@@status-error",
        checked && `@@checked-name ${checked.code === 0 ? said(checked) : ""}`,
        checked && (checked.code === 0 && said(checked) === branch ? "@@valid-name" : "@@invalid-name"),
    ];
    return { code: 0, stdout: `${lines.filter(Boolean).join("\n")}\n`, stderr: "" };
}

/** The picker's whole open read, one exec (on Windows, its git commands side by side). */
export async function readBranchState(exec, checkout, branch) {
    const args =
        branch === undefined ? ["-c", BRANCH_SCRIPT, "sh", checkout] : ["-c", BRANCH_SCRIPT, "sh", checkout, branch];
    const r = isWindowsPath(checkout)
        ? await branchStateHere(exec, checkout, branch)
        : await exec("sh", args, { cwd: checkout });
    if (r.code !== 0) return { ok: false, message: firstLine(r), branches: [] };
    const state = parseBranchState(r.stdout ?? "");
    if (!state.ok) return { ok: false, message: "Not a git checkout.", branches: [] };
    return { ok: true, ...state, message: "" };
}

/** The base branch from the one-exec state: config, origin HEAD, origin main, origin master, main, master. */
export function baseFromState(state, config = {}) {
    if (config.baseBranch) return config.baseBranch;
    if (state.originHead?.startsWith("origin/")) return state.originHead.slice(7);
    if (state.hasMain) return "main";
    if (state.hasMaster) return "master";
    return "main";
}

/** Name refusals that need no git call. */
export function branchNameRefusal(name) {
    if (!String(name ?? "").trim()) return "Give the branch a name.";
    if (name.startsWith("-") || name.startsWith("+") || name.includes("@{") || name === "HEAD")
        return `"${name}" is not a valid branch name.`;
    return null;
}

/** One switch precheck: the branch list, name validity and dirty state from one exec. */
export async function readSwitchState(exec, checkout, branch) {
    const bad = branchNameRefusal(branch);
    if (bad) return { ok: false, message: bad, branches: [] };
    const state = await readBranchState(exec, checkout, branch);
    if (!state.ok) return state;
    if (state.statusError)
        return { ...state, ok: false, message: "Cannot read the checkout's status: git status failed." };
    if (state.invalidName) return { ...state, ok: false, message: `"${branch}" is not a valid branch name.` };
    const target = state.branches.find((b) => b.name === branch);
    if (!target) return { ...state, ok: false, message: `No branch ${branch} here or on origin.` };
    if (target.current) return { ...state, ok: false, message: `Already on ${branch}.` };
    if (target.inUse)
        return { ...state, ok: false, message: `${branch} is checked out in ${target.inUse}; switch there instead.` };
    if (state.dirty)
        return {
            ...state,
            ok: false,
            message: `${state.dirty} file${state.dirty === 1 ? "" : "s"} with uncommitted changes here: commit or discard them before changing branch.`,
        };
    return { ...state, ok: true, target, message: "" };
}

/** The quick-pick ranking: exact name, then prefix, then the last path segment's prefix, then any substring. */
function rankBranch(name, query) {
    const lower = name.toLowerCase();
    if (lower === query) return 0;
    if (lower.startsWith(query)) return 1;
    const last = lower.slice(lower.lastIndexOf("/") + 1);
    if (last.startsWith(query)) return 2;
    if (lower.includes(query)) return 3;
    return 4;
}

/** Filter and rank branches; within a tier the list order is kept, with local branches before origin-only ones. */
export function filterBranches(branches, text) {
    const query = text.trim().toLowerCase();
    if (query === "") return branches;
    return branches
        .map((branch, index) => ({ branch, index, rank: rankBranch(branch.name, query) }))
        .filter((row) => row.rank < 4)
        .sort(
            (a, b) =>
                Number(Boolean(a.branch.remote)) - Number(Boolean(b.branch.remote)) ||
                a.rank - b.rank ||
                a.index - b.index,
        )
        .map((row) => row.branch);
}

/** What the picker draws: only local branches before the person types; all ranked matches once text is present. */
export const PICKER_ROW_CAP = 50;

/** The rows the picker draws: visible/ranked branches, capped so 1,000 matches do not build 1,000 elements. */
export function cappedBranches(branches, text, cap = PICKER_ROW_CAP) {
    return visibleBranches(branches, text).slice(0, cap);
}

export function visibleBranches(branches, text) {
    const query = text.trim();
    if (query === "") return branches.filter((branch) => !branch.remote);
    return filterBranches(branches, text);
}

/** How many origin-only branches the empty picker is hiding. */
export const hiddenOriginCount = (branches, text) =>
    text.trim() === "" ? branches.filter((branch) => branch.remote).length : 0;

/** A stable key for a branch row: a local and an origin-only branch can share a name. */
export const branchKey = (branch) => `${branch.remote ? "r" : "l"}:${branch.name}`;

/** Rows Enter/↑/↓ can choose: not the current branch, and not one checked out in another worktree. */
const pickableBranches = (branches) => branches.filter((branch) => !branch.current && !branch.inUse);

/** The active key for a filter: the best pickable row, or null. */
export function defaultActive(branches, text) {
    const first = pickableBranches(visibleBranches(branches, text))[0];
    return first ? branchKey(first) : null;
}

/** Move the active key by `delta`, clamped at the ends. An inactive/unknown key starts at the nearest end. */
export function moveActive(branches, text, active, delta) {
    const rows = pickableBranches(visibleBranches(branches, text));
    if (rows.length === 0) return null;
    const at = rows.findIndex((branch) => branchKey(branch) === active);
    const next = at < 0 ? (delta > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + delta));
    return branchKey(rows[next]);
}

/** `git switch <branch>`, or `git switch --track origin/<branch>` for a branch only origin has. Refused (no switch run)
 * when an agent is busy there, when there are uncommitted changes, or when another worktree has the branch. */
export async function switchBranch(exec, { checkout, branch, busy = [] }) {
    if (busy?.length) {
        const who = busy[0];
        return {
            ok: false,
            message: `${who.name || "An agent"} is ${who.status} in ${who.cwd}: wait until it stops before changing branch.`,
        };
    }
    const state = await readSwitchState(exec, checkout, branch);
    if (!state.ok) return { ok: false, message: state.message };
    const target = state.target;
    const args = target.remote ? ["switch", "--track", `origin/${branch}`] : ["switch", branch];
    const r = await slowGit(exec, checkout)(args);
    if (r.code === 124) return { ok: false, message: tookTooLong("The switch") };
    if (r.code !== 0) return { ok: false, message: firstLine(r) };
    return {
        ok: true,
        message: `Switched to ${branch}${target.remote ? `, tracking origin/${branch}` : ""}.`,
    };
}

/** The base for a new branch: config `baseBranch`, else origin's HEAD branch, else origin's main or master, else main. */
export async function defaultBase(exec, checkout, config = DEFAULTS) {
    if (config.baseBranch) return config.baseBranch;
    const run = git(exec, checkout);
    const head = await run(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
    if (head.code === 0 && head.stdout.trim().startsWith("origin/")) return head.stdout.trim().slice(7);
    for (const name of ["main", "master"]) {
        if ((await run(["show-ref", "--verify", "-q", `refs/remotes/origin/${name}`])).code === 0) return name;
    }
    return "main";
}

/** `git fetch origin <base>` (a network command: no prompt, and `timeout`), then `git switch --no-track -c <name>
 * origin/<base>`. The same refusals as a switch, and a name git would not accept, a branch that exists already, or a base
 * origin does not have. --no-track keeps the new branch from pushing to the base by mistake: it gets its own upstream on
 * its first push. */
export async function newBranch(exec, { checkout, name, base, busy = [], env, timeout = NETWORK_TIMEOUT }) {
    const refused = await switchRefusal(exec, checkout, busy);
    if (refused) return { ok: false, message: refused };
    const bad = await invalidBranchName(exec, checkout, name);
    if (bad) return { ok: false, message: bad };
    const from = (base ?? "").replace(/^origin\//, "");
    if (await invalidBranchName(exec, checkout, from)) return { ok: false, message: `"${base}" is not a valid base.` };
    const run = git(exec, checkout);
    if ((await run(["show-ref", "--verify", "-q", `refs/heads/${name}`])).code === 0)
        return {
            ok: false,
            message: `A branch ${name} exists already; pick it from the list.`,
        };
    const fetched = await git(exec, checkout, networkOptions({ env, timeout }))(["fetch", "origin", from]);
    if (fetched.code !== 0)
        return {
            ok: false,
            message:
                fetched.code === 124
                    ? timeoutMessage(timeout, `Fetching origin/${from}`)
                    : `git fetch origin ${from} failed: ${firstLine(fetched)}`,
        };
    if ((await run(["show-ref", "--verify", "-q", `refs/remotes/origin/${from}`])).code !== 0)
        return { ok: false, message: `origin has no branch ${from}.` };
    const r = await slowGit(exec, checkout)(["switch", "--no-track", "-c", name, `origin/${from}`]);
    if (r.code === 124) return { ok: false, message: tookTooLong("The switch") };
    if (r.code !== 0) return { ok: false, message: firstLine(r) };
    return {
        ok: true,
        message: `Created ${name} from origin/${from} and switched to it.`,
    };
}

const unborn = async (run) => (await run(["rev-parse", "--verify", "-q", "HEAD"])).code !== 0;

/** Paths one git command takes at a time: a Windows command line holds about 32,000 characters. */
const PATHS_PER_RUN = 100;

/** Every path the status lists now, with no cap: `{ ok, message, entries: [{ xy, path }] }`, a new folder as one "dir/"
 *  entry, as the panel lists it. */
async function statusNow(run) {
    const st = await run([...READ, "status", "--porcelain=v1", "-z", "--no-renames"]);
    if (st.code !== 0) return { ok: false, message: firstLine(st), entries: [] };
    const entries = st.stdout
        .split("\0")
        .filter(Boolean)
        .map((entry) => ({ xy: entry.slice(0, 2), path: entry.slice(3) }));
    return { ok: true, message: "", entries };
}

/** One git command over many paths, PATHS_PER_RUN at a time. A part git refuses runs again path by path, so each refusal
 *  names its own file: `[{ path, reason }]`, the paths that failed. */
async function eachPath(run, args, paths) {
    const failed = [];
    for (let at = 0; at < paths.length; at += PATHS_PER_RUN) {
        const part = paths.slice(at, at + PATHS_PER_RUN);
        const r = await run([...args, "--", ...part]);
        if (r.code === 0) continue;
        if (part.length === 1) failed.push({ path: part[0], reason: reasonSentence(r) });
        else
            for (const path of part) {
                const one = await run([...args, "--", path]);
                if (one.code !== 0) failed.push({ path, reason: reasonSentence(one) });
            }
    }
    return failed;
}

/** Up to three names, then how many more. */
export const listed = (names) =>
    names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");

/** The files among `files` that still hold a conflict marker: a line starting <<<<<<< or >>>>>>>. A file git cannot
 *  read counts as holding one, so nothing is marked resolved unseen. */
export async function conflictMarkers(exec, { checkout, files }) {
    const run = git(exec, checkout),
        marked = [];
    for (let at = 0; at < files.length; at += PATHS_PER_RUN) {
        const part = files.slice(at, at + PATHS_PER_RUN);
        const r = await run([
            LITERAL,
            "grep",
            "--no-index",
            "-l",
            "-z",
            "-I",
            "-E",
            "-e",
            "^(<<<<<<<|>>>>>>>)( |$)",
            "--",
            ...part,
        ]);
        marked.push(...(r.code > 1 ? part : r.stdout.split("\0").filter(Boolean)));
    }
    return marked;
}

/** `git add -- <file>`. */
export async function stageFile(exec, { checkout, file }) {
    const r = await git(exec, checkout)([LITERAL, "add", "--", file]);
    return r.code === 0 ? { ok: true, message: `Staged ${file}.` } : { ok: false, message: firstLine(r) };
}

/** `git add -A -- <file>` on a conflicted file: marks it resolved as the file is now (where a side deleted it, the
 *  removal), which the next commit takes. Refused when it is no longer in conflict. The panel asks first while the file
 *  still holds conflict markers (conflictMarkers). */
export async function markResolved(exec, { checkout, file }) {
    const run = git(exec, checkout);
    const st = await run([...READ, LITERAL, "status", "--porcelain=v1", "-z", "--no-renames", "--", file]);
    if (st.code !== 0) return { ok: false, message: firstLine(st) };
    if (!st.stdout.split("\0").some((entry) => entry.slice(3) === file && isConflict(entry.slice(0, 2))))
        return { ok: false, message: `${file} is no longer in conflict; look again.` };
    const r = await run([LITERAL, "add", "-A", "--", file]);
    return r.code === 0 ? { ok: true, message: `Marked ${file} resolved.` } : { ok: false, message: firstLine(r) };
}

/** `git restore --staged -- <file>`; before the first commit (no HEAD to restore from), `git rm --cached -- <file>`,
 * as git's own hint says. Either way the file on disk is left as it is. */
export async function unstageFile(exec, { checkout, file }) {
    const run = git(exec, checkout);
    const args = (await unborn(run))
        ? [LITERAL, "rm", "--cached", "-q", "--", file]
        : [LITERAL, "restore", "--staged", "--", file];
    const r = await run(args);
    return r.code === 0 ? { ok: true, message: `Unstaged ${file}.` } : { ok: false, message: firstLine(r) };
}

/** `git add -A`: every change of the checkout, a conflict included (which marks it resolved), except a conflict whose
 *  file still holds conflict markers. Those stay in conflict, and the result names them: `notice` says to show it even
 *  where a stage is otherwise quiet. */
export async function stageAll(exec, { checkout }) {
    const run = git(exec, checkout);
    const now = await statusNow(run);
    if (!now.ok) return now;
    const conflicts = now.entries.filter((entry) => isConflict(entry.xy)).map((entry) => entry.path);
    const marked = conflicts.length ? await conflictMarkers(exec, { checkout, files: conflicts }) : [];
    if (!marked.length) {
        const r = await run(["add", "-A"]);
        return r.code === 0 ? { ok: true, message: "Staged every change." } : { ok: false, message: firstLine(r) };
    }
    const keep = new Set(marked);
    const paths = now.entries
        .filter((entry) => !keep.has(entry.path) && (entry.xy[1] !== " " || isConflict(entry.xy)))
        .map((entry) => entry.path);
    const [failed] = await eachPath(run, [LITERAL, "add", "-A"], paths);
    if (failed) return { ok: false, message: `${failed.path}: ${failed.reason}.` };
    return {
        ok: true,
        notice: true,
        message: `Staged every change except ${listed(marked)}: ${marked.length === 1 ? "it still holds" : "they still hold"} conflict markers.`,
    };
}

/** `git restore --staged` on every staged file (before the first commit, `git rm --cached`); files on disk stay as they
 *  are. A conflict stays a conflict: restoring it would drop the conflict, and the next commit would finish the merge
 *  without the other side. */
export async function unstageAll(exec, { checkout }) {
    const run = git(exec, checkout);
    const now = await statusNow(run);
    if (!now.ok) return now;
    const staged = now.entries
        .filter((entry) => entry.xy[0] !== " " && entry.xy !== "??" && !isConflict(entry.xy))
        .map((entry) => entry.path);
    if (!staged.length) return { ok: true, message: "Nothing is staged." };
    const args = (await unborn(run)) ? [LITERAL, "rm", "--cached", "-q"] : [LITERAL, "restore", "--staged"];
    const [failed] = await eachPath(run, args, staged);
    return failed
        ? { ok: false, message: `${failed.path}: ${failed.reason}.` }
        : { ok: true, message: "Unstaged everything." };
}

/** A staged addition with further edits can be restored from the index like any tracked file. */
export const discardKind = (xy) => (xy === "??" ? "delete" : "restore");

/** Discards one file's unstaged changes, after reading its status again. Tracked: `git restore --worktree -- <file>`.
 * Untracked: `git clean -f -- <file>`, never -d or -x. Refused for a folder, for a conflict, for a path that is not one
 * changed file, and when the file is no longer what the confirm said (`expect`: "delete" or "restore"). Discard all is
 * discardChanges. */
export async function discardFile(exec, { checkout, file, expect }) {
    if (!file || file.endsWith("/"))
        return {
            ok: false,
            message: `${file || "That"} is a folder; discard its files one by one.`,
        };
    const run = git(exec, checkout);
    const st = await run([...READ, LITERAL, "status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--", file]);
    if (st.code !== 0) return { ok: false, message: firstLine(st) };
    const entries = st.stdout.split("\0").filter(Boolean);
    const entry = entries.find((e) => e.slice(3) === file);
    if (!entry || entries.length !== 1)
        return {
            ok: false,
            message: entries.length ? `${file} is not a single file.` : `${file} has no changes.`,
        };
    if (isConflict(entry.slice(0, 2)))
        return { ok: false, message: `${file} is in a merge conflict: resolve it, or abort the merge in a terminal.` };
    const kind = discardKind(entry.slice(0, 2));
    if (entry[1] === " " || (expect && kind !== expect))
        return {
            ok: false,
            message: `${file} changed since; look again before discarding.`,
        };
    if (entry.startsWith("??")) {
        const r = await run([LITERAL, "clean", "-f", "--", file]);
        return r.code === 0 ? { ok: true, message: `Deleted ${file}.` } : { ok: false, message: firstLine(r) };
    }
    const r = await run([LITERAL, "restore", "--worktree", "--", file]);
    if (r.code !== 0) return { ok: false, message: firstLine(r) };
    return {
        ok: true,
        message: kind === "delete" ? `Deleted ${file}.` : `Discarded the changes to ${file}.`,
    };
}

/** Intersect the displayed CHANGES rows with current status. For revalidation, read all paths. `revert`, the
 *  tracked files whose unstaged changes go (back to what is staged, else to the last commit); `remove`, the new files
 *  deleted from disk; `folders`, the new folders it leaves, as a single discard does. Staged changes and conflicts are
 *  not CHANGES, and stay. */
export async function changesToDiscard(exec, { checkout, listed }) {
    const now = await statusNow(git(exec, checkout));
    if (!now.ok) return now;
    const plan = { ok: true, message: "", revert: [], remove: [], folders: [] };
    for (const { xy, path } of now.entries) {
        if (listed && listed.get(path) !== xy) continue;
        if (xy === "??") (path.endsWith("/") ? plan.folders : plan.remove).push(path);
        else if (xy[1] !== " " && !isConflict(xy)) plan.revert.push(path);
    }
    return plan;
}

/** Discards what changesToDiscard listed for the confirm, after reading the status again: `git restore --worktree` for
 *  `revert` (the index stays, so a staged change survives) and `git clean -f` for `remove`, never -d or -x. A path
 *  that is no longer what the confirm said stays, and so does every folder; the result counts what went and names what
 *  did not. */
export async function discardChanges(exec, { checkout, revert = [], remove = [], folders = [] }) {
    const run = git(exec, checkout);
    const before = await changesToDiscard(exec, { checkout });
    if (!before.ok) return before;
    const failed = folders.map((path) => ({ path, reason: "it is a folder, which is left for you to delete" }));
    const still = (paths, now) => {
        const listed = new Set(now);
        for (const path of paths)
            if (!listed.has(path)) failed.push({ path, reason: "it changed since the confirm; look again" });
        return paths.filter((path) => listed.has(path));
    };
    const reverting = still(revert, before.revert),
        removing = still(remove, before.remove);
    const refused = [
        ...(await eachPath(run, [LITERAL, "restore", "--worktree"], reverting)),
        ...(await eachPath(run, [LITERAL, "clean", "-f"], removing)),
    ];
    failed.push(...refused);
    // git clean only warns about a file it could not delete (one open in another program, on Windows): a path the status
    // still lists did not go, whatever git said.
    const after = await changesToDiscard(exec, { checkout }),
        tried = new Set([...reverting, ...removing]),
        named = new Set(refused.map((f) => f.path));
    for (const path of after.ok ? [...after.revert, ...after.remove] : [])
        if (tried.has(path) && !named.has(path)) failed.push({ path, reason: "git left it as it was" });
    const total = revert.length + remove.length + folders.length,
        done = total - failed.length;
    if (!failed.length) return { ok: true, message: `Discarded ${plural(done, "file")}.` };
    const [first] = failed;
    return {
        ok: false,
        message:
            failed.length === 1
                ? `Discarded ${done} of ${total}; ${first.path} could not be discarded: ${first.reason}.`
                : `Discarded ${done} of ${total}; ${failed.length} could not be, ${first.path} among them: ${first.reason}.`,
    };
}

/** `git commit -m <message>`: the staged files only, with the hooks, for up to LOCAL_TIMEOUT. Refused with an empty
 * message or nothing staged. Says the new commit's short hash, or git's first line of error. */
export async function commit(exec, { checkout, message }) {
    if (!message?.trim()) return { ok: false, message: "Write a commit message first." };
    const run = git(exec, checkout);
    if ((await run(["diff", "--cached", "--quiet"])).code === 0)
        return {
            ok: false,
            message: "Nothing is staged: tick the files to commit first.",
        };
    const r = await slowGit(exec, checkout)(["commit", "-m", message]);
    if (r.code === 124) return { ok: false, message: tookTooLong("The commit") };
    if (r.code !== 0) return { ok: false, message: firstLine(r) };
    const hash = await run(["rev-parse", "--short", "HEAD"]);
    return {
        ok: true,
        message: `Committed ${hash.stdout.trim()}.`,
        hash: hash.stdout.trim(),
    };
}

// ---- Network actions: fetch, pull, push, publish ----
// The same shape as the others, with `{ cwd, env?, timeout? }`: no prompt (git fails instead of asking for a password or
// a host key), and a command still running after the timeout is stopped and reported. None of them forces anything: a
// push git refuses to fast-forward is git's own answer, and a pull that cannot fast-forward says so and suggests a
// terminal. Each checks the same refusals as a switch first (an agent working there, a detached HEAD) and reads the
// branch and its push target again just before the command, never trusting what the panel showed.

/** How long a network command may run, unless config.json says otherwise. */
export const NETWORK_TIMEOUT = 60000;
/** What a network command needs so it never waits for an answer. */
const NETWORK_ENV = { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };

/** The environment of a network command: no terminal prompt, and whatever the caller knows of the person's own (a
 * GIT_SSH_COMMAND here wins). The shell wrapper adds the BatchMode ssh command only when the machine has neither one. */
export const networkEnv = (existing = {}) => ({ ...NETWORK_ENV, ...(existing ?? {}) });

/** The exec a network action calls: the shell wrapper and Herdr's outer timeout come from the same budget. On Windows
 * the wrapper runs in Git's own sh: a network command waits on the network longer than that sh takes to start. A
 * command with no environment of its own (every local one) runs as it is, under its own timeout when it has one. */
export function networkExec(exec, on) {
    return async (cmd, args, options = {}) => {
        if (!options.env)
            return exec(cmd, args, options.timeout ? { cwd: options.cwd, on, timeout: options.timeout } : { cwd: options.cwd, on });
        const budget = execBudget(options.timeout),
            script = wrapperScript(options.env, options.timeout);
        const [shell, words] = isWindowsPath(options.cwd)
            ? [await gitShell(exec, on), gitShellArgs(script, [cmd, ...args])]
            : ["sh", ["-c", script, "sh", cmd, ...args]];
        return exec(shell, words, { cwd: options.cwd, on, timeout: budget.herdrTimeoutMs });
    };
}

/** What a stopped command says: never git's bare exit code. */
export const timeoutMessage = (timeout = NETWORK_TIMEOUT, what = "Command") =>
    friendlyError({ code: 124, seconds: execBudget(timeout).shellSeconds }, { what });

/** `value` as one POSIX shell word. */
export function shQuote(value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * The `sh -c` script that runs a command the way a network command needs it:
 * - the variables passed in, quoted;
 * - `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` only when the machine has no GIT_SSH_COMMAND and the repository has no
 *   `core.sshCommand`, so the person's own ssh setup is never replaced;
 * - the command under `timeout` or `gtimeout` when the machine has one (/usr/bin/timeout first: in Git for Windows' sh,
 *   a PATH with System32 ahead of /usr/bin finds Windows' timeout.exe, which only waits for a key), else under a
 *   watchdog — a background `sleep`, a flag file in the temp folder, then `kill` of the command and its children —
 *   that stops it and exits 124, so a machine without either (macOS) still cannot hang the panel.
 * The command and its arguments arrive as `$@` (`sh -c SCRIPT sh <cmd> <args...>`, or set at its top for Git for Windows'
 * sh: gitShellArgs), so nothing is re-quoted.
 */
export function wrapperScript(env, timeout = NETWORK_TIMEOUT) {
    const lines = [];
    for (const [key, value] of Object.entries(env ?? {}))
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) lines.push(`export ${key}=${shQuote(value)}`);
    lines.push(
        `if [ -z "\${GIT_SSH_COMMAND+set}" ] && [ -z "\${GIT_SSH+set}" ] && ! git config --get core.sshCommand >/dev/null 2>&1; then export GIT_SSH_COMMAND=${shQuote("ssh -o BatchMode=yes")}; fi`,
    );
    const { shellSeconds: seconds } = execBudget(timeout);
    lines.push(
        `if [ -x /usr/bin/timeout ]; then exec /usr/bin/timeout ${seconds} "$@"; elif command -v timeout >/dev/null 2>&1; then exec timeout ${seconds} "$@"; elif command -v gtimeout >/dev/null 2>&1; then exec gtimeout ${seconds} "$@"; fi`,
    );
    lines.push(
        `flag=\${TMPDIR:-/tmp}/wheelhouse-git-timeout-$$`,
        `done=\${TMPDIR:-/tmp}/wheelhouse-git-done-$$`,
        'rm -f "$flag" "$done"',
        "start=$(date +%s 2>/dev/null || echo 0)",
        '"$@" & pid=$!',
        // The watchdog exits on its own once the command is done (the done file), so killing its sleep first cannot
        // race it into writing the timeout flag for a command that already succeeded.
        `( sleep ${seconds}; [ -e "$done" ] && exit; : > "$flag"; pkill -TERM -P "$pid" 2>/dev/null; kill -TERM "$pid" 2>/dev/null; sleep 1; pkill -KILL -P "$pid" 2>/dev/null; kill -KILL "$pid" 2>/dev/null ) >/dev/null 2>&1 & watchdog=$!`,
        'wait "$pid"; code=$?',
        ': > "$done"',
        'pkill -TERM -P "$watchdog" 2>/dev/null',
        'kill -TERM "$watchdog" 2>/dev/null',
        'pkill -KILL -P "$watchdog" 2>/dev/null',
        'wait "$watchdog" 2>/dev/null',
        'rm -f "$done"',
        "end=$(date +%s 2>/dev/null || echo 0)",
        `if [ -e "$flag" ] || { [ "$code" -ge 128 ] && [ $((end - start)) -ge ${seconds} ]; }; then rm -f "$flag" "$done"; exit 124; fi`,
        'rm -f "$flag" "$done"',
        'exit "$code"',
    );
    return lines.join("\n");
}

/** The options a network command runs with: the environment that never asks, and the timeout. */
const networkOptions = ({ env, timeout }) => ({ env: networkEnv(env), timeout: timeout ?? NETWORK_TIMEOUT });

/** A failed network command as one line: a timeout says so instead of exposing exit code 124. */
const networkFailure = (r, timeout, what) =>
    r.code === 124
        ? timeoutMessage(timeout, what.replace(/ failed$/, ""))
        : friendlyError({ ...r, cmd: "git" }, { what });

/** The reason not to touch a branch now, or null: an agent working or blocked in the checkout, or a detached HEAD. */
async function branchRefusal(exec, checkout, busy) {
    if (busy?.length) {
        const who = busy[0];
        return `${who.name || "An agent"} is ${who.status} in ${who.cwd}: wait until it stops.`;
    }
    const run = git(exec, checkout);
    if ((await run(["symbolic-ref", "-q", "--short", "HEAD"])).code !== 0)
        return "HEAD is detached here: switch to a branch first.";
    return null;
}

/** The branch checked out here, or null. */
async function branchOf(run) {
    const r = await run(["symbolic-ref", "-q", "--short", "HEAD"]);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** One git config value, or null. */
async function configOf(run, key) {
    const r = await run(["config", "--get", key]);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** The branch's upstream (`origin/feature/x`), or null. A configured upstream whose branch was deleted is null too. */
async function upstreamOf(run) {
    const r = await run(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** Commits this checkout has over its upstream and the other way round, or null when git cannot count them. */
async function aheadBehind(run, upstream) {
    const r = await run(["rev-list", "--left-right", "--count", `${upstream}...HEAD`]);
    if (r.code !== 0) return null;
    const [behind, ahead] = r.stdout.trim().split(/\s+/).map(Number);
    return { ahead: ahead || 0, behind: behind || 0 };
}

/**
 * Where a push of this checkout would go, by git's own settings rather than by the panel's guess: `branch.<b>.pushRemote`,
 * `remote.pushDefault`, `branch.<b>.remote` and `push.default`. `mode` is "push" when that destination is the branch
 * itself, so `git push <remote> HEAD:refs/heads/<branch>` is exactly that push; it is "publish" when git has no single
 * same-named destination (no upstream, `push.default` matching or nothing, an upstream under another name, an upstream
 * that is gone, or no such remote), with `reason` saying why. The panel never pushes a branch onto a differently named
 * one, and never pushes with `push.default=matching` (which would send branches the dialog did not list).
 */
export async function pushTarget(exec, { checkout, remote = "origin" }) {
    const run = git(exec, checkout);
    const branch = await branchOf(run);
    if (!branch) return { ok: false, message: "HEAD is detached here: switch to a branch first." };
    const [pushRemote, defaultRemote, trackingRemote, merge, pushDefault] = await Promise.all([
        configOf(run, `branch.${branch}.pushRemote`),
        configOf(run, "remote.pushDefault"),
        configOf(run, `branch.${branch}.remote`),
        configOf(run, `branch.${branch}.merge`),
        configOf(run, "push.default"),
    ]);
    const chosen = pushRemote || defaultRemote || trackingRemote || remote;
    const publishRemote = pushRemote || defaultRemote || remote;
    const mergeName = merge ? merge.replace(/^refs\/heads\//, "") : null;
    const kind = pushDefault || "simple";
    let targetBranch = null;
    let reason = null;
    if (kind === "matching" || kind === "nothing") {
        reason = `push.default is ${kind}: there is no single branch to push.`;
    } else if (kind === "current") {
        targetBranch = branch;
    } else if (kind === "upstream") {
        targetBranch = mergeName;
        if (!targetBranch) reason = "This branch has no upstream to push to.";
    } else {
        // simple, git's default: the upstream branch, and only while it has this branch's own name.
        targetBranch = mergeName === branch ? branch : null;
        if (!targetBranch)
            reason = mergeName
                ? `Its upstream is ${trackingRemote ?? chosen}/${mergeName}; publishing it as ${publishRemote}/${branch} instead.`
                : "This branch has no upstream to push to.";
    }
    if (targetBranch && mergeName && (await run(["rev-parse", "--verify", "-q", "@{upstream}"])).code !== 0) {
        // Configured, but its remote branch is gone: publish it again instead of recreating it silently here.
        reason = `${trackingRemote ?? chosen}/${mergeName} is gone.`;
        targetBranch = null;
    }
    if (targetBranch && (await run(["remote", "get-url", chosen])).code !== 0) {
        reason = `${chosen} is not a remote of this checkout.`;
        targetBranch = null;
    }
    // Publish where git would push (pushRemote, then remote.pushDefault, then the configured remote), under this
    // branch's own name: never onto another branch. A missing push remote falls back, and says so.
    let to = publishRemote;
    if ((await run(["remote", "get-url", publishRemote])).code !== 0) {
        if (publishRemote !== remote) reason = `${publishRemote} is not a remote of this checkout.`;
        to = remote;
    }
    const publish = {
        ok: true,
        branch,
        remote: to,
        target: `${to}/${branch}`,
        targetBranch: branch,
        mode: "publish",
        reason,
    };
    if (!targetBranch) return publish;
    if (targetBranch !== branch)
        return {
            ...publish,
            reason: `Its upstream is ${trackingRemote ?? chosen}/${targetBranch}; publishing it as ${to}/${branch} instead.`,
        };
    return {
        ok: true,
        branch,
        remote: chosen,
        target: `${chosen}/${branch}`,
        targetBranch: branch,
        mode: "push",
        reason: null,
    };
}

/** What changed since the dialog opened, or null. The dialog's snapshot is checked against git again, so a `git switch`
 * in a terminal cannot make it push something it did not show. */
function expectChange(expect, target) {
    if (!expect) return null;
    if (expect.branch !== target.branch)
        return `The branch changed since this confirm opened (${expect.branch} → ${target.branch}); look again.`;
    if (expect.target && (expect.mode !== target.mode || expect.target !== target.target))
        return `The push target changed since this confirm opened (${expect.target} → ${target.target}); look again.`;
    return null;
}

/** `git fetch --prune <remote>`: reads the remote and updates the remote-tracking branches. Allowed while an agent works
 * here: it changes no file and no branch. Reported are the branches that moved. */
export async function fetchRemote(exec, { checkout, remote = "origin", env, timeout = NETWORK_TIMEOUT }) {
    const run = git(exec, checkout);
    if ((await run(["remote", "get-url", remote])).code !== 0)
        return { ok: false, message: `This checkout has no remote ${remote}.` };
    const r = await git(exec, checkout, networkOptions({ env, timeout }))(["fetch", "--prune", remote]);
    if (r.code !== 0) return { ok: false, message: networkFailure(r, timeout, "Fetch failed") };
    const moved = `${r.stderr}\n${r.stdout}`.split("\n").filter((l) => /\s->\s|\s\[deleted\]/.test(l)).length;
    return {
        ok: true,
        message: moved ? `Fetched ${remote}: ${plural(moved, "branch")} moved.` : `Fetched ${remote}: nothing new.`,
    };
}

/** `git pull --ff-only`: the upstream's commits, only when they can be added on top. Refused while an agent works here,
 * on a detached HEAD, and without an upstream (a gone one included). A branch that has diverged is not merged: git's
 * message says why, and the result points at a terminal. */
export async function pullFastForward(exec, { checkout, busy = [], env, timeout = NETWORK_TIMEOUT }) {
    const refused = await branchRefusal(exec, checkout, busy);
    if (refused) return { ok: false, message: refused };
    const run = git(exec, checkout);
    const upstream = await upstreamOf(run);
    if (!upstream) return { ok: false, message: "This branch has no upstream: publish it before pulling." };
    const r = await git(exec, checkout, networkOptions({ env, timeout }))(["pull", "--ff-only"]);
    if (r.code !== 0) {
        const said = `${r.stderr}\n${r.stdout}`;
        if (/not possible to fast-forward|would be overwritten|would be overwritten by merge|diverg/i.test(said))
            return {
                ok: false,
                message: `${reasonSentence(r)}. It cannot fast-forward: merge in a terminal, then pull again.`,
            };
        return { ok: false, message: networkFailure(r, timeout, "Pull failed") };
    }
    if (/Already up to date/i.test(`${r.stdout}\n${r.stderr}`))
        return { ok: true, message: `Already up to date with ${upstream}.` };
    const head = await run(["rev-parse", "--short", "HEAD"]);
    return { ok: true, message: `Pulled ${upstream}: now at ${head.stdout.trim() || "HEAD"}.` };
}

/**
 * `git push <remote> HEAD:refs/heads/<branch>`: exactly the destination `pushTarget` names, never bare `git push` (which
 * follows `push.default`, `pushRemote` and `remote.pushDefault` and can send something else). Refused while an agent works
 * here, on a detached HEAD, when the destination is not the branch itself (publish instead), when the branch or target
 * changed since the dialog opened, and with nothing ahead. `requireAhead` false is for Sync, which pushes after its pull.
 */
export async function pushBranch(
    exec,
    { checkout, busy = [], env, timeout = NETWORK_TIMEOUT, remote = "origin", expect = null, requireAhead = true },
) {
    const refused = await branchRefusal(exec, checkout, busy);
    if (refused) return { ok: false, message: refused };
    const target = await pushTarget(exec, { checkout, remote });
    if (!target.ok) return { ok: false, message: target.message };
    const changed = expectChange(expect, target);
    if (changed) return { ok: false, message: changed };
    if (target.mode !== "push")
        return {
            ok: false,
            message: target.reason ?? "This branch has no push target: publish it instead.",
        };
    const run = git(exec, checkout);
    // The destination may not exist yet on a remote this clone has not fetched (a first push to a fork): git then decides
    // what is new, and there is nothing to compare. Everything below the branch's own upstream is still comparable.
    const counts = await aheadBehind(run, target.target);
    if (counts && counts.ahead === 0) {
        const message = `Nothing to push: ${target.target} has every commit already.`;
        return { ok: !requireAhead, message };
    }
    const r = await git(
        exec,
        checkout,
        networkOptions({ env, timeout }),
    )(["push", target.remote, `HEAD:refs/heads/${target.targetBranch}`]);
    if (r.code !== 0) return { ok: false, message: networkFailure(r, timeout, "Push failed") };
    if (/Everything up-to-date/i.test(`${r.stderr}\n${r.stdout}`))
        return { ok: true, message: `Already up to date with ${target.target}.` };
    if (!counts?.ahead) return { ok: true, message: `Pushed to ${target.target}.` };
    return { ok: true, message: `Pushed ${plural(counts.ahead, "commit")} to ${target.target}.` };
}

/** `git push -u <remote> HEAD`: publishes the branch under its own name and makes it track its new remote branch. The
 * way out of every "no safe push target" case: no upstream, a gone one, a different push branch, `push.default=matching`.
 * Refused while an agent works here, on a detached HEAD, with no commit, without that remote, and when the branch or
 * target changed since the dialog opened. */
export async function publishBranch(
    exec,
    { checkout, busy = [], env, remote = "origin", timeout = NETWORK_TIMEOUT, expect = null },
) {
    const refused = await branchRefusal(exec, checkout, busy);
    if (refused) return { ok: false, message: refused };
    const run = git(exec, checkout);
    const branch = await branchOf(run);
    if (!branch) return { ok: false, message: "HEAD is detached here: switch to a branch first." };
    if ((await run(["rev-parse", "--verify", "-q", "HEAD"])).code !== 0)
        return { ok: false, message: "The branch has no commit yet: commit something first." };
    const target = await pushTarget(exec, { checkout, remote });
    if (!target.ok) return target;
    if ((await run(["remote", "get-url", target.remote])).code !== 0)
        return { ok: false, message: `This checkout has no remote ${target.remote}.` };
    const changed = expectChange(expect, target);
    if (changed) return { ok: false, message: changed };
    if (target.mode === "push")
        return { ok: false, message: `This branch already pushes to ${target.target}: push it instead.` };
    const r = await git(exec, checkout, networkOptions({ env, timeout }))(["push", "-u", target.remote, "HEAD"]);
    if (r.code !== 0) return { ok: false, message: networkFailure(r, timeout, "Publish failed") };
    return { ok: true, message: `Published ${branch} to ${target.target}; it tracks it now.` };
}

/** The state of a branch that has diverged from its upstream, or null: `git pull --ff-only` cannot help there. */
export const divergedText = (repo) =>
    repo && repo.ahead > 0 && repo.behind > 0
        ? `diverged — ↑${repo.ahead} ↓${repo.behind}: rebase or merge in a terminal`
        : null;

/**
 * The network buttons a checkout's row shows, in order: "pull", "push" or "publish", "fetch". There is no Sync: it could
 * only appear when a branch is both ahead and behind, which is exactly where a fast-forward pull always fails. The caller
 * still disables Push with nothing ahead and Publish on a detached HEAD or before the first commit.
 */
export function rowActions({ hover = false, ahead = 0, behind = 0, publish = false }) {
    const actions = [];
    if (hover || behind) actions.push("pull");
    if (hover || publish || ahead) actions.push(publish ? "publish" : "push");
    if (hover) actions.push("fetch");
    return actions;
}

/**
 * The commits a push (or a first publish) would send, with the destination it would send them to, read locally:
 * `{ ok, branch, remote, target, targetBranch, mode, reason, base, commits: [{ hash, subject }], count, more }`, newest
 * first and at most `limit` of them. The base is the destination's remote branch when the clone has it; else the branch's
 * upstream (a first push to another remote); else the remote's default branch; else the whole branch. A detached HEAD is
 * refused.
 */
export async function commitsToPush(exec, { checkout, limit = 10, remote = "origin" }) {
    const target = await pushTarget(exec, { checkout, remote });
    if (!target.ok) return target;
    const run = git(exec, checkout);
    const exists = async (ref) => (await run(["rev-parse", "--verify", "-q", `refs/remotes/${ref}`])).code === 0;
    let base = target.target;
    if (!(await exists(base))) {
        const upstream = await upstreamOf(run);
        if (upstream && (await exists(upstream))) base = upstream;
        else base = (await exists(`${remote}/HEAD`)) ? `${remote}/HEAD` : null;
    }
    const range = base ? `${base}..HEAD` : "HEAD";
    const log = await run(["log", "-n", String(limit + 1), "--format=%h\x1f%s", range]);
    if (log.code !== 0) return { ok: false, message: firstLine(log) };
    const commits = log.stdout
        .split("\n")
        .filter(Boolean)
        .slice(0, limit)
        .map((line) => {
            const [hash, subject] = line.split("\x1f");
            return { hash, subject: subject ?? "" };
        });
    const counted = await run(["rev-list", "--count", range]);
    const count = Number(counted.stdout.trim() || 0);
    return {
        ...target,
        ok: true,
        message: "",
        base,
        commits,
        count,
        more: Math.max(0, count - commits.length),
    };
}

// ---- One action per checkout ----
// The panel and the push dialog are two copies of this mod, so an action's lock is shared state, keyed by the checkout
// (machine and path): a Pull from the panel cannot run while a Push from the dialog holds the same checkout, and a lock
// on one checkout never disables another.

/** Shared state: `{ "<machine>|<path>": { what, at } }`, what is running in each checkout now. */
export const RUNNING_KEY = "wheelhouse-git.running";
/** A lock older than this is stale: a mod that was reloaded mid-action cannot hold a checkout for ever. */
export const RUNNING_TTL = 15 * 60 * 1000;

/** The lock's key for one checkout. */
export const runningKey = (on, path) => `${on ?? ""}|${path}`;

/** The lock map without entries older than `ttl`; never mutates the map it is given. */
export function liveLocks(map, now = Date.now(), ttl = RUNNING_TTL) {
    const out = {};
    for (const [key, value] of Object.entries(map ?? {}))
        if (value && Number.isFinite(value.at) && now - value.at < ttl) out[key] = value;
    return out;
}

// Each takes one checkout's path or several: a network action holds every checkout of its repository (sameRepository).

/** What is running in this checkout (or the first of these) now, `{ what, at }`, or null. */
export function lockOf(map, on, paths, now = Date.now(), ttl = RUNNING_TTL) {
    const live = liveLocks(map, now, ttl);
    return [paths].flat().reduce((found, path) => found ?? live[runningKey(on, path)] ?? null, null);
}

/** The lock map with these checkouts' entries added, carrying the claim's token. */
export function withLock(map, on, paths, what, now = Date.now(), token = null) {
    const next = liveLocks(map, now);
    for (const path of [paths].flat()) next[runningKey(on, path)] = { what, at: now, token };
    return next;
}

/** The lock map without these checkouts' entries, each only while it is still the caller's claim: a null or wrong token
 * releases nothing, so a fetch-all or a reloaded copy cannot drop an action it does not own. */
export function withoutLock(map, on, paths, now = Date.now(), token = null) {
    const next = liveLocks(map, now);
    for (const path of [paths].flat()) {
        const key = runningKey(on, path);
        if (next[key] && token !== null && next[key].token === token) delete next[key];
    }
    return next;
}

/** Whether every one of these checkouts' locks belongs to this claim (used after claiming, before acting). */
export const holdsLock = (map, on, paths, token, now = Date.now()) =>
    [paths].flat().every((path) => {
        const entry = lockOf(map, on, path, now);
        return Boolean(entry) && entry.token === token;
    });

/** The checkouts of `repo`'s repository, `repo` first: it and the linked worktrees sharing its git folder. One fetch
 * serves them all, and moves what each of them tracks. */
export function sameRepository(repos, repo) {
    const others = repo.common ? (repos ?? []).filter((r) => r.path !== repo.path && r.common === repo.common) : [];
    return [repo.path, ...others.map((r) => r.path)];
}

/** Whether the panel should offer Publish on a checkout: no upstream, a gone one, or one under another branch's name. */
export const needsPublish = (repo) =>
    !repo?.upstream || Boolean(repo.gone) || !repo.upstream.endsWith(`/${repo.branch}`);

/** Whether an action may start: the rows must belong to the folder on screen, and the checkout must be free. */
export const canRun = (switching, lock) => !switching && !lock;

/** Whether the commit box puts its message above its buttons (a narrow panel) rather than beside them. */
export const commitRowStacked = (width) => width > 0 && width < 360;

/** The context key: the machine, folder and follow mode a read belongs to. */
export function contextKeyOf(loc) {
    return JSON.stringify([loc?.root ?? null, loc?.on ?? null, loc?.follow === true]);
}

/** What to draw for the shown context: last rows only when the landed read belongs to that same context. */
export function viewForContext(shownKey, readKey, repos, { error = null, noFolder = false } = {}) {
    if (noFolder) return { rows: [], pending: false, noFolder: true };
    if (error) return { rows: shownKey === readKey ? (repos ?? []) : [], pending: false, error: true };
    if (shownKey !== readKey) return { rows: [], pending: true };
    return { rows: repos ?? [], pending: false };
}

/** The open row's network actions, from the scan: Pull when behind or diverged, Push when ahead, Publish when the
 * branch has no upstream, Fetch when it has a remote. A detached checkout only fetches. */
export function repoActions(repo) {
    const actions = [];
    if (repo.detached) return repo.remote ? ["fetch"] : [];
    if (repo.behind > 0 || isDiverged(repo)) actions.push("pull");
    const unpublished = Boolean(repo.remote) && (!repo.upstream || repo.gone);
    if (repo.ahead > 0 && !unpublished) actions.push("push");
    else if (unpublished) actions.push("publish");
    if (repo.remote) actions.push("fetch");
    return actions;
}

/** Merge a targeted scan into the rows: replace checkouts by path, keep the rest in order. */
export function mergeScan(repos, partial) {
    const next = new Map((partial ?? []).map((repo) => [repo.path, repo]));
    const merged = (repos ?? []).map((repo) => next.get(repo.path) ?? repo);
    for (const repo of partial ?? []) if (!repos?.some((old) => old.path === repo.path)) merged.push(repo);
    return merged;
}

/** Flip staged state for the named files at once; a re-read confirms or replaces it. */
export function optimisticStage(repo, paths, staged) {
    const want = paths instanceof Set ? paths : new Set(paths);
    const files = (repo.files ?? []).map((file) =>
        want.has(file.path) ? { ...file, staged, unstaged: !staged } : file,
    );
    return { ...repo, files, staged: files.filter((file) => file.staged).length };
}
