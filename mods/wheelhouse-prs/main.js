// Wheelhouse's PR & CI panel, started as jig-herdr's jig-prs.
// PR & CI for the space's folder. Inside one git repository: that repository's pull requests. On a folder that holds
// many repositories (and worktrees): a band per GitHub repository with the pull request of each of its checkouts on a
// feature branch, and, on the second tab, all of yours, by repository. Drawn with the Changes panel's kit (panel-kit.js,
// the same file in both mods). Read-only: only `gh` reads and `git` reads. Everything runs on the space's machine
// (`on`), except opening a link, which goes to this computer's browser.

import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { div, svg, View } from "gpui-kit";
import * as fs from "fs/promises";
import {
    appHome,
    exec,
    layout,
    props as modProps,
    readTextFile,
    setShared,
    shared,
    spaces,
    terminals,
    theme,
    window,
} from "herdr";
import { location, readFollow, writeFollow } from "./follow.js";
import {
    applyChecks,
    batches,
    branchPr,
    branchResult,
    branchesQuery,
    checkCount,
    checkSummary,
    checksQuery,
    contextKeyOf,
    countOf,
    describeLine,
    ghError,
    githubUrl,
    graphqlArgs,
    inParallel,
    isOnScreen,
    lookupKey,
    parseRepos,
    minePrs,
    prCards,
    prMatches,
    prState,
    readBranches,
    REFS_FORMAT,
    REVIEW,
    remember,
    repoQuery,
    SCRIPT,
    shapeNode,
    shapePr,
    since,
    skipFolder,
    suiteRuns,
    viewForContext,
    workspaceRowsFor,
} from "./lib.js";
import { panelError, panelHeader } from "./panel-header.js";
import {
    band,
    bandLine,
    branchChip,
    countBadge,
    countChip,
    emptyLine,
    foldLine,
    followToggle,
    linkButton,
    moveActive,
    sectionHeader,
    segmented,
    skeleton,
    TEXT,
} from "./panel-kit.js";
import {
    focusRegained,
    friendlyError,
    GIT_READ,
    parseRefreshConfig,
    RefreshScheduler,
    RefreshState,
    refreshSeconds,
    run as runCommand,
    terminalFinished,
} from "./refresh.js";

const onScreen = () => {
    const win = window();
    return !!win && win.visible !== false && isOnScreen(layout(), "wheelhouse-prs");
};
const GH_AT_ONCE = 4; // reads (or batches of them) running at once
const BRANCHES_PER_READ = 8; // Workspace: branches looked up in one GitHub request
const CHECKS_PER_READ = 7; // Mine: pull requests whose checks come in one GitHub request
const OPEN_PAGE = 30;
const JSON_FIELDS =
    "number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefName,headRepository,updatedAt,author,mergeable,additions,deletions,changedFiles";
const icon = (name) => `mods/workspace-chrome/${name}.svg`;
const OWN = (name) => `mods/wheelhouse-prs/${name}.svg`;
const CARD_ROWS = 6; // lines a band draws before its "Show all"
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// A state's mark and its theme colour: a failure, checks running, not read yet, all passing, merged or closed.
const STATE = {
    fail: { mark: "✕", color: "ansi1", tip: "Needs fixing" },
    pending: { mark: "●", color: "ansi3", tip: "Checks running" },
    unknown: { mark: "○", color: "dim", tip: "No confirmed check result" },
    pass: { mark: "✓", color: "ansi2", tip: "Checks passed" },
    merged: { mark: "✓", color: "dim", tip: "Merged" },
    closed: { mark: "–", color: "dim", tip: "Closed" },
};
const BUCKET_COLOR = { fail: "ansi1", pending: "ansi3", pass: "ansi2", skip: "dim" };

// Inside one repository: its branch's PR plus the others listed.
const prCount = (data) => (data ? (data.here ? 1 : 0) + (data.list?.length ?? 0) : 0);

// The discovery script is POSIX sh. Herdr on Windows has no `sh` on its PATH, but Git for Windows ships one, used for a
// folder Herdr's file reads cannot list (outside the home folder):
// <git>/bin/sh.exe, two folders above `git --exec-path` (<git>/mingw64/libexec/git-core). Other machines
// (WSL, Linux, macOS) use their own `sh`. Found once per run.
let windowsShell = null;
async function shellFor(on) {
    if (on || window()?.platform !== "windows") return "sh";
    if (windowsShell) return windowsShell;
    const found = await exec("git", ["--exec-path"]).catch(() => null);
    const execPath = found?.code === 0 ? found.stdout.trim().replace(/\\/g, "/") : "";
    const gitRoot = execPath.replace(/\/(mingw64|mingw32|clangarm64)\/libexec\/git-core\/?$/, "");
    windowsShell = gitRoot && gitRoot !== execPath ? `${gitRoot}/bin/sh.exe` : "sh";
    return windowsShell;
}
const lastSegment = (path) => path.replace(/\/+$/, "").split("/").pop();
const MARK = { fail: "×", pending: "•", pass: "✓", skip: "–" };

/** The cache lives in the mod's own localStorage, so a restart shows the last result at once. */
function loadCache() {
    try {
        const cache = JSON.parse(localStorage.getItem("cache") ?? "{}");
        // Earlier snapshots could include account-wide Mine results and raw remote URLs.
        if (cache?.version === 3 && cache.entries) return cache.entries;
        localStorage.removeItem("cache");
        return {};
    } catch {
        return {};
    }
}
function saveCache(cache) {
    try {
        localStorage.setItem("cache", JSON.stringify({ version: 3, entries: cache }));
    } catch {
        // storage full or unavailable: the panel just loads again next time
    }
}

/** Git's raw failures as a line a person can act on. */
function _friendly(text) {
    const line = String(text ?? "")
        .trim()
        .split("\n")[0];
    if (/not a git repository/i.test(line))
        return "No git repo in this folder. Open a terminal in one, or switch to Space.";
    if (/does not have any commits yet/i.test(line)) return "This repository has no commits yet.";
    return line;
}

/** The folder to look at and the machine it is on: the shown space's folder, else where its first terminal is. A
 * block's props.root (props.on its machine) pins the panel to one folder instead, as a preview does. */
function whereToLook() {
    const space = spaces().find((s) => s.active);
    const follow = readFollow(space?.id);
    const pinned = modProps()?.root;
    if (typeof pinned === "string" && pinned)
        return { root: pinned.replace(/\\/g, "/"), on: modProps()?.on ?? null, space: space?.id, follow };
    return location(follow);
}

/** Links open on this computer, not on the machine that holds the repositories, so there is no `on`. */
function openLink(url) {
    if (!githubUrl(url)) return;
    const platform = window()?.platform;
    const opener = platform === "windows" ? "explorer.exe" : platform === "macos" ? "open" : "xdg-open";
    exec(opener, [url]).catch(() => {});
}

