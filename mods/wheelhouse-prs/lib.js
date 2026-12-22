// Pure helpers of the PR & CI panel. They live apart from main.js so the tests can load them outside Herdr.

// Run with `sh -c SCRIPT sh <root>` on the space's machine, once per load. It reads local git config only: no fetch,
// no network. Output: an optional first line "@single" (root is inside one repository, so only that one is listed),
// then one tab-separated line per repository: path, branch, remote url, origin's default branch, upstream (empty when
// `git rev-parse @{u}` fails, as for a local branch that was never published).
// With no repository around root, the repositories are the folders that hold a `.git` (a folder in a clone, a file in a
// linked worktree), up to three levels down, so `worktrees/<ticket>/<repo>` is found too. The search does not go into a
// repository and skips `node_modules`. Eight repositories are read at a time.
// (This is a JS template string: the only dollar-brace in it is escaped.)
export const SCRIPT = `root=$1
top=$(git -C "$root" rev-parse --show-toplevel 2>/dev/null)
find_repos() {
  for a in "$root"/*/; do
    case $a in */node_modules/) continue;; esac
    if [ -e "$a.git" ]; then echo "$a"; continue; fi
    for b in "$a"*/; do
      case $b in */node_modules/) continue;; esac
      if [ -e "$b.git" ]; then echo "$b"; continue; fi
      for c in "$b"*/; do
        case $c in */node_modules/) continue;; esac
        [ -e "$c.git" ] && echo "$c"
      done
    done
  done
}
describe() {
  branch=$(git -C "$1" symbolic-ref --short -q HEAD 2>/dev/null || echo "(detached)")
  remote=$(git -C "$1" config --get remote.origin.url 2>/dev/null)
  [ -n "$remote" ] || remote=$(git -C "$1" config --get-regexp '^remote\\..*\\.url$' 2>/dev/null | head -n1 | cut -d' ' -f2)
  default=$(git -C "$1" symbolic-ref --short -q refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
  upstream=$(git -C "$1" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)
  binding=$(git -C "$1" config --get "branch.$branch.herdr-pr" 2>/dev/null)
  printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s' "$1" "$branch" "$remote" "$default" "$upstream" "$binding"
  git -C "$1" config --get-regexp '^remote\\..*\\.url$' 2>/dev/null | cut -d' ' -f2- | while IFS= read -r url; do printf '\\t%s' "$url"; done
  printf '\\n'
}
work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
if [ -n "$top" ]; then echo "$top" > "$work/list"; echo "@single"; else find_repos > "$work/list"; fi
count=0
while IFS= read -r repo; do
  repo=\${repo%/}
  describe "$repo" > "$work/$count.out" &
  count=$((count + 1))
  [ $((count % 8)) -eq 0 ] && wait
done < "$work/list"
wait
i=0
while [ $i -lt $count ]; do cat "$work/$i.out"; i=$((i + 1)); done`;

/** Split workspace repositories: PR/error/loading stay in the list, "no PR" and default/remote-less get folded groups. */
export function workspaceSplit(repos) {
    return {
        featured: (repos ?? []).filter((repo) => ["pr", "error", "loading", "merged"].includes(repo.status)),
        noPr: (repos ?? []).filter((repo) => repo.status === "nopr" || repo.status === "default"),
        parked: (repos ?? []).filter((repo) => repo.status === "noremote" || repo.status === "notgithub"),
    };
}

/** The PR list groups: a PR with a failure needs fixing; pending or unapproved waits; green+approved is ready. */
export function prGroups(repos) {
    const groups = { needs: [], waiting: [], ready: [], merged: [], noPr: [], parked: [] };
    for (const repo of repos ?? []) {
        if (repo.status === "merged") groups.merged.push(repo);
        else if (repo.status === "nopr") groups.noPr.push(repo);
        else if (repo.status === "noremote" || repo.status === "notgithub") groups.parked.push(repo);
        else if (repo.status === "error" || countOf(repo.pr, "fail") || repo.pr?.review === "CHANGES_REQUESTED")
            groups.needs.push(repo);
        else if (repo.status === "loading" || countOf(repo.pr, "pending") || repo.pr?.review !== "APPROVED")
            groups.waiting.push(repo);
        else groups.ready.push(repo);
    }
    return groups;
}

/** Hosts known not to be GitHub. Everything else is asked, including GitHub Enterprise and scp aliases. */
const NOT_GITHUB = new Set([
    "gitlab.com",
    "bitbucket.org",
    "dev.azure.com",
    "ssh.dev.azure.com",
    "vs-ssh.visualstudio.com",
]);

const cleanSlug = (value) => value.replace(/\.git$/, "").replace(/\/+$/, "");

/** "owner/repo" from a GitHub remote URL or scp alias. A local path, or a known non-GitHub host, has no slug. */
export function slugOf(url) {
    const said = String(url ?? "").trim();
    if (!said) return null;
    if (/^(?:file:|\/|\.\.?[\\/]|~[\\/]|[A-Za-z]:[\\/]|\\\\)/i.test(said)) return null;
    let host;
    let pathname;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(said)) {
        let parsed;
        try {
            parsed = new URL(said);
        } catch {
            return null;
        }
        if (parsed.protocol === "file:") return null;
        host = parsed.hostname.toLowerCase();
        pathname = parsed.pathname;
    } else {
        const scp = /^(?:[^/@\s]+@)?([^/:\s]+):(.+)$/.exec(said);
        if (!scp) return null; // a bare relative path, such as origins/billing-web.git
        host = scp[1].toLowerCase();
        pathname = scp[2];
    }
    if (NOT_GITHUB.has(host)) return null;
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    return cleanSlug(`${parts[0]}/${parts[1]}`);
}

const TRUNKS = new Set(["main", "master", "develop"]);

/** Keep only the GitHub identity. A raw remote URL can contain credentials. */
export function parseRepos(stdout) {
    const lines = stdout.split("\n").filter(Boolean);
    const repos = lines
        .filter((line) => !line.startsWith("@"))
        .map((line) => {
            const [path, branch, remote, originHead, upstream, association, ...urls] = line.split("\t");
            const bound = /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(association ?? "");
            const heads = [...new Set([remote, ...urls].map(slugOf).filter(Boolean).map((s) => s.toLowerCase()))];
            const slug = bound?.[1] ?? slugOf(remote) ?? heads[0] ?? null;
            const onDefault = !bound && (TRUNKS.has(branch) || branch === originHead);
            return { path, branch, slug, heads, number: bound ? Number(bound[2]) : null, onDefault, upstream: upstream || null };
        });
    return { single: lines[0] === "@single", repos };
}

/** A repository's path below root; its own folder name when it is not below it. */
export function relName(path, root) {
    const prefix = `${root.replace(/\/+$/, "")}/`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : path.split("/").pop();
}

const AGE_UNITS = [
    ["d", 1440],
    ["h", 60],
    ["m", 1],
];

/** "now", "5m", "3h" or "2d": how long ago a timestamp was. */
export function since(iso, now = Date.now()) {
    const minutes = (now - Date.parse(iso)) / 60000;
    if (!(minutes >= 1)) return "now";
    const [unit, size] = AGE_UNITS.find(([, size]) => minutes >= size);
    return `${Math.floor(minutes / size)}${unit}`;
}

/** What a check's result means for the person: failed, still going, passed or not worth a look. A cancelled run is
 * usually one that a newer push replaced, so it counts with the skipped rather than as a failure. */
const BUCKET_OF = {
    FAILURE: "fail",
    ERROR: "fail",
    TIMED_OUT: "fail",
    ACTION_REQUIRED: "fail",
    STARTUP_FAILURE: "fail",
    NEUTRAL: "skip",
    SKIPPED: "skip",
    STALE: "skip",
    CANCELLED: "skip",
    SUCCESS: "pass",
};
export const bucketOf = (result) => BUCKET_OF[result] ?? "pending";
/** The order checks are listed in. */

/** The checks of a `statusCheckRollup` (check runs and commit statuses alike) as `{ name, bucket, url }`, failures first. */
const BUCKETS = ["fail", "pending", "pass", "skip"];