/** `gh` could not be started: Herdr runs commands with the PATH its service started with, not a terminal's, so a gh
 * that only a shell's rc file puts on the PATH (a mise or brew shim) is not found. */
const GH_MISSING =
    "Herdr can't start gh on this machine: it isn't on the PATH Herdr runs commands with. Install gh there, or link it into a folder on that PATH (such as ~/.local/bin).";

/** `gh` with json output: `{ data }` or `{ err, auth, net, none }`. "No pull request for this branch" is `none`. Run
 * directly, with Herdr's timeout: `gh` asks nothing when no terminal is attached. */
async function gh(args, on) {
    const result = await runCommand(exec, "gh", args, { on, seconds: 30 });
    if (result.code === 127) return { err: GH_MISSING, auth: true, net: false, none: false };
    if (result.code !== 0) {
        if (result.timedOut || result.code === 124)
            return { err: friendlyError(result, { what: "Reading GitHub" }), auth: false, net: true, none: false };
        const failure = ghError(result.stderr);
        return {
            err: failure.message,
            auth: failure.auth,
            net: failure.net,
            notgithub: failure.notgithub,
            none: /no pull requests found/i.test(result.stderr),
        };
    }
    try {
        return { data: JSON.parse(result.stdout || "null") };
    } catch {
        return { err: "gh returned something unreadable." };
    }
}

/** One batched GitHub read (lib.js builds the query): `{ data, errors }`, where `errors` name the parts GitHub could not
 * answer (`gh` exits 1 then, with the rest of the answer still printed), or `{ err, auth, net }` when nothing came back. */
async function graphql(read, on) {
    const result = await runCommand(exec, "gh", graphqlArgs(read), { on, seconds: 30 });
    let body = null;
    try {
        body = JSON.parse(result.stdout || "null");
    } catch {}
    if (body?.data) return { data: body.data, errors: body.errors ?? [] };
    if (result.code === 127) return { err: GH_MISSING, auth: true, net: false };
    if (result.timedOut || result.code === 124)
        return { err: friendlyError(result, { what: "Reading GitHub" }), auth: false, net: true };
    const failure = ghError(result.stderr || body?.errors?.[0]?.message || "gh failed");
    return { err: failure.message, auth: failure.auth, net: failure.net };
}

/** The repositories under `root` on this Windows computer, as SCRIPT prints them, without sh: Git for Windows' sh runs
 * every git through its own layer (1.4 s for one repository, 10 s for a home folder), while Herdr's file reads and git
 * run directly take a fraction of that. Null when Herdr may not list `root` (outside the home folder). */
async function discoverHere(root) {
    const git = (cwd, args) => runCommand(exec, "git", ["-C", cwd, ...GIT_READ, ...args], {});
    const top = await git(root, ["rev-parse", "--show-toplevel"]);
    const single = top.code === 0 && top.stdout.trim() !== "";
    const repos = single ? [top.stdout.trim()] : await findRepos(root);
    if (!repos) return null;
    const lines = new Array(repos.length);
    await inParallel(
        repos.map((path, i) => ({ path, i })),
        8,
        async ({ path, i }) => {
            const [refs, remotes] = await Promise.all([
                git(path, ["for-each-ref", `--format=${REFS_FORMAT}`, "refs/heads", "refs/remotes/origin/HEAD"]),
                git(path, ["config", "--get-regexp", "^(remote\\..*\\.url|branch\\..*\\.herdr-pr)$"]),
            ]);
            lines[i] = describeLine(path, refs.stdout, remotes.stdout);
        },
    );
    return (single ? "@single\n" : "") + lines.join("\n");
}

/** SCRIPT's search: folders up to three levels below `root` that hold a `.git`, without looking inside a repository. */
async function findRepos(root) {
    const list = (path) =>
        fs.readdir(path, { withFileTypes: true }).then((entries) =>
            entries
                .filter((entry) => entry.isDirectory() && !skipFolder(entry.name))
                .map((entry) => `${path}/${entry.name}`)
                .sort(),
        );
    const walk = async (path, depth) => {
        if (await fs.exists(`${path}/.git`).catch(() => false)) return [path];
        if (depth === 3) return [];
        const below = await list(path).catch(() => []);
        return (await Promise.all(below.map((child) => walk(child, depth + 1)))).flat();
    };
    const top = await list(root.replace(/[\\/]+$/, "")).catch(() => null);
    if (!top) return null;
    return (await Promise.all(top.map((child) => walk(child, 1)))).flat();
}

/** What SCRIPT prints for `root` on the machine `on`: here on Windows without sh where it can, elsewhere with sh. */
async function discover(root, on) {
    if (!on && window()?.platform === "windows") {
        const here = await discoverHere(root).catch(() => null);
        if (here !== null) return { code: 0, stdout: here, stderr: "" };
    }
    return runCommand(exec, await shellFor(on), ["-c", SCRIPT, "sh", root], { on });
}

/** The count on this panel's icon: open pull requests with a failing check. Set only on a change, since setting shared
 * state redraws every mod. */
function publishBadge(count) {
    const next = { count, tone: "blocked" };
    if (JSON.stringify(shared("badge.wheelhouse-prs")) !== JSON.stringify(next)) setShared("badge.wheelhouse-prs", next);
}

/** A small clickable text link, like "Refresh". */
const _link = (t, id, label, onClick) =>
    div()
        .id(id)
        .flex_none()
        .text_size(11)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click(onClick)
        .child(label);

export default class RepoPullRequests extends View {
    init(_props, cx) {
        this.cache = loadCache();
        this.tab = "main";
        this.expanded = new Set();
        this.folded = new Set();
        this.showDefaults = false;
        this.showNoPr = false;
        this.showParked = false;
        this.showMerged = false;
        this.cardOpen = new Map(); // band key -> the person's open or folded choice
        this.cardAll = new Set(); // bands showing every line, past CARD_ROWS
        this.allChecks = new Set(); // pull requests showing every check, not only those needing attention
        this.quietOpen = false;
        this.activePr = null; // the keyboard's band
        this.cardKeys = [];
        this.filter = "";
        this.input = InputState.new({ placeholder: "Filter PRs, repos and branches" });
        this.input.on("change", (_e, cx) => {
            this.filter = this.input.value();
            cx.notify();
        });
        this.input.on("focus", (_e, cx) => {
            this.typing = true;
            cx.notify();
        });
        this.input.on("blur", (_e, cx) => {
            this.typing = false;
            cx.notify();
        });
        this.keys = cx.focus_handle();
        this.refreshState = new RefreshState();
        this.configAt = 0;
        this.refreshScheduler = new RefreshScheduler({ seconds: refreshSeconds(this.config, 180) });
        this.readGeneration = 0;
        this.seen = false;
        this.lastTerminals = terminals();
        this.windowActive = window()?.active === true;
        this.enter(whereToLook());
        this.initialRead(cx);
        cx.timer.every(1000, (cx) => this.tick(cx));
    }

    /** A first read that does not wait for the one-second timer. */
    initialRead(cx) {
        if (!this.where?.root || !onScreen()) return;
        this.seen = true;
        this.contextChanged = false;
        cx.spawn(async (cx) => {
            if (this.where?.root) this.load(cx);
        });
    }

    /** A new folder or machine: forget what was shown and take what the cache has for it. */
    enter(where) {
        this.where = where;
        this.contextKey = contextKeyOf(where);
        this.loadedContext = null;
        this.lastRaw = {};
        this.readGeneration++;
        this.fetching = new Set();
        this.refreshState.cancel();
        this.loading = false;
        this.contextChanged = true;
        this.error = null;
        this.data = {};
        this.loadedAt = {};
        this.single = this.cache[this.cacheKey("kind")]?.data ?? null;
        if (this.single === null) return;
        for (const tab of ["main", "mine"]) {
            const cached = this.cache[this.cacheKey(tab)];
            if (cached) {
                this.data[tab] = cached.data;
                this.loadedAt[tab] = cached.at;
            }
        }
        if (Object.keys(this.data).length) this.loadedContext = this.contextKey;
    }

    cacheKey(tab) {
        return JSON.stringify([this.where.on, this.where.root, tab === "kind" ? null : this.single, tab]);
    }

    /** Runs every second and is cheap; the `gh` work only starts while the panel is on screen. Not called from `render`,
     * since loading notifies and `render` may not. */
    tick(cx) {
        if (!onScreen()) {
            this.seen = false;
            return;
        }
        const appeared = !this.seen;
        this.seen = true;
        this.refreshState.tick(Date.now(), () => cx.notify());
        const where = whereToLook();
        if (contextKeyOf(where) !== this.contextKey) this.enter(where);
        if (this.contextChanged) {
            this.contextChanged = false;
            this.load(cx);
            cx.notify();
        } else if (appeared && !this.loading) this.refreshScheduler.trigger();
        this.updateBadge();
        if (!this.where?.root) return;
        this.loadConfig(cx);
        this.refreshScheduler.setSeconds(refreshSeconds(this.config, 180));
        const active = window()?.active === true;
        if (focusRegained(this.windowActive, active)) this.refreshScheduler.trigger();
        this.windowActive = active;
        const currentTerminals = terminals();
        if (terminalFinished(this.lastTerminals, currentTerminals, this.where.root)) this.refreshScheduler.trigger();
        this.lastTerminals = currentTerminals;
        if (!this.loading && this.refreshScheduler.due()) this.load(cx);
    }

    updateBadge() {
        // Mirror the current tab. A cached failure in the other tab may already be fixed.
        const failing = new Set(this.shownPrs().filter((pr) => pr.state === "OPEN" && prState(pr) === "fail").map((pr) => pr.url));
        publishBadge(failing.size);
    }

    loadConfig(cx) {
        if (this.configAt && Date.now() - this.configAt < 60000) return;
        this.configAt = Date.now();
        cx.spawn(async (cx) => {
            const text = await readTextFile(`${appHome()}/mods/wheelhouse-prs/config.json`).catch(() => null);
            const refresh = parseRefreshConfig(text ?? "", 180);
            this.config = (() => {
                try {
                    return text ? JSON.parse(text) : {};
                } catch {
                    return {};
                }
            })();
            this.refreshProblem = refresh.problems[0] ?? null;
            this.refreshScheduler.setSeconds(refresh.seconds);
            cx.notify();
        });
    }

    /** One load of the shown tab: never two at once, and a result for a folder that is no longer shown is dropped. */
    load(cx, user = false) {
        if (!this.where?.root || !onScreen()) return;
        const { root, on } = this.where;
        const contextKey = this.contextKey;
        const tab = this.tab;
        if (!this.refreshState.start({ user, first: this.data[tab] === undefined, notify: () => cx.notify() })) return;
        this.refreshScheduler.sweep();
        this.loading = true;
        const pendingBefore = this.loadedContext !== contextKey;
        this.changedThisRead = false;
        const run = ++this.readGeneration;
        cx.spawn(async (cx) => {
            try {
                const work = (async () => {
                    // Mine on a folder of many repositories does not need the folder: its search starts beside the
                    // discovery (which only says whether the folder is one repository).
                    const early = tab === "mine" && this.single === false ? this.searchMine(on) : null;
                    const found = await discover(root, on);
                    if (run !== this.readGeneration) return;
                    if (found.code !== 0) throw Object.assign(new Error(found.stderr || `exit ${found.code}`), found);
                    if (contextKey !== this.contextKey) return;
                    if (!onScreen()) {
                        this.contextChanged = true;
                        return;
                    }
                    const discovery = parseRepos(found.stdout);
                    if (this.single !== discovery.single) {
                        this.data = {};
                        this.lastRaw = {};
                        this.loadedAt = {};
                    }
                    this.single = discovery.single;
                    remember(this.cache, this.cacheKey("kind"), discovery.single);
                    let data;
                    if (discovery.single) data = await this.loadOne(discovery, tab);
                    else if (tab === "mine") data = await this.loadMine(cx, contextKey, early, discovery);
                    else data = await this.loadWorkspace(cx, discovery, root, contextKey);
                    if (run !== this.readGeneration || contextKey !== this.contextKey) return;
                    if (!onScreen() || data?.repos?.some((repo) => repo.status === "loading")) {
                        this.contextChanged = true;
                        return;
                    }
                    if (this.error) this.changedThisRead = true;
                    this.error = null;
                    const raw = JSON.stringify(data);
                    const same = this.lastRaw[tab] === raw && this.loadedContext === contextKey;
                    this.loadedContext = contextKey;
                    this.loadedAt[tab] = Date.now();
                    if (!same) {
                        this.lastRaw[tab] = raw;
                        this.data[tab] = data;
                        this.changedThisRead = true;
                        saveCache(remember(this.cache, this.cacheKey(tab), data));
                    } else if (pendingBefore) this.changedThisRead = true;
                    this.updateBadge();
                })();
                await work;
            } catch (e) {
                if (run === this.readGeneration && contextKey === this.contextKey) {
                    this.error = friendlyError(e, { what: "Reading", follow: true });
                    this.changedThisRead = true;
                    this.loading = false;
                }
            } finally {
                if (run === this.readGeneration) {
                    this.loading = false;
                    const wasBusy = this.refreshState.busy;
                    if (this.refreshState.finish()) {
                        if (this.tab !== tab) this.load(cx, true);
                        else this.refreshScheduler.trigger();
                    }
                    if (this.changedThisRead || wasBusy) cx.notify();
                }
            }
        });
        cx.notify();
    }