export function checksOf(rollup) {
    const checks = (rollup ?? []).map((entry) => ({
        name:
            entry.workflowName && entry.name
                ? `${entry.workflowName} / ${entry.name}`
                : entry.name || entry.context || "check",
        bucket: bucketOf(entry.conclusion || entry.state || ""),
        url: entry.detailsUrl || entry.targetUrl || null,
    }));
    return checks.sort((a, b) => BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket));
}

/** How many of a pull request's checks are in a bucket. */
export const countOf = (pr, bucket) => (pr?.checks ?? []).filter((check) => check.bucket === bucket).length;

/** A pull request from `gh` json in the small shape the panel keeps and caches. `checks` stays null until the rollup is
 * known, since `gh search` does not return it. */
export function shapePr(raw, slug) {
    return {
        id: raw.id ?? null,
        n: raw.number,
        title: raw.title,
        url: raw.url,
        draft: Boolean(raw.isDraft),
        state: raw.state ?? "OPEN",
        review: raw.reviewDecision ?? "",
        branch: raw.headRefName ?? "",
        updated: raw.updatedAt ?? null,
        author: raw.author?.login ?? null,
        mergeable: raw.mergeable ?? null,
        slug: slug ?? raw.repository?.nameWithOwner ?? null,
        checks: Array.isArray(raw.statusCheckRollup) ? checksOf(raw.statusCheckRollup) : null,
        additions: Number(raw.additions) || 0,
        deletions: Number(raw.deletions) || 0,
    };
}

export const REVIEW = {
    APPROVED: "Approved",
    CHANGES_REQUESTED: "Changes requested",
    REVIEW_REQUIRED: "Review required",
};

/** What `gh` said when it failed, as one line. Sign-in and network problems are flagged so the panel stops asking. */
export function ghError(stderr) {
    const text = (stderr ?? "").trim();
    const first = text.split("\n").find(Boolean) ?? "gh failed";
    if (/could not resolve to a repository/i.test(text)) return { notgithub: true, message: "not on GitHub" };
    if (/gh auth login|not logged in|authentication|HTTP 401|bad credentials/i.test(text))
        return { auth: true, message: "gh is not logged in on this machine (run gh auth login)." };
    if (/rate limit/i.test(text)) return { net: true, message: "GitHub rate limit reached; try again later." };
    if (
        /could not resolve host|dial tcp|timed out|timeout|network is unreachable|connection (refused|reset)|TLS handshake/i.test(
            text,
        )
    )
        return { net: true, message: `Network error: ${first}` };
    return { message: first };
}