    /** Workspace tab: each repository on a feature branch gets its branch's pull request and checks. The rows appear at
     * once as "Looking up…" and fill in as each batch of branches returns. */
    async loadWorkspace(cx, discovery, root, contextKey) {
        const run = this.readGeneration;
        const repos = workspaceRowsFor(discovery, root);
        const data = { repos };
        if (!this.data.main) {
            this.data.main = data;
            this.loadedContext = contextKey;
            cx.notify();
        }
        // Worktrees of one branch share a lookup.
        const jobs = new Map();
        for (const repo of repos) if (repo.status === "loading") jobs.set(lookupKey(repo), repo);
        let fatal = null;
        await inParallel(batches([...jobs.values()], BRANCHES_PER_READ), GH_AT_ONCE, async (batch) => {
            if (fatal || run !== this.readGeneration || contextKey !== this.contextKey || !onScreen()) return;
            const read = branchesQuery(batch);
            const reply = await graphql(read, this.where.on);
            if (run !== this.readGeneration || contextKey !== this.contextKey) return;
            if (reply.err) {
                if ((reply.auth || reply.net) && !fatal) fatal = reply.err;
            }
            const answers = reply.err ? null : readBranches(reply, read.where);
            const keys = new Set(batch.map(lookupKey));
            for (const repo of repos) {
                const key = lookupKey(repo);
                if (!keys.has(key)) continue;
                const found = answers?.get(key) ?? { err: reply.err };
                repo.status = found.pr
                    ? found.pr.state === "OPEN"
                        ? "pr"
                        : "merged"
                    : found.none
                      ? "nopr"
                      : found.notgithub
                        ? "notgithub"
                        : "error";
                repo.pr = found.pr ?? null;
                repo.err = found.err ?? null;
            }
            if (this.data.main === data) cx.notify();
        });
        if (fatal) throw new Error(fatal);
        return data;
    }

    /** Mine's search: every open pull request of the user, without checks. Starts before the folder is known. */
    searchMine(on) {
        const fields = "id,repository,number,title,url,isDraft,updatedAt";
        return gh(["search", "prs", "--author=@me", "--state=open", "--json", fields, "--limit", "1000"], on);
    }

    /** Mine tab on a folder of many repositories: one search for every open pull request of yours, kept to those in the
     * folder's repositories (`data.inFolder`, matched by their remotes), then their checks, a few pull requests per GitHub
     * request. Your pull requests elsewhere on GitHub are neither drawn nor read. */
    async loadMine(cx, contextKey, early = null, discovery = null) {
        const run = this.readGeneration;
        const reply = await (early ?? this.searchMine(this.where.on));
        if (run !== this.readGeneration || contextKey !== this.contextKey) return;
        if (!reply.data) throw new Error(reply.err);
        const allowed = new Set((discovery?.repos ?? []).flatMap((repo) =>
            [repo.slug?.toLowerCase(), ...(repo.heads ?? [])]).filter(Boolean));
        const prs = reply.data
            .filter((raw) => allowed.has(raw.repository?.nameWithOwner?.toLowerCase()))
            .map((raw) => shapePr(raw, null))
            .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
        const data = { prs, inFolder: [...allowed], limited: reply.data.length >= 1000 };
        if (!this.data.mine) {
            this.data.mine = data;
            this.loadedContext = contextKey;
            cx.notify();
        }
        const fatal = await this.readChecks(cx, minePrs(data), contextKey);
        if (fatal) throw new Error(fatal);
        return data;
    }

    /** The checks and review of these pull requests, CHECKS_PER_READ per GitHub request and GH_AT_ONCE at once, by
     * repository. Returns the error that stopped them (no sign-in, no network), or null. */
    async readChecks(cx, prs, contextKey) {
        const run = this.readGeneration;
        const fetching = this.fetching;
        let fatal = null;
        const ordered = this.byRepo(prs)
            .flatMap((group) => group.prs)
            .filter((pr) => pr.id && !pr.checks && !this.fetching.has(pr.url));
        await inParallel(batches(ordered, CHECKS_PER_READ), GH_AT_ONCE, async (batch) => {
            if (fatal || run !== this.readGeneration || contextKey !== this.contextKey || !onScreen()) return;
            for (const pr of batch) fetching.add(pr.url);
            cx.notify();
            const read = await graphql(checksQuery(batch.map((pr) => pr.id)), this.where.on);
            for (const pr of batch) fetching.delete(pr.url);
            if (run !== this.readGeneration || contextKey !== this.contextKey) return;
            if (read.err || read.errors?.length) fatal = read.err ?? read.errors[0].message;
            for (const node of read.data?.nodes ?? []) {
                const pr = batch.find((p) => p.id === node?.id);
                if (!pr) continue;
                applyChecks(pr, shapeNode(node, pr.slug));
            }
            cx.notify();
        });
        return fatal;
    }

    /** The checks and review state of one pull request, by url. Returns an error object, or null when it worked. */
    async fetchChecks(pr, cx) {
        const fetching = this.fetching;
        if (fetching.has(pr.url)) return null;
        fetching.add(pr.url);
        cx.notify();
        try {
            const reply = await gh(
                ["pr", "view", pr.url, "--json", "statusCheckRollup,reviewDecision,headRefName,state,mergeable"],
                this.where.on,
            );
            if (!reply.data) return { message: reply.err, auth: reply.auth, net: reply.net };
            applyChecks(pr, shapePr(reply.data, pr.slug));
            return null;
        } catch (e) {
            return { message: String(e?.message ?? e) };
        } finally {
            fetching.delete(pr.url);
            cx.notify();
        }
    }