/** Runs `task` over `items`, no more than `limit` at a time. */
export async function inParallel(items, limit, task) {
    let next = 0;
    const lane = async () => {
        while (next < items.length) await task(items[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** Puts `value` in the cache under `key` and drops all but the `keep` newest entries. Returns the cache. */
export function remember(cache, key, value, keep = 12) {
    cache[key] = { at: Date.now(), data: value };
    const newest = Object.keys(cache).sort((a, b) => cache[b].at - cache[a].at);
    for (const old of newest.slice(keep)) delete cache[old];
    return cache;
}

/** The chain of nodes from the layout's root down to the block that holds `mod`, or null when no block does. */
function chainTo(node, mod) {
    if (!node) return null;
    if (node.content?.mod === mod) return [node];
    for (const child of node.children ?? []) {
        const rest = chainTo(child, mod);
        if (rest) return [node, ...rest];
    }
    return null;
}

/** Whether a mod's block is on screen: nothing hidden on the way down, and every stack on the way showing the right child.
 * A mod that has no block lives in a pane or tab of its own, which counts as on screen. */
export function isOnScreen(root, mod) {
    const chain = chainTo(root, mod);
    if (!chain) return true;
    return chain.every((node, i) => {
        if (node.hidden) return false;
        if (node.type !== "stack") return true;
        return (node.active ?? node.children?.[0]?.id) === chain[i + 1]?.id;
    });
}

/** "1 check", "3 checks". */
export const checkCount = (n) => `${n} check${n === 1 ? "" : "s"}`;

/** What a check list holds, in the order that matters: "3 failing, 1 pending, 2 passed". */
export function checkSummary(checks) {
    const order = [
        ["fail", "failing"],
        ["pending", "pending"],
        ["pass", "passed"],
        ["skip", "skipped"],
    ];
    return order
        .map(([bucket, word]) => [checks.filter((c) => c.bucket === bucket).length, word])
        .filter(([n]) => n > 0)
        .map(([n, word]) => `${n} ${word}`)
        .join(", ");
}

// ---- GitHub reads in batches ----
// One `gh api graphql` request holds many lookups, each under its own alias (one per repository, one per branch), so
// every branch still gets its own answer but many cost one round trip. Batches stay small and run side by side: GitHub
// answers several small batches of check rollups faster than one big one.

/** The pull request fields every read asks for. */
const PR_FRAGMENT =
    "fragment pr on PullRequest { id number title url state isDraft reviewDecision headRefName headRepository { nameWithOwner } updatedAt mergeable " +
    "additions deletions changedFiles author { login } repository { nameWithOwner } ...checks }";
/** A pull request's checks: its last commit's status check rollup, check runs and commit statuses alike, as `gh` reads it. */
const CHECKS_FRAGMENT =
    "fragment checks on PullRequest { commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { pageInfo { hasNextPage } " +
    "nodes { __typename ... on CheckRun { name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } } " +
    "... on StatusContext { context state targetUrl } } } } } } } }";
// An unrelated fork can reuse a branch name. Prefer a current PR from a known
// head, then the latest historical match. A Herdr binding wins even after a rename.
export function branchPr(repo, nodes) {
    const heads = repo.heads ?? [repo.slug?.toLowerCase()];
    const matches = (nodes ?? []).filter((node) => node && (repo.number
        ? node.number === repo.number
        : node.headRefName === repo.branch && heads.includes(node.headRepository?.nameWithOwner?.toLowerCase())));
    return matches.find((node) => node.state === "OPEN") ?? matches[0] ?? null;
}

export const lookupKey = (repo) => JSON.stringify([repo.slug, repo.branch, repo.number, repo.heads]);

function branchFields(alias, variable, number) {
    if (number) return `${alias}: pullRequest(number: ${number}) { ...pr }`;
    const args = `headRefName: $${variable}, orderBy: {field: UPDATED_AT, direction: DESC}`;
    return `${alias}: pullRequests(${args}, states: [OPEN], first: 5) { nodes { ...pr } }
        ${alias}Past: pullRequests(${args}, states: [CLOSED, MERGED], first: 1) { nodes { ...pr } }`;
}

export function branchResult(repo, result, alias) {
    const part = result?.[alias];
    if (repo.number) return branchPr(repo, [part]);
    return branchPr(repo, [...(part?.nodes ?? []), ...(result?.[alias + "Past"]?.nodes ?? [])]);
}

/** `items` in runs of `size`. */
export const batches = (items, size) =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** `gh api graphql` arguments: the query, then each variable as a string field (`-f`), a list as `name[]` fields. */
export function graphqlArgs({ query, vars }) {
    const fields = Object.entries(vars).flatMap(([key, value]) =>
        Array.isArray(value) ? value.map((item) => [`${key}[]`, item]) : [[key, value]],
    );
    return ["api", "graphql", "-f", `query=${query}`, ...fields.flatMap(([key, value]) => ["-f", `${key}=${value}`])];
}

/** A pull request node from a batched read, in the panel's shape with its checks. */
export function shapeNode(node, slug) {
    const rollup = node?.commits?.nodes?.[0]?.commit?.statusCheckRollup;
    const contexts = rollup?.contexts?.nodes;
    const checks = contexts?.filter(Boolean)
        .map((entry) => ({ ...entry, workflowName: entry.checkSuite?.workflowRun?.workflow?.name ?? "" }));
    const pr = shapePr({ ...node, statusCheckRollup: checks }, slug);
    // A failure or a running check can be on a later page. A partial response cannot prove success.
    const overall = rollup?.state && bucketOf(rollup.state);
    if (overall === "fail" || overall === "pending") {
        pr.checks ??= [];
        if (!countOf(pr, overall)) pr.checks.unshift({ name: "GitHub check rollup", bucket: overall, url: pr.url });
    }
    if (rollup?.contexts?.pageInfo?.hasNextPage || contexts?.some((item) => !item)) pr.incomplete = true;
    return pr;
}

/** Both Mine's batch response and an individual retry carry review and merge state. */
export function applyChecks(pr, fresh) {
    pr.checks = fresh.checks;
    pr.review = fresh.review;
    pr.mergeable = fresh.mergeable;
    pr.branch = fresh.branch || pr.branch;
    pr.state = fresh.state;
    pr.incomplete = Boolean(fresh.incomplete);
}

/** One read for the newest pull request of many branches (`jobs`: `{ slug, branch }`), across repositories. Read the
 * reply back with `readBranches(reply, where)`. */
export function branchesQuery(jobs) {
    const byRepo = new Map();
    for (const job of jobs) byRepo.set(job.slug, [...(byRepo.get(job.slug) ?? []), job]);
    const decl = [];
    const body = [];
    const vars = {};
    const where = [];
    [...byRepo].forEach(([slug, branches], r) => {
        const [owner, name] = slug.split("/");
        vars[`o${r}`] = owner;
        vars[`n${r}`] = name;
        decl.push(`$o${r}: String!`, `$n${r}: String!`);
        const fields = branches.map((job, b) => {
            const variable = `b${r}_${b}`;
            if (!job.number) {
                vars[variable] = job.branch;
                decl.push(`$${variable}: String!`);
            }
            where.push({ job, repo: `r${r}`, alias: `b${b}` });
            return branchFields(`b${b}`, variable, job.number);
        });
        body.push(`r${r}: repository(owner: $o${r}, name: $n${r}) { ${fields.join(" ")} }`);
    });
    return {
        query: `query(${decl.join(", ")}) { ${body.join(" ")} } ${PR_FRAGMENT} ${CHECKS_FRAGMENT}`,
        vars,
        where,
    };
}

/** Each branch's answer from a `branchesQuery` reply, by `slug#branch`: `{ pr }`, `{ none }` or `{ err, notgithub }`. A
 * repository GitHub cannot find fails only its own branches. */
export function readBranches(reply, where) {
    const answers = new Map();
    for (const { job, repo, alias } of where) {
        const found = reply?.data?.[repo]?.[alias];
        const node = branchResult(job, reply?.data?.[repo], alias);
        let answer;
        if (node) answer = { pr: shapeNode(node, job.slug) };
        else if (found) answer = { none: true };
        else {
            const error = (reply?.errors ?? []).find((e) => e.path?.[0] === repo && (!e.path[1] || e.path[1] === alias));
            const failure = ghError(error?.message ?? "GitHub did not answer for this branch.");
            answer = { err: failure.message, notgithub: failure.notgithub };
        }
        answers.set(lookupKey(job), answer);
    }
    return answers;
}

/** One read inside one repository, each part only when asked for: the branch's newest pull request (`here`), the open
 * ones (`open`, newest first) and the CI runs of the branch's last commit (`ref`). Null when nothing is asked. */
export function repoQuery(slug, branch, { here = false, open = false, runs = false, page = 30, number = null } = {}) {
    const [owner, name] = slug.split("/");
    const vars = { owner, name };
    const decl = ["$owner: String!", "$name: String!"];
    const parts = [];
    if (here) {
        if (!number) {
            vars.branch = branch;
            decl.push("$branch: String!");
        }
        parts.push(branchFields("here", "branch", number));
    }
    if (runs) {
        vars.ref = `refs/heads/${branch}`;
        decl.push("$ref: String!");
        parts.push(
            "ref(qualifiedName: $ref) { target { ... on Commit { checkSuites(last: 10) { nodes { status conclusion " +
                "workflowRun { url createdAt workflow { name } } } } } } }",
        );
    }
    if (open)
        parts.push(
            `open: pullRequests(states: [OPEN], first: ${page}, orderBy: {field: CREATED_AT, direction: DESC}) { pageInfo { hasNextPage } nodes { ...pr } }`,
        );
    if (parts.length === 0) return null;
    const fragments = here || open ? ` ${PR_FRAGMENT} ${CHECKS_FRAGMENT}` : "";
    return {
        query: `query(${decl.join(", ")}) { repository(owner: $owner, name: $name) { ${parts.join(" ")} } }${fragments}`,
        vars,
    };
}

/** The GitHub Actions runs of a branch's last commit, from a `repoQuery` reply's `ref`: newest first, at most five, in
 * the shape `gh run list` gives (lower-case status and conclusion). A branch GitHub does not have gives none. */
export function suiteRuns(ref) {
    return (ref?.target?.checkSuites?.nodes ?? [])
        .filter((suite) => suite?.workflowRun)
        .reverse()
        .slice(0, 5)
        .map((suite) => ({
            name: suite.workflowRun.workflow?.name || "CI",
            status: (suite.status ?? "").toLowerCase(),
            conclusion: (suite.conclusion ?? "").toLowerCase(),
            url: suite.workflowRun.url ?? null,
            at: suite.workflowRun.createdAt ?? null,
        }));
}

/** One read for the checks of several pull requests, by node id (`gh search prs --json id`). */
export function checksQuery(ids) {
    return {
        query: `query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id state reviewDecision headRefName mergeable ...checks } } } ${CHECKS_FRAGMENT}`,
        vars: { ids },
    };
}

// ---- Finding repositories without sh ----

/** `git for-each-ref` format for `describeLine`: current-branch mark, ref, its upstream, and where a symbolic ref points. */
export const REFS_FORMAT = "%(HEAD)%09%(refname)%09%(upstream:short)%09%(symref)";

/** Folders the search on Windows passes over: dot folders, node_modules, AppData, and the old junctions in a Windows
 * home folder (each points at a folder that is searched anyway, or at AppData). */
const SKIPPED = new Set([
    "node_modules",
    "AppData",
    "Application Data",
    "Cookies",
    "Local Settings",
    "My Documents",
    "My Music",
    "My Pictures",
    "My Videos",
    "NetHood",
    "PrintHood",
    "Recent",
    "SendTo",
    "Start Menu",
    "Templates",
]);
export const skipFolder = (name) => name.startsWith(".") || SKIPPED.has(name);

/** One repository's discovery line, as SCRIPT prints it (path, branch, remote, origin's default branch, upstream), from
 * `git for-each-ref --format=REFS_FORMAT refs/heads refs/remotes/origin/HEAD` and `git config --get-regexp` of the
 * remote urls. No current branch reads "(detached)"; the remote is origin's, else the first. */
export function describeLine(path, refs, remotes) {
    let branch = "(detached)";
    let upstream = "";
    let originHead = "";
    for (const line of (refs ?? "").split("\n")) {
        const [head, ref = "", up = "", symref = ""] = line.replace(/\r$/, "").split("\t");
        if (head === "*" && ref.startsWith("refs/heads/")) {
            branch = ref.slice("refs/heads/".length);
            upstream = up;
        }
        if (ref === "refs/remotes/origin/HEAD" && symref) originHead = symref.replace(/^refs\/remotes\/origin\//, "");
    }
    const entries = (remotes ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)]);
    const urls = entries.filter(([key]) => key.startsWith("remote."));
    const binding = entries.find(([key]) => key === `branch.${branch}.herdr-pr`)?.[1] ?? "";
    const remote = (urls.find(([key]) => key === "remote.origin.url") ?? urls[0])?.[1] ?? "";
    return [path, branch, remote, originHead, upstream, binding, ...urls.map(([, url]) => url)].join("\t");
}

/** Only GitHub links may reach the browser. */
export const githubUrl = (url) => (/^https:\/\/github\.com\//.test(url ?? "") ? url : null);

/** Run timeout after the given scheduler unless the returned cancel is called first. */
export function watchdog(after, timeout) {
    let done = false;
    after(() => {
        if (!done) timeout();
    });
    return () => {
        done = true;
    };
}

/** A stale load may not write: only the current generation wins. */
export const currentGeneration = (started, current) => started === current;

/** The context key: machine, folder and follow mode a read belongs to. */
export function contextKeyOf(where) {
    return JSON.stringify([where?.root ?? null, where?.on ?? null, where?.follow === true]);
}

/** The Workspace rows a discovery starts with: a repo with no GitHub slug is parked, never left loading. */
export function workspaceRowsFor(discovery, root) {
    return (discovery?.repos ?? []).map((repo) => {
        let status = "loading";
        if (!repo.slug) status = "noremote";
        else if (repo.onDefault) status = "nopr";
        return { ...repo, name: relName(repo.path, root), status, pr: null, err: null };
    });
}

/** What to draw for a context: rows only when its read landed; a failed or folder-less context never keeps the skeleton. */
export function viewForContext(shownKey, readKey, repos, { error = null, noFolder = false } = {}) {
    if (noFolder) return { rows: [], pending: false, noFolder: true };
    if (error) return { rows: shownKey === readKey ? (repos ?? []) : [], pending: false, error: true };
    if (shownKey !== readKey) return { rows: [], pending: true };
    return { rows: repos ?? [], pending: false };
}

/** The row's detail: PR rows name the repo, number and branch; a row with no PR drops the repeated title. */
export function prRowDetail(repo) {
    const pr = repo?.pr;
    if (pr) return [repo.name, `#${pr.n}`, pr.branch].filter(Boolean).join(" · ");
    return [repo.branch, repo.detached ? "detached" : null, !repo.detached && !repo.upstream ? "no upstream" : null]
        .filter(Boolean)
        .join(" · ");
}

/** A pull request's state in the list: "fail" (a failed check, changes asked or conflicts), "pending" (checks still
 * running), "unknown" (checks not read yet), "pass", or "merged" / "closed". */
export function prState(pr) {
    if (!pr) return "unknown";
    if (pr.state === "MERGED") return "merged";
    if (pr.state && pr.state !== "OPEN") return "closed";
    if (countOf(pr, "fail") || pr.review === "CHANGES_REQUESTED" || pr.mergeable === "CONFLICTING") return "fail";
    if (countOf(pr, "pending")) return "pending";
    if (pr.incomplete || !countOf(pr, "pass")) return "unknown";
    return "pass";
}

/** How urgent a line is, for the order of bands and of the lines in a band: lower first. */
const URGENCY = { fail: 0, error: 0, pending: 1, unknown: 1, loading: 1, pass: 2, merged: 3, closed: 3, nopr: 3 };
const QUIET = 3;

/** Whether any of the fields holds the filter's text, in any case. */
const holds = (text, ...fields) => fields.some((field) => field != null && String(field).toLowerCase().includes(text));

/** Whether a pull request matches the filter: its number, title, branch or author. */
export const prMatches = (pr, filter) => {
    const text = String(filter ?? "").trim().toLowerCase();
    return !text || holds(text, `#${pr?.n}`, pr?.title, pr?.branch, pr?.author);
};

/**
 * The list on a folder of many repositories, as bands: one per GitHub repository (by its slug; a checkout with none is
 * its own). On "main" (Workspace) each checkout's branch with its pull request, on "mine" your open pull requests.
 * A band is `{ key, slug, name, owner, parked, branches, rank, items, prs }`; its items are `{ kind: "pr", key, pr, where }`, or
 * `{ kind: "loading" | "nopr" | "error", key, branch, where, text? }` for a branch with no pull request to show. Two
 * checkouts on one branch share its line. Items go most urgent first, and so do bands (a failure, then checks running or
 * not read, then all passing), alphabetically within each.
 * Returns `{ cards, quiet }`: the bands with an open pull request or a problem, and the quiet ones (merged, no pull
 * request, not on GitHub) for the fold line. On "mine" only your pull requests in the folder's repositories count
 * (`minePrs`). A filter keeps the matching lines (a band whose name matches keeps all) and draws every match, quiet or not.
 */
/** Bands of one urgency go by repository name, then owner, without regard to case: easy to find by eye, and steady
 * while their pull requests change. */
const lower = (s) => String(s ?? "").toLowerCase();
const byName = (a, b) => {
    const [x, y] = [lower(a.name) + "\u0000" + lower(a.owner), lower(b.name) + "\u0000" + lower(b.owner)];
    return x < y ? -1 : x > y ? 1 : 0;
};

export function prCards(data, tab, filter = "") {
    const text = String(filter ?? "").trim().toLowerCase();
    const bands = new Map();
    const bandFor = (key, slug, fallback) => {
        if (!bands.has(key))
            bands.set(key, {
                key,
                slug: slug ?? null,
                name: slug ? slug.split("/").pop() : fallback,
                owner: slug ? slug.split("/")[0] : null,
                parked: null,
                branches: [],
                at: bands.size,
                items: [],
            });
        return bands.get(key);
    };
    if (tab === "mine") {
        for (const pr of minePrs(data))
            bandFor(pr.slug ?? pr.url, pr.slug, pr.slug ?? "?").items.push({ kind: "pr", key: pr.url, pr, where: null });
    } else {
        for (const repo of data?.repos ?? []) {
            const where = repo.name ?? null,
                band = bandFor(repo.slug ?? repo.path, repo.slug, String(repo.name ?? repo.path).split("/").pop());
            if (repo.branch && !band.branches.includes(repo.branch)) band.branches.push(repo.branch);
            if (repo.pr) {
                const same = band.items.find((item) => item.kind === "pr" && item.pr.url === repo.pr.url);
                if (same) same.where = [same.where, where].filter(Boolean).join(", ");
                else band.items.push({ kind: "pr", key: repo.pr.url, pr: repo.pr, where });
            } else if (repo.status === "loading")
                band.items.push({ kind: "loading", key: repo.path, branch: repo.branch, where });
            else if (repo.status === "error")
                band.items.push({ kind: "error", key: repo.path, branch: repo.branch, where, text: repo.err || "GitHub did not answer" });
            else if (repo.status === "nopr" && !repo.onDefault)
                band.items.push({ kind: "nopr", key: repo.path, branch: repo.branch, where });
            else if (repo.status === "noremote" || repo.status === "notgithub")
                band.parked = repo.status === "noremote" ? "no remote" : "not on GitHub";
        }
    }
    const urgency = (item) => URGENCY[item.kind === "pr" ? prState(item.pr) : item.kind];
    let all = [...bands.values()];
    if (text)
        all = all.flatMap((band) => {
            if (holds(text, band.slug, band.name)) return [band];
            const items = band.items.filter((item) =>
                item.kind === "pr" ? prMatches(item.pr, text) || holds(text, item.where) : holds(text, item.branch, item.where),
            );
            return items.length ? [{ ...band, items }] : [];
        });
    for (const band of all) {
        band.items = band.items
            .map((item, at) => ({ item, at }))
            .sort((a, b) => urgency(a.item) - urgency(b.item) || a.at - b.at)
            .map(({ item }) => item);
        band.rank = band.items.length ? Math.min(...band.items.map(urgency)) : QUIET + (band.parked ? 1 : 0);
        band.prs = band.items.filter((item) => item.kind === "pr").map((item) => item.pr);
    }
    all.sort((a, b) => a.rank - b.rank || byName(a, b) || a.at - b.at);
    if (text) return { cards: all, quiet: [] };
    return { cards: all.filter((band) => band.rank < QUIET), quiet: all.filter((band) => band.rank >= QUIET) };
}

/** Never display an old, unscoped Mine result. */
export function minePrs(data) {
    if (!Array.isArray(data?.inFolder)) return [];
    const allowed = new Set(data.inFolder);
    return (data.prs ?? []).filter((pr) => pr.state === "OPEN" && allowed.has(pr.slug?.toLowerCase()));
}

/** The checks chip: null while checks are unknown, `no checks yet` for an empty rollup, else the summary. */
export function checksText(pr) {
    if (!pr || pr.checks == null) return null;
    if (!pr.checks.length) return "no checks yet";
    return checkSummary(pr.checks);
}