    /** Inside one repository, Mine can identify this branch from its own results.
     * Only the Repo tab needs the separate branch and CI queries. */
    async loadOne(discovery, tab) {
        const repo = discovery.repos[0];
        const on = this.where.on;
        if (!repo?.slug) return { none: true, branch: null, here: null, list: [], runs: null };
        const detached = repo.branch === "(detached)";
        const common = { slug: repo.slug, branch: repo.branch, name: lastSegment(repo.path) };
        if (tab === "mine") {
            const args = ["pr", "list", "--repo", repo.slug, "--state", "open", "--author", "@me"];
            const mine = await gh([...args, "--limit", "100", "--json", JSON_FIELDS], on);
            if (!mine.data) throw new Error(mine.err);
            const node = repo.onDefault || detached ? null : branchPr(repo, mine.data);
            return {
                ...common,
                here: node ? shapePr(node, repo.slug) : null,
                list: mine.data.filter((raw) => raw !== node).map((raw) => shapePr(raw, repo.slug)),
                limited: mine.data.length === 100,
            };
        }
        const read = repoQuery(repo.slug, repo.branch, {
            here: !repo.onDefault && !detached,
            number: repo.number,
            open: true,
            runs: Boolean(repo.branch) && !detached,
            page: OPEN_PAGE,
        });
        const reply = await graphql(read, on);
        if (reply.err) throw new Error(reply.err);
        const found = reply.data?.repository;
        if (!found) throw new Error(ghError(reply.errors?.[0]?.message ?? "GitHub did not answer.").message);
        const error = reply.errors?.find((e) => e.path?.[1] !== "ref");
        if (error) throw new Error(error.message);
        const hereNode = branchResult(repo, found, "here");
        const current = hereNode ? shapeNode(hereNode, repo.slug) : null;
        const prs = (found.open?.nodes ?? []).filter(Boolean).map((node) => shapeNode(node, repo.slug));
        return {
            ...common,
            here: current,
            runs: !current && found.ref !== undefined ? suiteRuns(found.ref) : null,
            runsError: reply.errors?.[0]?.message ?? null,
            limited: Boolean(found.open?.pageInfo?.hasNextPage),
            list: prs.filter((p) => p.n !== current?.n),
        };
    }

    /** The pull requests the shown tab lists, for the footer. */
    shownPrs() {
        const data = this.data[this.tab];
        if (!data) return [];
        if (data.repos) return data.repos.map((repo) => repo.pr).filter(Boolean);
        if (data.prs) return minePrs(data);
        return [data.here, ...(data.list ?? [])].filter(Boolean);
    }

    byRepo(prs) {
        const groups = new Map();
        for (const pr of prs) groups.set(pr.slug, [...(groups.get(pr.slug) ?? []), pr]);
        return [...groups].map(([slug, list]) => ({ slug, prs: list }));
    }

    // ---- drawing ----

    /** Whether a filter is typed: every band then shows open, with every matching line. */
    filtering() {
        return Boolean(this.filter.trim());
    }

    /** A pull request as one line of its band: fold chevron, state mark, number (it opens GitHub), title, then its age,
     * or merged, closed or draft. A press shows its facts, checks and links underneath. */
    prLine(t, item) {
        const pr = item.pr,
            state = prState(pr),
            open = this.expanded.has(pr.url),
            look = STATE[state];
        const done = state === "merged" || state === "closed";
        const tail = done ? look.tip.toLowerCase() : pr.draft ? "draft" : pr.updated ? since(pr.updated) : "";
        const line = h_flex()
            .id(`pr-${pr.url}`)
            .h(28)
            .flex_none()
            .mx(4)
            .pl(6)
            .pr(6)
            .gap(7)
            .items_center()
            .rounded(6)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.toggleChecks(pr, cx))
            .child(
                svg(icon(open ? "chevron-down" : "chevron-right"))
                    .size(11)
                    .flex_none()
                    .text_color(t.dim),
            )
            .child(
                div()
                    .id(`state-${pr.url}`)
                    .w(12)
                    .flex_none()
                    .text_size(TEXT.detail)
                    .text_color(t[look.color])
                    .tooltip(this.stateTip(pr, state))
                    .child(look.mark),
            )
            .child(
                div()
                    .id(`num-${pr.url}`)
                    .flex_none()
                    .text_size(TEXT.detail)
                    .text_color(pr.draft || done ? t.dim : t.accent)
                    .cursor_pointer()
                    .hover((s) => s.text_color(t.foreground))
                    .tooltip("Open on GitHub")
                    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                    .on_click((_e, cx) => {
                        cx.stop_propagation();
                        openLink(pr.url);
                    })
                    .child(`#${pr.n}`),
            )
            .child(
                div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(TEXT.name)
                    .text_color(done ? t.muted : t.foreground)
                    .tooltip(pr.title)
                    .child(pr.title),
            )
            .when(Boolean(tail), (el) => el.child(div().flex_none().text_size(TEXT.small).text_color(t.dim).child(tail)));
        return open ? [line, ...this.prDetails(t, item)] : [line];
    }

    /** What a state mark's tooltip says: the state, then the facts behind it. */
    stateTip(pr, state) {
        const facts = [
            countOf(pr, "fail") ? `${checkCount(countOf(pr, "fail"))} failed` : null,
            countOf(pr, "pending") ? `${checkCount(countOf(pr, "pending"))} running` : null,
            pr.review === "CHANGES_REQUESTED" ? "changes requested" : null,
            pr.mergeable === "CONFLICTING" ? "conflicts" : null,
        ].filter(Boolean);
        return [STATE[state].tip, ...facts].join(" · ");
    }

    /** An open pull request's lines: its facts (where, branch, author, review, conflicts, size), its checks (those that
     * need attention, or all once asked), and Open and Copy. */
    prDetails(t, item) {
        const pr = item.pr,
            checks = pr.checks,
            every = this.allChecks.has(pr.url);
        const facts = [
            item.where,
            pr.branch,
            pr.author ? `@${pr.author}` : null,
            REVIEW[pr.review],
            pr.mergeable === "CONFLICTING" ? "conflicts" : null,
            pr.additions || pr.deletions ? `+${pr.additions} −${pr.deletions}` : null,
        ]
            .filter(Boolean)
            .join(" · ");
        const attention = checks?.filter((c) => c.bucket === "fail" || c.bucket === "pending") ?? [];
        const listed = !checks ? [] : every ? checks : attention.slice(0, 5);
        const hidden = checks ? checks.length - listed.length : 0;
        const rows = [];
        if (facts) rows.push(bandLine(t, facts).truncate());
        if (pr.incomplete) rows.push(bandLine(t, "Partial checks · see GitHub for all results", t.ansi3));
        if (!checks) rows.push(bandLine(t, this.fetching.has(pr.url) ? "Loading checks…" : "Checks not read yet"));
        else if (!checks.length) rows.push(bandLine(t, "No checks"));
        else {
            rows.push(bandLine(t, checkSummary(checks)));
            rows.push(...listed.map((check, i) => this.checkLine(t, pr, check, i)));
        }
        rows.push(
            h_flex()
                .flex_none()
                .pl(22)
                .pr(8)
                .pt(2)
                .pb(6)
                .gap(2)
                .items_center()
                .child(linkButton(t, `open-${pr.url}`, OWN("external"), "Open on GitHub", pr.url, () => openLink(pr.url)))
                .child(
                    linkButton(t, `copy-${pr.url}`, icon("files"), "Copy link", "Copy its address", (cx) =>
                        cx.write_to_clipboard(pr.url),
                    ),
                )
                .when(hidden > 0 || (every && checks.length > attention.slice(0, 5).length), (el) =>
                    el.child(
                        linkButton(
                            t,
                            `checks-${pr.url}`,
                            icon(every ? "minus" : "chevron-down"),
                            every ? "Fewer checks" : `All ${checkCount(checks.length)}`,
                            every ? "Only the checks that need attention" : `${checkCount(hidden)} not shown`,
                            (cx) => {
                                if (!this.allChecks.delete(pr.url)) this.allChecks.add(pr.url);
                                cx.notify();
                            },
                        ),
                    ),
                ),
        );
        return rows;
    }

    /** One check under its pull request: its mark and name; a press opens it. */
    checkLine(t, pr, check, i) {
        return h_flex()
            .id(`ck-${pr.url}-${i}`)
            .h(22)
            .flex_none()
            .mx(4)
            .pl(24)
            .pr(8)
            .gap(6)
            .items_center()
            .rounded(6)
            .text_size(TEXT.small)
            .when(Boolean(check.url), (el) =>
                el
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip("Open check")
                    .on_click(() => openLink(check.url)),
            )
            .child(div().w(12).flex_none().text_color(t[BUCKET_COLOR[check.bucket]]).child(MARK[check.bucket]))
            .child(
                div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_color(check.bucket === "fail" ? t.foreground : t.muted)
                    .child(check.name),
            );
    }

    /** A branch with no pull request to show, in its band: still being looked up, none yet, or a read that failed. */
    branchLine(t, item) {
        const said =
            item.kind === "loading" ? "looking up…" : item.kind === "error" ? item.text : "no pull request";
        return h_flex()
            .id(`branch-${item.key}`)
            .h(26)
            .flex_none()
            .mx(4)
            .pl(24)
            .pr(6)
            .gap(6)
            .items_center()
            .text_size(TEXT.small)
            .child(
                div()
                    .w(12)
                    .flex_none()
                    .text_color(item.kind === "error" ? t.ansi1 : t.dim)
                    .child(item.kind === "error" ? "!" : "○"),
            )
            .child(svg(icon("git-branch")).size(11).flex_none().text_color(t.dim))
            .child(div().min_w(0).flex_auto().truncate().text_color(t.muted).tooltip(item.where ?? item.branch).child(item.branch ?? "?"))
            .child(
                div()
                    .flex_none()
                    .max_w(150)
                    .truncate()
                    .text_color(item.kind === "error" ? t.ansi1 : t.dim)
                    .tooltip(said)
                    .child(said),
            );
    }

    /** Whether a band shows its lines: the person's choice, else open while something in it failed, runs, or is still
     * being looked up. A band whose checks are only not read yet stays folded: its head says so. */
    isCardOpen(card) {
        if (this.filtering()) return true;
        const live = (item) =>
            item.kind === "pr" ? ["fail", "pending"].includes(prState(item.pr)) : item.kind === "error" || item.kind === "loading";
        return this.cardOpen.get(card.key) ?? card.items.some(live);
    }

    /** A band's line: fold chevron, the repository's name and owner (or why it is not read), how many of its pull
     * requests are in each state, and their count. */
    cardHead(t, card, open) {
        // Open pull requests by state; those whose checks are not read yet apart, or "reading…" while they are read.
        const tally = { fail: 0, pending: 0, pass: 0, unknown: 0 };
        for (const pr of card.prs) {
            const state = prState(pr);
            if (state in tally) tally[state]++;
        }
        const reading = card.prs.some((pr) => this.fetching.has(pr.url));
        const hint = card.parked ?? card.owner;
        return h_flex()
            .id(`card-head-${card.key}`)
            .h(32)
            .flex_none()
            .pl(8)
            .pr(8)
            .gap(6)
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
                this.cardOpen.set(card.key, !open);
                this.activePr = card.key;
                cx.notify();
            })
            .child(
                svg(icon(open ? "chevron-down" : "chevron-right"))
                    .size(12)
                    .flex_none()
                    .text_color(t.dim),
            )
            .child(
                div()
                    .id(`card-name-${card.key}`)
                    .min_w(Math.min(72, card.name.length * 7))
                    .truncate()
                    .text_size(TEXT.title)
                    .font_semibold()
                    .tooltip(card.slug ?? card.name)
                    .child(card.name),
            )
            .when(Boolean(hint), (el) =>
                el.child(div().min_w(0).max_w(110).truncate().text_size(TEXT.small).text_color(t.dim).child(hint)),
            )
            .child(div().flex_1())
            .children(
                ["fail", "pending", "pass", "unknown"]
                    .filter((state) => tally[state] && !(reading && state === "unknown"))
                    .map((state) =>
                        div()
                            .id(`tally-${card.key}-${state}`)
                            .flex_none()
                            .text_size(TEXT.small)
                            .text_color(t[STATE[state].color])
                            .tooltip(`${tally[state]} · ${STATE[state].tip}`)
                            .child(`${STATE[state].mark}${tally[state]}`),
                    ),
            )
            .when(reading, (el) => el.child(div().flex_none().text_size(TEXT.small).text_color(t.dim).child("reading…")))
            .when(card.prs.length > 0, (el) => el.child(countBadge(t, card.prs.length)));
    }

    /** An open band's lines, most urgent first: CARD_ROWS of them until the person asks for all. */
    cardRows(t, card) {
        const every = this.cardAll.has(card.key) || this.filtering(),
            shown = every ? card.items : card.items.slice(0, CARD_ROWS);
        const rows = shown.flatMap((item) => (item.kind === "pr" ? this.prLine(t, item) : [this.branchLine(t, item)]));
        if (card.items.length > CARD_ROWS && !this.filtering())
            rows.push(
                h_flex()
                    .flex_none()
                    .pl(22)
                    .pt(2)
                    .child(
                        linkButton(
                            t,
                            `card-all-${card.key}`,
                            icon(every ? "minus" : "chevron-down"),
                            every ? "Show fewer" : `Show all ${card.items.length}`,
                            every ? `Back to ${CARD_ROWS}` : `${card.items.length - CARD_ROWS} more`,
                            (cx) => {
                                if (!this.cardAll.delete(card.key)) this.cardAll.add(card.key);
                                cx.notify();
                            },
                        ),
                    ),
            );
        if (!rows.length)
            rows.push(bandLine(t, card.parked ? `Not read: ${card.parked}` : "No feature branch with a pull request here"));
        return rows;
    }

    card(t, card) {
        const open = this.isCardOpen(card);
        this.cardKeys.push(card.key);
        this.shownOpen.set(card.key, open);
        return band(t, `card-${card.key}`, { active: this.activePr === card.key })
            .child(this.cardHead(t, card, open))
            .when(open, (el) => el.child(v_flex().flex_none().pb(4).children(this.cardRows(t, card))));
    }

    /** A folder of many repositories: a band per repository, the urgent first, then the quiet ones folded into one line. */
    cardList(t) {
        const data = this.data[this.tab];
        if (!data) return [emptyLine(this.error ? "" : this.tab === "mine" ? "Searching…" : "Looking for repos…", t)];
        const { cards, quiet } = prCards(data, this.tab, this.filter);
        const items = cards.map((card) => this.card(t, card));
        if (data.limited) items.unshift(bandLine(t, "Showing matches from the first 1,000 results", t.ansi3));
        if (quiet.length) {
            items.push(
                foldLine(t, "quiet-repos", `${plural(quiet.length, "repo")} with no open pull request`, this.quietOpen, (cx) => {
                    this.quietOpen = !this.quietOpen;
                    cx.notify();
                }),
            );
            if (this.quietOpen) items.push(this.quietList(t, quiet));
        }
        if (!items.length)
            items.push(
                emptyLine(
                    this.filtering()
                        ? "No pull request, repo or branch matches."
                        : this.tab === "mine"
                          ? data.inFolder?.length
                              ? "None of your open pull requests is in this folder's repos."
                              : "No open pull requests of yours."
                          : "No git repositories here.",
                    t,
                ),
            );
        return items;
    }

    /** The repositories with no open pull request, as one band of lines: name, owner, and why there is nothing (its
     * branch, a merged pull request, no remote). A merged one's line opens it on GitHub. */
    quietList(t, quiet) {
        return band(t, "quiet-list").child(
            v_flex()
                .flex_none()
                .py(2)
                .children(
                    quiet.map((card) => {
                        const merged = card.prs.find((pr) => pr.state === "MERGED");
                        const why = card.parked ?? (merged ? `#${merged.n} merged` : card.branches.join(", ") || "no pull request");
                        return h_flex()
                            .id(`quiet-${card.key}`)
                            .h(28)
                            .flex_none()
                            .mx(4)
                            .px(8)
                            .gap(6)
                            .items_center()
                            .rounded(6)
                            .when(Boolean(merged), (el) =>
                                el
                                    .cursor_pointer()
                                    .hover((s) => s.bg(t.hover))
                                    .tooltip("Open on GitHub")
                                    .on_click(() => openLink(merged.url)),
                            )
                            .child(
                                div()
                                    .flex_none()
                                    .max_w(150)
                                    .truncate()
                                    .text_size(TEXT.name)
                                    .font_semibold()
                                    .tooltip(card.slug ?? card.name)
                                    .child(card.name),
                            )
                            .when(Boolean(card.owner), (el) =>
                                el.child(div().flex_none().max_w(90).truncate().text_size(TEXT.small).text_color(t.dim).child(card.owner)),
                            )
                            .child(div().flex_1())
                            .child(
                                h_flex()
                                    .flex_none()
                                    .max_w(130)
                                    .gap(4)
                                    .items_center()
                                    .when(!card.parked && !merged && card.branches.length > 0, (el) =>
                                        el.child(svg(icon("git-branch")).size(11).flex_none().text_color(t.dim)),
                                    )
                                    .child(div().min_w(0).truncate().text_size(TEXT.small).text_color(t.dim).tooltip(why).child(why)),
                            );
                    }),
                ),
        );
    }

    /** Inside one repository: one band, with THIS BRANCH (its pull request, or its CI runs when it has none) and OPEN (or
     * MINE) under it. */
    oneRepoCard(t) {
        const data = this.data[this.tab];
        if (!data) return [emptyLine(this.error ? "" : "Reading…", t)];
        if (data.none) return [emptyLine("No GitHub remote.", t)];
        const section = (id, label, count) =>
            sectionHeader(t, { id: `section-${id}`, label, count, hovered: false, onHover: () => {} });
        const here = data.here && prMatches(data.here, this.filter) ? data.here : null;
        const list = data.list.filter((pr) => prMatches(pr, this.filter));
        const rows = [section("here", "THIS BRANCH", here ? 1 : 0)];
        if (here) rows.push(...this.prLine(t, { pr: here, where: null }));
        else if (data.branch) {
            rows.push(bandLine(t, this.filtering() ? "No match on this branch." : `No pull request for ${data.branch}.`));
            if (this.tab === "main" && !this.filtering()) {
                if (data.runsError) rows.push(bandLine(t, `CI runs unavailable: ${data.runsError}`, t.ansi1));
                else if (data.runs) {
                    rows.push(section("runs", "CI RUNS", data.runs.length));
                    if (!data.runs.length) rows.push(bandLine(t, "No CI runs on this branch."));
                    rows.push(...data.runs.map((run, i) => this.runLine(t, run, i)));
                }
            }
        }
        const mine = this.tab === "mine";
        rows.push(section("open-list", mine ? "MINE" : "OPEN", list.length));
        if (data.limited) rows.push(bandLine(t, `Showing the first ${mine ? 100 : OPEN_PAGE} results`, t.ansi3));
        if (!list.length)
            rows.push(
                bandLine(
                    t,
                    this.filtering()
                        ? "No pull request matches."
                        : mine
                          ? "No other open pull requests of yours."
                          : "No other open pull requests.",
                ),
            );
        if (list.length)
            rows.push(...this.cardRows(t, { key: "one", items: list.map((pr) => ({ kind: "pr", key: pr.url, pr, where: null })) }));
        this.cardKeys.push("one");
        return [
            band(t, "card-one", { active: this.activePr === "one" })
                .child(
                    h_flex()
                        .id("card-head-one")
                        .h(32)
                        .flex_none()
                        .pl(10)
                        .pr(8)
                        .gap(6)
                        .items_center()
                        .child(
                            div()
                                .flex_none()
                                .max_w(140)
                                .truncate()
                                .text_size(TEXT.title)
                                .font_semibold()
                                .tooltip(data.slug ?? data.name)
                                .child(data.name ?? data.slug ?? "?"),
                        )
                        .child(
                            h_flex()
                                .flex_auto()
                                .min_w(0)
                                .when(Boolean(data.branch), (el) =>
                                    el.child(branchChip(t, "card-branch", data.branch, data.slug ?? data.branch, () => {}, true)),
                                ),
                        )
                        .child(countBadge(t, (data.here ? 1 : 0) + data.list.length)),
                )
                .child(v_flex().flex_none().pb(4).children(rows)),
        ];
    }

    /** A CI run of the branch's last commit: its mark, name, state and age; a press opens it. */
    runLine(t, run, i) {
        const ok = run.conclusion === "success";
        return h_flex()
            .id(`run-${i}`)
            .h(24)
            .flex_none()
            .mx(4)
            .pl(24)
            .pr(8)
            .gap(6)
            .items_center()
            .rounded(6)
            .text_size(TEXT.small)
            .when(Boolean(run.url), (el) =>
                el
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => openLink(run.url)),
            )
            .child(
                div()
                    .w(12)
                    .flex_none()
                    .text_color(ok ? t.ansi2 : run.conclusion ? t.ansi1 : t.ansi3)
                    .child(ok ? "✓" : run.conclusion ? "✕" : "●"),
            )
            .child(div().flex_1().min_w(0).truncate().child(run.name))
            .child(div().flex_none().text_color(t.dim).child(run.status || run.conclusion || ""))
            .child(div().flex_none().text_color(t.dim).child(run.at ? since(run.at) : ""));
    }

    /** Opens or closes a pull request's lines; on "Mine", its checks load when first asked for. */
    toggleChecks(pr, cx) {
        if (!this.expanded.delete(pr.url)) this.expanded.add(pr.url);
        cx.notify();
        if (pr.checks || this.fetching.has(pr.url)) return;
        const fetching = this.fetching;
        cx.spawn(async (cx) => {
            const failure = await this.fetchChecks(pr, cx);
            if (failure && fetching === this.fetching) {
                this.error = failure.message;
                cx.notify();
            }
        });
    }

    pickTab(id, cx) {
        if (this.tab === id) return;
        this.tab = id;
        this.error = null;
        cx.notify();
        const expired = Date.now() - (this.loadedAt[id] ?? 0) >= this.refreshScheduler.seconds * 1000;
        if (onScreen() && (this.data[id] === undefined || expired)) this.load(cx, true);
    }

    render(cx) {
        const where = whereToLook();
        if (contextKeyOf(where) !== this.contextKey) this.enter(where);
        if (this.contextChanged && onScreen()) {
            this.seen = true;
            this.contextChanged = false;
            const context = this.contextKey;
            cx.timer.after(0, (cx) => {
                if (context === this.contextKey && !this.loading) this.load(cx);
            });
        }
        const t = theme();
        this.cardKeys = [];
        this.shownOpen = new Map(); // band key -> open as drawn, for the keyboard
        let items;
        const state = viewForContext(this.contextKey, this.loadedContext, this.data[this.tab]?.repos ?? [], {
            error: this.error,
            noFolder: !this.where.root,
        });
        if (state.pending) items = [skeleton(t)];
        else if (!this.where.root) items = [emptyLine("No folder: open a terminal, or pick a space with one.", t)];
        else if (state.error && state.rows.length === 0) items = [];
        else if (this.single) items = this.oneRepoCard(t);
        else items = this.cardList(t);

        const space = spaces().find((s) => s.active);
        const follow = readFollow(space?.id);
        const prs = this.shownPrs().filter((pr) => pr.state === "OPEN" || !pr.state);
        const failing = prs.filter((pr) => prState(pr) === "fail").length;
        const chip = this.data[this.tab] ? `${plural(prs.length, "PR")}${failing ? ` · ${failing} failing` : ""}` : null;
        const root = this.where.root;
        // A tab not read yet shows no count rather than 0.
        const counts = this.single
            ? [this.data.main && prCount(this.data.main), this.data.mine && prCount(this.data.mine)]
            : [this.data.main?.repos?.filter((r) => r.pr).length, this.data.mine ? minePrs(this.data.mine).length : undefined];
        return v_flex()
            .id("wheelhouse-prs")
            .size_full()
            .min_h(0)
            .rounded(10)
            .overflow_hidden()
            .bg(t.background)
            .border_1()
            .border_color(t.border)
            .text_color(t.foreground)
            .text_size(13)
            .child(
                panelHeader(t, {
                    lead: h_flex()
                        .w_full()
                        .min_w(0)
                        .gap(8)
                        .items_center()
                        .child(
                            div()
                                .id("panel-title")
                                .flex_none()
                                .font_semibold()
                                .text_size(TEXT.title)
                                .tooltip(root || "PR & CI")
                                .child("PR & CI"),
                        )
                        .when(Boolean(chip), (el) => el.child(countChip(t, chip))),
                    readAt: this.loadedAt[this.tab] ?? 0,
                    busy: this.refreshState.busy,
                    onRefresh: (cx) => this.load(cx, true),
                    refreshIcon: OWN("refresh"),
                }),
            )
            .when(Boolean(this.error), (el) => el.child(panelError(t, this.error)))
            .child(
                h_flex()
                    .flex_none()
                    .px(8)
                    .pt(8)
                    .pb(8)
                    .gap(6)
                    .items_center()
                    .child(
                        h_flex()
                            .id("prs-filter")
                            .flex_1()
                            .min_w(0)
                            .h(30)
                            .px(9)
                            .gap(7)
                            .items_center()
                            .rounded(8)
                            .bg(t.surface)
                            .border_1()
                            .border_color(this.typing ? t.accent : t.border)
                            .cursor_text()
                            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                            .child(svg(icon("search")).size(12).flex_none().text_color(t.dim))
                            .child(Input.new(this.input).h_full().flex_1().min_w(0).text_size(12).text_color(t.foreground)),
                    )
                    .child(
                        followToggle(t, {
                            follow,
                            folder: root ? lastSegment(root) || "/" : "No folder",
                            path: root,
                            machine: this.where.on ?? null,
                            onToggle: (cx) => {
                                writeFollow(space?.id, !follow);
                                this.enter(whereToLook());
                                this.contextChanged = false;
                                this.load(cx, true);
                            },
                        }),
                    ),
            )
            .child(
                h_flex()
                    .flex_none()
                    .px(8)
                    .pb(8)
                    .child(
                        segmented(
                            t,
                            "prs-tabs",
                            [
                                // Inside one repository the tabs hold { here, list }: "Repo" is its open PRs, "Mine" yours.
                                { key: "main", label: this.single ? "Repo" : "Workspace", count: counts[0] ?? null },
                                { key: "mine", label: "Mine", count: counts[1] ?? null },
                            ],
                            this.tab,
                            (key, cx) => this.pickTab(key, cx),
                        ),
                    ),
            )
            .when(Boolean(this.refreshProblem), (el) => el.child(bandLine(t, this.refreshProblem).pl(12)))
            .child(
                v_flex()
                    .id("prs-list")
                    .flex_1()
                    .min_h(0)
                    .px(8)
                    .pb(8)
                    .gap(6)
                    .overflow_y_scrollbar()
                    .track_focus(this.keys)
                    .on_key_down((e, cx) => {
                        if (e.key === "up" || e.key === "down") {
                            this.activePr = moveActive(this.cardKeys, this.activePr, e.key === "up" ? -1 : 1);
                            cx.stop_propagation();
                            cx.notify();
                        } else if ((e.key === "enter" || e.key === "space") && this.activePr) {
                            this.cardOpen.set(this.activePr, !this.shownOpen.get(this.activePr));
                            cx.stop_propagation();
                            cx.notify();
                        } else if (e.key === "escape") {
                            for (const key of this.cardKeys) this.cardOpen.set(key, false);
                            this.activePr = null;
                            cx.stop_propagation();
                            cx.notify();
                        }
                    })
                    .children(items),
            );
    }
}
