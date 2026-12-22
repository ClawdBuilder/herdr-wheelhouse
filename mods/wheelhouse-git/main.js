// Wheelhouse's Changes panel, started as jig-herdr's jig-git (jig-herdr is no longer maintained).
// Every git checkout under the folder the focused terminal is in (or the space's folder: the header's toggle), with their
// changes and what is waiting on origin: a VS Code-style source control list. A main checkout's linked worktrees
// follow it, indented. One shell script per refresh reads them all (see lib.js; on Windows, discover.js); a click on a
// file opens its diff in Better Changes' diff tab (review()).
// Git actions, all in lib.js and each refreshing the list at once: hover buttons stage, unstage
// or discard one file (a discard after an inline confirm) or every file of a section, a message box commits the
// staged files (Commit & Push too), and the branch chip opens the branch picker (picker.js). Fetch and Pull run at once;
// Push and Publish ask first in a dialog that shows the destination git will really use (push.js). There is no Sync: a
// branch both ahead and behind is diverged, where a fast-forward pull always fails. Every network command runs with no
// prompt, under a timeout, and only one action at a time can hold a checkout.

import * as fs from "fs/promises";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { div, svg, View } from "gpui-kit";
import {
    appHome,
    exec,
    focused,
    layout,
    props as modProps,
    openOverlay,
    panes,
    readTextFile,
    run,
    setShared,
    shared,
    spaces,
    terminals,
    theme,
    window,
} from "herdr";
import { readCheckouts } from "./discover.js";
import { shown } from "./layout.js";
import {
    agentPanes,
    agentsByCheckout,
    ago,
    arrangeBands,
    BAND_ROWS,
    badgeText,
    bandRows,
    busyAgents,
    canRun,
    changesToDiscard,
    checkoutsOf,
    commit,
    commitRowStacked,
    commitsToPush,
    conflictMarkers,
    contextKeyOf,
    discardChanges,
    discardFile,
    discardKind,
    fetchRemote,
    filterGroups,
    focusedCheckout,
    groupCheckouts,
    groupRepos,
    holdsLock,
    isDiverged,
    isWindowsPath,
    listed,
    lockOf,
    markResolved,
    mergeScan,
    networkExec,
    optimisticStage,
    panesOn,
    parseConfig,
    parseRepos,
    pickRoot,
    pullFastForward,
    readFollow,
    RUNNING_KEY,
    repoActions,
    sameRepository,
    stageAll,
    stageFile,
    unstageAll,
    unstageFile,
    viewForContext,
    withLock,
    worktreesOf,
    withoutLock,
    writeFollow,
} from "./lib.js";
import { panelError, panelHeader } from "./panel-header.js";
import {
    agentMarks,
    band,
    bandLine,
    branchChip,
    confirmBox,
    countBadge,
    countChip,
    emptyLine,
    fileLabel,
    folderHint,
    foldLine,
    followToggle,
    iconButton,
    lineCounts,
    linkButton,
    moveActive,
    noteLine,
    sectionHeader,
    segmented,
    skeleton,
    statusLine,
    statusMark,
    sumOf,
    syncChip,
    TEXT,
    textButton,
} from "./panel-kit.js";
import { BranchPicker, DONE } from "./picker.js";
import { PushConfirm } from "./push.js";
import {
    focusRegained,
    friendlyError,
    RefreshScheduler,
    RefreshState,
    refreshSeconds,
    terminalFinished,
} from "./refresh.js";

// Herdr can only watch folders on this computer, so a space on another machine is polled. All repos
// take well under a second, so poll often, and at once when a terminal or agent changes state
// (an agent finishing a turn, a command ending): that's when files change.
const NOTE_MS = 12000; // how long an action's result stays under its checkout
const CONFIG_MS = 60000; // how long config.json is trusted before it is read again
const visible = () => {
    const win = window();
    return !!win && win.visible !== false && shown(layout(), "wheelhouse-git");
};
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const OWN = (name) => `mods/wheelhouse-git/${name}.svg`;
const lastSegment = (path) =>
    String(path ?? "")
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop();
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The Discard all confirm, from changesToDiscard's plan: what goes back, what is deleted (by name), and what stays. */
const discardAllText = (repo, { revert, remove, folders }) =>
    [
        `Discard the listed unstaged changes in ${repo.name}?`,
        revert.length
            ? `${plural(revert.length, "file")} go${revert.length === 1 ? "es" : ""} back to what is staged or committed.`
            : null,
        remove.length
            ? `${plural(remove.length, "new file")} ${remove.length === 1 ? "is" : "are"} DELETED from disk: ${listed(remove)}.`
            : null,
        folders.length ? `${listed(folders)} stay${folders.length === 1 ? "s" : ""}: Discard all leaves a folder for you.` : null,
        "Staged changes stay.",
    ]
        .filter(Boolean)
        .join(" ");

// Where to look: the machine, and the folder (the focused terminal's, or the space's when the header says so).
function location(follow) {
    const space = spaces().find((s) => s.active),
        f = focused();
    const on =
        f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : (space?.machine ?? null);
    const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
    const first = panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd;
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const root = pickRoot({
        follow,
        focusedCwd: pane?.cwd || f?.cwd || null,
        spaceFolder: space?.folder || null,
        first,
    });
    // Herdr names a Windows folder with backslashes; git and the checkouts use slashes.
    return { root: isWindowsPath(root) ? root.replace(/\\/g, "/") : root, on, space: space?.id, follow };
}

// The Terminal/Space choice, one for both git panels: Herdr's shared state under FOLLOW (the same key in wheelhouse-prs'
// follow.js) carries it to PR & CI at once and over a restart. A choice made before that, in this mod's localStorage,
// still counts until the next flip.
const FOLLOW = "wheelhouse.follow"; // { [space id]: true (Terminal) | false (Space) }

function followOf(spaceId) {
    const said = shared(FOLLOW)?.[spaceId ?? "none"];
    return typeof said === "boolean" ? said : readFollow(spaceId);
}

function chooseFollow(spaceId, follow) {
    writeFollow(spaceId, follow);
    setShared(FOLLOW, { ...(shared(FOLLOW) ?? {}), [spaceId ?? "none"]: follow });
}

// The Repos | Worktrees switch, kept in the mod's localStorage: Repos unless the person last chose Worktrees.
function readScope() {
    try {
        return localStorage.getItem("scope") === "worktrees" ? "worktrees" : "repos";
    } catch {
        return "repos";
    }
}

function writeScope(scope) {
    try {
        localStorage.setItem("scope", scope);
    } catch {
        // storage full or unavailable: the switch starts on Repos next time
    }
}

// Count for the panel's icon on the activity bar; only on change, since setting re-renders every mod.
function badge(count) {
    const value = { count, tone: "accent" };
    if (JSON.stringify(shared("badge.wheelhouse-git")) !== JSON.stringify(value))
        setShared("badge.wheelhouse-git", value);
}

export default class RepoChanges extends View {
    init(_props, cx) {
        const p = { ...(modProps() ?? {}), ...(_props ?? {}) };
        if (p.picker) {
            // This copy is the branch picker popup, not the panel.
            this.picker = new BranchPicker(p, cx);
            return;
        }
        if (p.push) {
            // This copy is the push confirm dialog, not the panel.
            this.dialog = new PushConfirm(p, cx);
            return;
        }
        this.repos = [];
        this.error = null;
        this.loaded = false;
        this.last = 0;
        this.filter = typeof p.filter === "string" ? p.filter : "";
        // props.root pins the panel to one folder (props.on its machine) instead of following, as a preview does.
        this.pinned =
            typeof p.root === "string" && p.root
                ? { root: p.root.replace(/\\/g, "/"), on: typeof p.on === "string" ? p.on : null }
                : null;
        // props.scope starts the switch on "repos" or "worktrees" whatever was chosen last.
        this.scope = p.scope === "repos" || p.scope === "worktrees" ? p.scope : readScope();
        this.agents = new Map(); // checkout path -> the agents in it, worked out once per render (list())
        this.previewOpen = Array.isArray(p.open) ? p.open : [];
        this.opened = new Set(); // checkouts whose files are shown; files start folded, so every row is one line
        this.fileAll = new Set(); // bands whose person asked for every file row, past BAND_ROWS
        this.cleanOpen = false;
        this.hover = null; // the checkout row under the pointer
        this.activeRepo = null; // the keyboard-active checkout
        this.hoverFile = null; // the file row under the pointer
        this.confirm = null; // { key, kind, plan? }: a discard, or marking a conflict resolved, waiting for its second click
        this.fetching = false; // the header's Fetch every repo
        this.fetchNote = null; // { text, at }: the last Fetch every repo
        this.notes = {}; // path -> { ok, message, at }: the last action's result there
        this.commits = new Map(); // path -> InputState of its commit message
        this.facts = new WeakMap(); // checkout or file object -> what a render needs of it (repoFacts, fileFacts)
        this.config = parseConfig(null);
        this.configAt = 0;
        this.follow = true;
        this.spaceId = undefined;
        this.claimed = new Map(); // token -> { on, paths }: what this copy holds, to release on close
        this.refreshState = new RefreshState();
        this.refreshScheduler = new RefreshScheduler({ seconds: refreshSeconds(this.config) });
        this.readGeneration = 0;
        this.freshNext = false; // a click came during a read: the read after it reads everything too
        this.lastTerminals = terminals();
        this.windowActive = window()?.active === true;
        this.width = 0;
        this.keys = cx.focus_handle();
        this.done = Number(shared(DONE)?.at ?? 0);
        this.view = null;
        this.input = InputState.new({ placeholder: "Filter repos and files" });
        if (this.filter) this.input.set_value(this.filter);
        this.input.on("change", (_e, cx) => {
            this.filter = this.input.value();
            this.rebuildView();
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
        this.initialRead(cx);
        cx.timer.every(1000, (cx) => this.tick(cx));
    }

    /** A first read that does not wait for the one-second timer; the timer only handles later triggers. */
    initialRead(cx) {
        this.locate();
        if (!this.loc?.root || !visible()) return;
        this.loadConfig(cx);
        this.seen = true;
        // This read is the one for the context locate() just found: the first tick must not start a second.
        this.contextChanged = false;
        cx.spawn(async (cx) => {
            if (this.loc?.root && visible()) this.refresh(cx);
        });
    }

    /** The mode and folder to show. A space keeps its own choice, read on every draw since PR & CI can change it. */
    locate() {
        const space = spaces().find((s) => s.active)?.id ?? null;
        this.spaceId = space;
        this.follow = followOf(space);
        const loc = this.pinned ? { ...this.pinned, space, follow: this.follow } : location(this.follow),
            context = contextKeyOf(loc);
        if (context !== this.context) {
            // Another terminal, a `cd`, another space or the other mode. The old rows are dropped at once and the panel
            // shows its skeleton until the read for this context lands; everything belonging to the old folder is forgotten.
            this.context = context;
            this.readGeneration++;
            this.refreshState.cancel();
            this.lastRead = null;
            this.queued = null;
            this.repos = [];
            this.loading = false;
            this.loadedContext = null;
            this.view = null;
            this.loaded = false;
            this.switching = true;
            badge(0);
            this.error = null;
            this.opened = new Set();
            this.confirm = null;
            this.notes = {};
            this.fetchNote = null;
            this.last = 0;
            this.contextChanged = true;
        }
        this.loc = loc;
        return context;
    }

    setFollow(follow, cx) {
        this.follow = follow;
        chooseFollow(this.spaceId, follow);
        this.last = 0;
        this.refreshScheduler.trigger();
        cx.notify();
    }

    loadConfig(cx) {
        if (this.configAt && Date.now() - this.configAt < CONFIG_MS) return;
        this.configAt = Date.now();
        cx.spawn(async (cx) => {
            const text = await readTextFile(`${appHome()}/mods/wheelhouse-git/config.json`).catch(() => null);
            this.config = parseConfig(text);
            this.refreshScheduler.setSeconds(refreshSeconds(this.config));
            cx.notify();
        });
    }

    // Cheap check every second; the git work only runs while the panel is in view.
    // Not from render: refresh notifies, and render may not.
    tick(cx) {
        if (!visible()) {
            this.seen = false;
            return;
        }
        this.refreshState.tick(Date.now(), () => cx.notify());
        const previous = this.context;
        this.locate();
        const appeared = !this.seen;
        this.seen = true;
        this.loadConfig(cx);
        if (this.context !== previous || this.contextChanged) {
            this.contextChanged = false;
            this.refresh(cx);
            cx.notify();
        } else if (appeared && !this.loading) this.refreshScheduler.trigger();
        const done = shared(DONE);
        if (done && done.at > this.done) {
            // The branch picker or a push finished: say so under it, and read that checkout again now.
            this.done = done.at;
            this.notes[done.path] = { ok: true, message: done.message, at: Date.now() };
            this.last = 0;
            if (this.repos.some((repo) => repo.path === done.path)) this.refresh(cx, false, false, done.path);
            cx.notify();
        }
        const now = Date.now(),
            stale = Object.entries(this.notes).filter(([, n]) => n.ok && now - n.at > NOTE_MS);
        if (stale.length) {
            for (const [path] of stale) delete this.notes[path];
            cx.notify();
        }
        if (this.fetchNote && now - this.fetchNote.at > NOTE_MS) {
            this.fetchNote = null;
            cx.notify();
        }
        this.makeCommitBoxes(cx);
        if (!this.loc?.root) return;
        const active = window()?.active === true;
        if (focusRegained(this.windowActive, active)) this.refreshScheduler.trigger();
        this.windowActive = active;
        const currentTerminals = terminals();
        if (terminalFinished(this.lastTerminals, currentTerminals, this.loc?.root)) this.refreshScheduler.trigger();
        this.lastTerminals = currentTerminals;
        if (!this.loading && this.refreshScheduler.due()) this.refresh(cx, false, this.refreshScheduler.isBackstop());
    }

    // A commit message box for each checkout with staged files. Input states are made here, never in render.
    makeCommitBoxes(cx) {
        let made = false;
        for (const repo of this.repos ?? []) {
            if (!repo.staged || this.commits.has(repo.path)) continue;
            const state = InputState.new({ placeholder: "Commit message" }),
                hasMessage = { value: false };
            state.on("change", (_e, cx) => {
                const has = Boolean(state.value().trim());
                if (has !== hasMessage.value) {
                    hasMessage.value = has;
                    cx.notify();
                }
            });
            state.on("submit", (_e, cx) => {
                const now = this.repos.find((r) => r.path === repo.path);
                if (now) this.commitNow(cx, now);
            });
            this.commits.set(repo.path, state);
            made = true;
        }
        if (made) cx.notify();
    }

    /** Every checkout on screen, linked worktrees included: a read a trigger starts reads each of them again. */
    targetList() {
        return (this.repos ?? []).map((repo) => repo.path).join("\n");
    }

    visibleTargets() {
        if (!this.loaded || !this.repos?.length) return "";
        return this.targetList();
    }

    refresh(cx, user = false, full = false, only = null) {
        if (!user && !visible()) {
            this.seen = false;
            this.freshNext = true;
            return;
        }
        const { root, on } = this.loc,
            context = this.context;
        if (!root) {
            this.error = "No folder";
            this.switching = false;
            this.loading = false;
            return;
        }
        if (!this.refreshState.start({ user, first: !this.repos, notify: () => cx.notify() })) {
            // An action's read must not be lost behind a read already running, which may predate the action: it runs next.
            if (only) for (const path of only.split("\n")) (this.queued ??= new Set()).add(path);
            if (user) this.freshNext = true;
            return;
        }
        this.refreshScheduler.sweep();
        this.loading = true;
        const pendingBefore = this.loadedContext !== context;
        const errorBefore = Boolean(this.error);
        const busyBefore = this.refreshState.busy || this.switching;
        this.changedThisRead = false;
        const run = ++this.readGeneration;
        const targets = only ?? (full ? "" : this.visibleTargets());
        // A read nobody asked for may keep what an earlier read found in a checkout that shows no change since
        // (discover.js); a click, an action's read and the read a click queued read everything.
        const background = !user && only === null && !this.freshNext;
        this.freshNext = false;
        cx.spawn(async (cx) => {
            try {
                const r = await readCheckouts(exec, fs, root, targets, on, background);
                if (run !== this.readGeneration || context !== this.context) return;
                if (r.code !== 0) throw Object.assign(new Error(r.stderr || `exit ${r.code}`), r);
                const whole = targets === "";
                const same = only === null && this.lastRead?.targets === targets && this.lastRead.stdout === r.stdout;
                if (same) {
                    this.loadedContext = context;
                    this.loaded = true;
                    this.error = null;
                    this.switching = false;
                    this.last = Date.now();
                    if (pendingBefore || errorBefore || busyBefore) this.changedThisRead = true;
                    return;
                }
                const queued = this.queued,
                    shown = new Map(this.repos.map((repo) => [repo.path, repo]));
                // A checkout an action just changed keeps the rows it shows (an optimistic stage) until its own read lands.
                const scanned = parseRepos(r.stdout, root).map((repo) =>
                    queued?.has(repo.path) && shown.has(repo.path) ? shown.get(repo.path) : repo,
                );
                this.changedThisRead = true;
                this.repos = whole ? scanned : mergeScan(this.repos, scanned);
                this.lastRead = { targets: whole ? this.targetList() : targets, stdout: r.stdout };
                if (this.previewOpen?.length) {
                    const wanted = new Set(this.previewOpen);
                    for (const repo of this.repos)
                        if (wanted.has(repo.name) || wanted.has(repo.path)) this.opened.add(repo.path);
                    this.previewOpen = null;
                }
                this.loadedRoot = root;
                this.loadedContext = context;
                this.rebuildView();
                this.error = null;
                this.loaded = true;
                this.switching = false;
                badge(this.repos.filter((x) => x.files.length).length);
            } catch (e) {
                if (run === this.readGeneration && context === this.context) {
                    this.error = friendlyError(e, { what: "Reading", follow: true });
                    this.switching = false;
                }
            } finally {
                if (run === this.readGeneration) {
                    this.loading = false;
                    const wasBusy = this.refreshState.busy || this.switching;
                    const again = this.refreshState.finish();
                    this.last = again ? 0 : Date.now();
                    if (again) this.refreshScheduler.trigger();
                    if (this.changedThisRead || wasBusy) cx.notify();
                    this.changedThisRead = false;
                    const queued = this.queued;
                    this.queued = null;
                    if (queued) this.refresh(cx, false, false, [...queued].join("\n"));
                }
            }
        });
    }

    /**
     * Herdr's exec on the space's machine, as the actions in lib.js take it. `env` and `timeout` go through one `sh`:
     * Herdr's own exec takes neither, and a network command must never wait on a prompt.
     */
    git() {
        const on = this.loc?.on ?? null;
        return networkExec(exec, on);
    }

    /** An agent working or blocked in a checkout, for the refusals of the actions that change its branch. */
    busy(repo) {
        return busyAgents(
            repo.path,
            panesOn(panes(), spaces(), this.loc?.on ?? null),
            this.repos.map((r) => r.path),
        );
    }

    /** Herdr's exec failure as one line: a stopped command says it was stopped. */
    failure(e, what) {
        return friendlyError(e, { what, follow: true });
    }

    /** What runs in this checkout (or in any of `paths`) now, from any copy of this mod (the panel and the push dialog
     * share the lock), or null. */
    lock(repo, paths = [repo.path]) {
        const locks = this.locks ?? shared(RUNNING_KEY) ?? {};
        // A render asks this for every checkout, and the map is nearly always empty: then there is nothing to look up.
        return Object.keys(locks).length ? lockOf(locks, this.loc?.on ?? null, paths) : null;
    }

    /** Takes this checkout's lock, or the lock of every checkout in `paths` (a network action holds its whole repository:
     * sameRepository), in one synchronous check-then-set. Mods share one JS runtime, so no other copy can claim between
     * the read and the write; the immediate re-read keeps a defensive check. */
    async hold(repo, what, paths = [repo.path]) {
        const on = this.loc?.on ?? null,
            locks = shared(RUNNING_KEY) ?? {};
        if (lockOf(locks, on, paths)) return null;
        const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        setShared(RUNNING_KEY, withLock(locks, on, paths, what, Date.now(), token));
        if (!holdsLock(shared(RUNNING_KEY) ?? {}, on, paths, token)) return null;
        this.claimed.set(token, { on, paths });
        return token;
    }

    /** Releases only this copy's claim, on the machine it claimed on (the panel may have switched folders since). */
    release(repo, token) {
        const claim = this.claimed.get(token);
        this.claimed.delete(token);
        const on = claim?.on ?? this.loc?.on ?? null;
        setShared(
            RUNNING_KEY,
            withoutLock(shared(RUNNING_KEY) ?? {}, on, claim?.paths ?? repo.path, Date.now(), token ?? null),
        );
    }

    /** A claim whose liveness could not be checked stays: after a folder switch its machine is in the claim. */
    releaseAll() {
        for (const [token, claim] of this.claimed)
            setShared(RUNNING_KEY, withoutLock(shared(RUNNING_KEY) ?? {}, claim.on, claim.paths, Date.now(), token));
        this.claimed.clear();
    }

    /** Runs one action in a checkout, notes a failure (or, unless quiet, the result, or a result that asks to be seen:
     * `notice`) under it, and reads again at once. `after` runs when it succeeded, still in this action's task. One
     * action per checkout, never on a row that still shows another folder; `paths` are the checkouts it holds, a
     * network action every checkout of its repository. */
    act(cx, repo, fn, quiet = false, what = "Working", after = null, paths = [repo.path]) {
        this.locks = shared(RUNNING_KEY) ?? {};
        if (!canRun(this.switching, this.lock(repo, paths))) return;
        const git = this.git(),
            context = this.context;
        cx.spawn(async (cx) => {
            const token = await this.hold(repo, what, paths);
            if (!token) return;
            let r;
            try {
                r = await fn(git);
            } catch (e) {
                r = { ok: false, message: this.failure(e, what) };
            }
            this.release(repo, token);
            if (context === this.context) {
                if (!r.ok || !quiet || r.notice) {
                    this.notes[repo.path] = { ...r, at: Date.now() };
                    if (r.ok && !r.notice) {
                        const at = this.notes[repo.path].at;
                        cx.timer.after(4000, (cx) => {
                            if (this.notes[repo.path]?.at === at) {
                                delete this.notes[repo.path];
                                cx.notify();
                            }
                        });
                    }
                } else delete this.notes[repo.path];
                this.last = 0;
                this.refresh(cx, false, false, repo.path);
                if (r.ok && after) after(cx);
            }
            cx.notify();
        });
        cx.notify();
    }

    configNetwork() {
        return {
            remote: this.config.remote,
            timeout: Math.max(5, this.config.networkTimeoutSeconds) * 1000,
        };
    }

    /** The push confirm: the branch, where it really goes, and the commits that will go, computed before anything runs. */
    openPush(cx, repo, what = "push") {
        const repository = sameRepository(this.repos, repo);
        if (!canRun(this.switching, this.lock(repo, repository))) return;
        const git = this.git(),
            context = this.context,
            network = this.configNetwork();
        cx.spawn(async (cx) => {
            let r;
            try {
                r = await commitsToPush(git, { checkout: repo.path, remote: network.remote });
            } catch (e) {
                r = { ok: false, message: this.failure(e, "Reading the commits") };
            }
            if (context !== this.context) return;
            if (!r.ok) {
                this.notes[repo.path] = { ok: false, message: r.message, at: Date.now() };
                cx.notify();
                return;
            }
            openOverlay({
                mod: "wheelhouse-git",
                kind: "dialog",
                width: 440,
                props: {
                    push: {
                        on: this.loc?.on ?? null,
                        path: repo.path,
                        name: repo.name,
                        branch: r.branch,
                        remote: r.remote,
                        target: r.target,
                        targetBranch: r.targetBranch,
                        mode: r.mode,
                        reason: r.reason,
                        base: r.base,
                        commits: r.commits,
                        count: r.count,
                        more: r.more,
                        others: this.repos.map((x) => x.path),
                        repository,
                        timeout: network.timeout,
                        what,
                        // git is read again before the command: a `git switch` here must not be pushed silently.
                        expect: { branch: r.branch, remote: r.remote, target: r.target, mode: r.mode },
                    },
                },
            });
        });
        cx.notify();
    }

    commitNow(cx, repo, alsoPush = false) {
        const state = this.commits.get(repo.path),
            message = state?.value() ?? "";
        if (!message.trim() || !repo.staged || !canRun(this.switching, this.lock(repo))) return;
        this.act(
            cx,
            repo,
            async (git) => {
                const r = await commit(git, { checkout: repo.path, message });
                if (r.ok) state?.set_value("");
                return r;
            },
            false,
            "Committing",
            // The confirm reads the commits when it opens, after the commit.
            alsoPush ? (cx) => this.openPush(cx, repo, "commit-push") : null,
        );
    }

    /** One button-triggered action that touches the network. Fetch and pull run at once; push and publish ask first,
     * since they write to the remote. */
    syncNow(cx, repo, what) {
        if (this.switching) return;
        const network = this.configNetwork(),
            remote = network.remote,
            busy = this.busy(repo),
            repository = sameRepository(this.repos, repo);
        if (what === "fetch")
            return this.act(
                cx,
                repo,
                (git) => fetchRemote(git, { checkout: repo.path, remote, busy, ...network }),
                false,
                "Fetching",
                null,
                repository,
            );
        if (what === "pull")
            return this.act(
                cx,
                repo,
                (git) => pullFastForward(git, { checkout: repo.path, busy, ...network }),
                false,
                "Pulling",
                null,
                repository,
            );
        // The dialog reads the real push target and shows it; `what` only names a commit-and-push.
        return this.openPush(cx, repo, what);
    }

    // A click on a file: its working-tree diff in Better Changes' diff tab, driven as Better Changes' own sidebar drives
    // it (better-changes/views/diff.js pick()). The pick goes into that mod's shared "better-changes.diff-tabs" entry for
    // this space, which the tab follows; then the tab is renamed and selected, or made once with the same props.
    review(repo, file) {
        // Better Changes lists the files inside an untracked folder, never the folder, so it has nothing to show for one.
        if (this.switching || file.path.endsWith("/")) return;
        const space = this.loc.space,
            source = { cwd: repo.path, on: this.loc.on ?? null },
            name = file.path.split("/").pop();
        // Better Changes' choice for a file in both lists, as its `open:` command makes it: the change not staged yet.
        const scope = file.status === "U" ? "conflict" : file.unstaged ? "unstaged" : "staged";
        // The tab shows a pick only when its context is the JSON of the source it follows, key order included.
        const selection = {
            context: JSON.stringify(source),
            root: repo.path,
            on: source.on,
            path: file.path,
            scope,
            at: Date.now(),
        };
        const tabs = new Set((spaces().find((s) => s.id === space)?.tabs ?? []).map((t) => t.id));
        const tab = panes().find((p) => p.mod === "better-changes" && tabs.has(p.tab))?.tab;
        const entries = shared("better-changes.diff-tabs") ?? {},
            old = entries[space];
        // A tab asked for in the last 1.5 s (Better Changes' own wait) is still opening: a quick second click retargets it.
        const opening = !tab && old?.pending && Date.now() - old.pending < 1500;
        // Its sidebar highlights the row of the file its tab shows.
        setShared("better-changes.selection", selection);
        setShared("better-changes.diff-tabs", {
            ...entries,
            [space]: { source, selection, pending: tab ? null : opening ? old.pending : Date.now() },
        });
        if (tab) {
            run("tab.rename", { id: tab, name });
            run("tab.select", { id: tab });
        } else if (!opening)
            run("tab.new", {
                space,
                name,
                mod: "better-changes",
                props: { mode: "diff", space, source, selection },
            });
    }

    /** The branch picker, as a popup at the pointer. */
    openPicker(repo) {
        if (this.switching) return;
        openOverlay({
            mod: "wheelhouse-git",
            kind: "popup",
            width: 360,
            height: 440,
            props: {
                picker: {
                    on: this.loc.on,
                    path: repo.path,
                    name: repo.name,
                    others: this.repos.map((r) => r.path),
                },
            },
        });
    }

    /** Whether a band shows its files: the person's choice, else open when it has changes, as VS Code opens each repo; in
     * the Repos view, also when one of the worktrees listed inside it has changes. */
    isOpen(repo) {
        if (this.opened.has(repo.path)) return true;
        const changed = repo.files.length > 0 || (this.listedWorktrees?.get(repo.path) ?? []).some((w) => w.files.length > 0);
        return changed && !this.shut?.has(repo.path);
    }

    /** Open or fold one band and remember it, so a band with changes the person folded stays folded. */
    setOpen(path, open) {
        this.shut ??= new Set();
        if (open) {
            this.opened.add(path);
            this.shut.delete(path);
        } else {
            this.opened.delete(path);
            this.shut.add(path);
        }
    }

    /** The header's fold-all: fold every band (and the clean line), or, when none is open, open every band that has
     * changes. */
    foldAll(cx) {
        const bands = this.bands ?? [],
            fold = bands.some((repo) => this.isOpen(repo));
        for (const repo of bands)
            this.setOpen(
                repo.path,
                !fold && (repo.files.length > 0 || (this.listedWorktrees?.get(repo.path) ?? []).some((w) => w.files.length > 0)),
            );
        if (fold) this.cleanOpen = false;
        cx.notify();
    }

    /** Flip the checkbox at once, then run the git action and re-read only this checkout. */
    stageClick(cx, repo, file, staged) {
        this.repos = mergeScan(this.repos, [optimisticStage(repo, [file.path], staged)]);
        this.rebuildView();
        cx.notify();
        const args = { checkout: repo.path, file: file.path };
        this.act(
            cx,
            repo,
            (git) => (staged ? stageFile(git, args) : unstageFile(git, args)),
            true,
            staged ? "Staging" : "Unstaging",
        );
    }

    // A file row in a band's MERGE CHANGES, STAGED or CHANGES section (`section`: "conflicts", "staged" or "changes"),
    // and under it the confirm waiting for its second click: a discard under a CHANGES row, marking a conflict resolved
    // while its file holds conflict markers under a MERGE CHANGES row. `blocked`: the band's checkout is busy or the rows
    // still show another folder, worked out once per band.
    fileRows(t, repo, f, section, blocked) {
        const { key, name, dir, folder, kind } = this.fileFacts(repo, f),
            staged = section === "staged",
            rowKey = `${section}:${key}`;
        const mark = statusMark(t, f.status);
        const counts = lineCounts(t, f.added, f.removed);
        // The hover buttons are made for the row under the pointer only: each costs a score of element calls per render.
        // A conflict offers only Stage, which marks it resolved: unstaging it would drop the conflict.
        const actions = () =>
            section === "conflicts"
                ? [
                      iconButton(
                          t,
                          `resolve-${key}`,
                          ICON("plus"),
                          "Mark resolved (stage)",
                          (cx) => this.resolveClick(cx, repo, f),
                          blocked,
                      ),
                  ]
                : staged
                  ? [
                        iconButton(
                            t,
                            `unstage-${key}`,
                            ICON("minus"),
                            "Unstage",
                            (cx) => this.stageClick(cx, repo, f, false),
                            blocked,
                        ),
                    ]
                  : [
                        iconButton(
                            t,
                            `stage-${key}`,
                            ICON("plus"),
                            "Stage",
                            (cx) => this.stageClick(cx, repo, f, true),
                            blocked,
                        ),
                        // An untracked folder is not one file to restore.
                        folder
                            ? null
                            : iconButton(
                                  t,
                                  `discard-${key}`,
                                  OWN("discard"),
                                  kind === "delete" ? "Delete this new file…" : "Discard changes…",
                                  (cx) => {
                                      this.confirm = { key, kind };
                                      cx.notify();
                                  },
                                  blocked,
                              ),
                    ].filter(Boolean);
        const row = h_flex()
            .id(`file-${rowKey}`)
            .h(24)
            .flex_none()
            .mx(4)
            .pl(24)
            .pr(4)
            .gap(6)
            .items_center()
            .rounded(5)
            .hover((s) => s.bg(t.hover))
            .on_hover((on, cx) => {
                this.hoverFile = on ? rowKey : this.hoverFile === rowKey ? null : this.hoverFile;
                cx.notify();
            })
            // An untracked folder has no diff to open (review() says why), so only a file row is a link. A staged row
            // shows what is staged, even when the file has later changes too.
            .when(!folder, (el) =>
                el.cursor_pointer().on_click(() => this.review(repo, staged ? { ...f, unstaged: false } : f)),
            )
            .child(
                div()
                    .w(12)
                    .flex_none()
                    .text_size(TEXT.detail)
                    .font_semibold()
                    .text_color(mark.color)
                    .child(mark.letter),
            )
            .child(
                h_flex()
                    .id(`name-${rowKey}`)
                    .flex_1()
                    .min_w(0)
                    .gap(6)
                    .items_center()
                    .tooltip(`${mark.tip} · ${f.path}`)
                    .child(div().min_w(0).truncate().text_size(TEXT.name).text_color(t.foreground).child(name))
                    .when(Boolean(dir), (el) =>
                        el.child(
                            div().flex_1().min_w(0).truncate().text_size(TEXT.detail).text_color(t.dim).child(dir),
                        ),
                    ),
            )
            .when(Boolean(counts), (el) => el.child(counts))
            .when(this.hoverFile === rowKey, (el) => el.children(actions()));
        const waiting = this.confirm?.key === key ? this.confirm : null,
            cancel = (cx) => {
                this.confirm = null;
                cx.notify();
            };
        if (section === "conflicts" && waiting?.kind === "resolve")
            return [
                row,
                confirmBox(
                    t,
                    `resolve-${key}`,
                    `${f.path} still holds conflict markers (<<<<<<< and >>>>>>>). Mark it resolved as it is? The next commit takes it so.`,
                    "Mark resolved",
                    (cx) => {
                        this.confirm = null;
                        this.resolveNow(cx, repo, f);
                    },
                    cancel,
                ),
            ];
        if (section !== "changes" || !waiting || waiting.kind === "resolve") return [row];
        const text =
            kind === "delete"
                ? `${f.path} is not in the last commit: it will be DELETED from disk.`
                : `Discard unstaged edits to ${f.path}? Staged changes stay.`;
        return [
            row,
            confirmBox(
                t,
                `discard-${key}`,
                text,
                kind === "delete" ? "Delete file" : "Discard",
                (cx) => {
                    this.confirm = null;
                    this.act(
                        cx,
                        repo,
                        (git) => discardFile(git, { checkout: repo.path, file: f.path, expect: kind }),
                        false,
                        "Discarding",
                    );
                },
                cancel,
            ),
        ];
    }

    /** Stage on a MERGE CHANGES row: `git add` marks the conflict resolved. While its file still holds conflict markers
     * that waits for a confirm under the row; otherwise it runs at once. */
    resolveClick(cx, repo, f) {
        if (this.switching) return;
        const git = this.git(),
            context = this.context,
            { key } = this.fileFacts(repo, f);
        cx.spawn(async (cx) => {
            let marked = true;
            try {
                marked = (await conflictMarkers(git, { checkout: repo.path, files: [f.path] })).length > 0;
            } catch {
                // Unread is treated as marked: the confirm asks rather than resolve a file nobody looked at.
            }
            if (context !== this.context) return;
            if (!marked) return this.resolveNow(cx, repo, f);
            this.confirm = { key, kind: "resolve" };
            cx.notify();
        });
    }

    /** Marks a conflict resolved as its file is now (markResolved). */
    resolveNow(cx, repo, f) {
        this.act(cx, repo, (git) => markResolved(git, { checkout: repo.path, file: f.path }), false, "Staging");
    }

    /** The message box and Commit at the foot of a band with changes. Its ▾ offers Commit & Push when there is a remote. */
    commitBox(t, repo) {
        const state = this.commits.get(repo.path);
        const ready = Boolean(state?.value().trim()) && repo.staged > 0 && !this.lock(repo) && !this.switching;
        const menu = Boolean(repo.remote) && this.commitMenu === repo.path;
        const tip = repo.staged
            ? `Commit the ${plural(repo.staged, "staged file")} (git commit -m) · Ctrl+Enter`
            : "Stage files to commit them";
        // The message box is made once a file is staged (makeCommitBoxes); until then its place says what to do.
        const field = div()
            .id(`message-${repo.path}`)
            .h(28)
            .px(8)
            .flex()
            .items_center()
            .rounded(6)
            .border_1()
            .border_color(t.border)
            .bg(t.background)
            .text_size(12)
            .when(Boolean(state), (el) =>
                el
                    .cursor_text()
                    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                    .child(Input.new(state).h_full().w_full().text_size(12).text_color(t.foreground)),
            )
            .when(!state, (el) => el.text_color(t.dim).child("Stage files to commit"));
        const press = (id, onClick) =>
            h_flex()
                .id(id)
                .h_full()
                .items_center()
                .when(ready, (el) =>
                    el
                        .cursor_pointer()
                        // A darker shade of the button's own colour: the theme's text colour on it, faint.
                        .hover((s) => s.bg(`${t.solid_foreground}1f`))
                        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                        .on_click((_e, cx) => {
                            cx.stop_propagation();
                            onClick(cx);
                        }),
                );
        const button = h_flex()
            .flex_none()
            .h(28)
            .rounded(6)
            .overflow_hidden()
            .bg(t.solid)
            .text_color(t.solid_foreground)
            .text_size(TEXT.detail)
            .font_semibold()
            .when(!ready, (el) => el.opacity(0.45))
            .child(
                press(`commit-${repo.path}`, (cx) => this.commitNow(cx, repo))
                    .px(12)
                    .tooltip(tip)
                    .child("Commit"),
            )
            .when(Boolean(repo.remote), (el) =>
                el.child(div().w(1).h(16).bg(t.solid_foreground).opacity(0.3)).child(
                    press(`commit-more-${repo.path}`, (cx) => {
                        this.commitMenu = menu ? null : repo.path;
                        cx.notify();
                    })
                        .px(6)
                        .tooltip("More ways to commit")
                        .child(svg(ICON("chevron-down")).size(11)),
                ),
            );
        // Below 360 px the message gets its own line, with the button under it at the right.
        const stacked = commitRowStacked(this.width);
        return v_flex()
            .flex_none()
            .px(10)
            .pt(6)
            .gap(6)
            .on_key_down((e, cx) => {
                if (e.key === "enter" && (e.modifiers.control || e.modifiers.platform)) {
                    cx.stop_propagation();
                    this.commitNow(cx, repo);
                }
            })
            .child(
                stacked
                    ? v_flex().gap(6).child(field).child(h_flex().justify_end().child(button))
                    : h_flex().gap(6).items_center().child(field.flex_1().min_w(0)).child(button),
            )
            .when(menu, (el) =>
                el.child(
                    h_flex()
                        .justify_end()
                        .child(
                            textButton(
                                t,
                                `commit-push-${repo.path}`,
                                "Commit & Push…",
                                (cx) => {
                                    this.commitMenu = null;
                                    this.commitNow(cx, repo, true);
                                },
                                false,
                                !ready,
                                "Commit, then confirm the push",
                            ),
                        ),
                ),
            );
    }

    /** Stage or unstage every file of a checkout: flip the rows at once, then run git and re-read only that checkout. */
    stageEvery(cx, repo, staged) {
        const paths = repo.files.filter((f) => (staged ? f.unstaged : f.staged)).map((f) => f.path);
        this.repos = mergeScan(this.repos, [optimisticStage(repo, paths, staged)]);
        this.rebuildView();
        cx.notify();
        this.act(
            cx,
            repo,
            (git) => (staged ? stageAll(git, { checkout: repo.path }) : unstageAll(git, { checkout: repo.path })),
            true,
            staged ? "Staging" : "Unstaging",
        );
    }

    /** One checkout as a raised, rounded band: its line, and when open its sections and commit box; the last action's
     * result sits at its foot. A worktree whose main checkout is the band above it is indented under it. */
    repoBand(t, repo, { nested = false, focused = false, worktrees = [] } = {}) {
        const open = this.isOpen(repo),
            note = this.notes[repo.path];
        return band(t, `band-${repo.path}`, { active: this.activeRepo === repo.path, nested })
            .child(this.bandHead(t, repo, this.lock(repo), open, focused, worktrees))
            .when(open, (el) => el.child(this.bandBody(t, repo, worktrees)))
            .when(Boolean(note), (el) =>
                el.child(
                    noteLine(t, `note-${repo.path}`, note, (cx) => {
                        delete this.notes[repo.path];
                        cx.notify();
                    }),
                ),
            );
    }

    /** What a band shows of a checkout that only a read changes, worked out once per checkout object (a read or a
     * filter makes new ones): Herdr's engine spends microseconds on each split, regex and filter, for every band, on
     * every render. */
    repoFacts(repo) {
        let facts = this.facts.get(repo);
        if (facts) return facts;
        const branch = repo.detached ? `detached at ${repo.head?.hash ?? "?"}` : repo.branch;
        const where = repo.upstream
            ? repo.gone
                ? `${repo.upstream} is gone`
                : `tracks ${repo.upstream}`
            : "no upstream";
        facts = {
            actions: repoActions(repo),
            hint: folderHint(repo),
            label: repo.folder || lastSegment(repo.path),
            nameTip: repo.worktreeOf ? `${repo.path} · worktree of ${lastSegment(repo.worktreeOf)}` : repo.path,
            branch,
            branchTip: `${branch} · ${where} · click to switch or make a branch`,
            conflicts: repo.files.filter((f) => f.conflict),
            staged: repo.files.filter((f) => f.staged),
            changes: repo.files.filter((f) => f.unstaged),
        };
        this.facts.set(repo, facts);
        return facts;
    }

    /** The same for a changed file: its row's keys, its name and folder, and what a discard would do. */
    fileFacts(repo, f) {
        let facts = this.facts.get(f);
        if (facts) return facts;
        const { name, dir } = fileLabel(f.path);
        facts = { key: `${repo.path}/${f.path}`, name, dir, folder: f.path.endsWith("/"), kind: discardKind(f.xy) };
        this.facts.set(f, facts);
        return facts;
    }

    /** A band's line: fold chevron, the agents in it, name, folder hint (in the Worktrees view, the repository it is a
     * worktree of), branch (the picker), the Repos view's worktree count, pull and push chips, counts. */
    bandHead(t, repo, locked, open, focused, worktrees = []) {
        const { actions, label, branch, branchTip, nameTip } = this.repoFacts(repo),
            hint =
                this.arranged?.scope === "worktrees" && repo.worktreeOf
                    ? lastSegment(repo.worktreeOf)
                    : this.repoFacts(repo).hint,
            agents = agentMarks(t, `agents-${repo.path}`, this.agents.get(repo.path)),
            blocked = Boolean(locked) || this.switching,
            counts = lineCounts(t, repo.added, repo.removed);
        const push = actions.includes("push") || actions.includes("publish");
        return h_flex()
            .id(`band-head-${repo.path}`)
            .h(32)
            .flex_none()
            .pl(8)
            .pr(6)
            .gap(6)
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_hover((on, cx) => {
                this.hover = on ? repo.path : this.hover === repo.path ? null : this.hover;
                cx.notify();
            })
            .on_click((_e, cx) => {
                this.setOpen(repo.path, !open);
                cx.notify();
            })
            .child(
                svg(ICON(open ? "chevron-down" : "chevron-right"))
                    .size(12)
                    .flex_none()
                    .text_color(t.dim),
            )
            .when(Boolean(agents), (el) => el.child(agents))
            .child(
                div()
                    .id(`name-${repo.path}`)
                    // The name keeps about eight letters before the folder hint gives way; a short name keeps its own width.
                    .min_w(Math.min(72, label.length * 7))
                    .truncate()
                    .text_size(TEXT.title)
                    .font_semibold()
                    .text_color(focused ? t.accent : t.foreground)
                    .tooltip(focused ? `${nameTip} · the focused folder` : nameTip)
                    .child(label),
            )
            .when(Boolean(hint), (el) =>
                el.child(div().min_w(0).max_w(90).truncate().text_size(TEXT.small).text_color(t.dim).child(hint)),
            )
            .child(
                h_flex()
                    .flex_auto()
                    .min_w(0)
                    .child(
                        branchChip(t, `branch-${repo.path}`, branch, branchTip, () => this.openPicker(repo), blocked),
                    ),
            )
            .when(worktrees.length > 0, (el) => el.child(this.worktreeChip(t, repo, worktrees)))
            .when(Boolean(locked), (el) =>
                el.child(
                    h_flex()
                        .flex_none()
                        .gap(4)
                        .items_center()
                        .text_size(TEXT.small)
                        .text_color(t.muted)
                        .child(svg(ICON("spinner")).size(12).spin(900))
                        .child(`${locked.what}…`),
                ),
            )
            .when(!locked && this.hover === repo.path && Boolean(repo.remote), (el) =>
                el.child(
                    iconButton(
                        t,
                        `fetch-${repo.path}`,
                        OWN("fetch"),
                        `Fetch from ${this.config.remote}`,
                        (cx) => this.syncNow(cx, repo, "fetch"),
                        this.switching,
                    ),
                ),
            )
            .when(!locked && repo.ahead > 0, (el) =>
                el.child(
                    syncChip(
                        t,
                        `push-${repo.path}`,
                        OWN("push"),
                        repo.ahead,
                        `Push ${plural(repo.ahead, "commit")}…`,
                        push ? (cx) => this.syncNow(cx, repo, "push") : null,
                        this.switching,
                    ),
                ),
            )
            .when(!locked && repo.behind > 0, (el) =>
                el.child(
                    syncChip(
                        t,
                        `pull-${repo.path}`,
                        OWN("pull"),
                        repo.behind,
                        isDiverged(repo)
                            ? "Diverged · pull fast-forwards only"
                            : `Pull ${plural(repo.behind, "commit")} (fast-forward)`,
                        actions.includes("pull") ? (cx) => this.syncNow(cx, repo, "pull") : null,
                        this.switching,
                    ),
                ),
            )
            .when(!locked && !repo.ahead && actions.includes("publish"), (el) =>
                el.child(
                    syncChip(
                        t,
                        `publish-${repo.path}`,
                        OWN("push"),
                        "Publish",
                        "Publish this branch…",
                        (cx) => this.syncNow(cx, repo, "push"),
                        this.switching,
                    ),
                ),
            )
            .when(Boolean(repo.error), (el) =>
                el.child(
                    div()
                        .id(`error-${repo.path}`)
                        .flex_none()
                        .px(4)
                        .text_size(TEXT.detail)
                        .font_semibold()
                        .text_color(t.ansi1)
                        .tooltip(repo.error)
                        .child("!"),
                ),
            )
            .when(Boolean(counts), (el) => el.child(counts))
            .when(repo.total > 0, (el) => el.child(countBadge(t, repo.total)));
    }

    // Rendering and Discard all must agree on the exact rows, including filters and Show all.
    listedRows(repo) {
        const { conflicts, staged, changes } = this.repoFacts(repo);
        const [conflictRows, stagedRows, changeRows] = bandRows(
            [conflicts.length, staged.length, changes.length],
            this.fileAll.has(repo.path) ? Infinity : BAND_ROWS,
        );
        return { conflictRows, stagedRows, listed: changes.slice(0, changeRows) };
    }

    /** An open band: what is wrong first, then MERGE CHANGES, STAGED and CHANGES with their hover actions, then the
     * commit box. */
    bandBody(t, repo, worktrees = []) {
        // A band draws BAND_ROWS, a filter typed or not, until the person asks for all: a filter matching hundreds of
        // files would otherwise draw every one of them on each keystroke.
        const filtering = Boolean(this.filter.trim()),
            showAll = this.fileAll.has(repo.path);
        const { conflicts, staged, changes } = this.repoFacts(repo);
        const { conflictRows, stagedRows, listed } = this.listedRows(repo);
        const files = conflicts.length + staged.length + changes.length,
            cut = files - conflictRows - stagedRows - listed.length,
            fewer = showAll && files > BAND_ROWS;
        const blocked = this.switching || Boolean(this.lock(repo));
        const section = (id, label, all, shown, actions) => [
            sectionHeader(t, {
                id: `section-${id}-${repo.path}`,
                label,
                count: all.length,
                hovered: this.hoverSection === `${id}:${repo.path}`,
                onHover: (on, cx) => {
                    const mine = `${id}:${repo.path}`;
                    this.hoverSection = on ? mine : this.hoverSection === mine ? null : this.hoverSection;
                    cx.notify();
                },
                actions,
            }),
            ...(id === "changes" && this.confirm?.key === `all:${repo.path}`
                ? [
                      confirmBox(
                          t,
                          `discard-all-${repo.path}`,
                          discardAllText(repo, this.confirm.plan),
                          "Discard all",
                          (cx) => this.discardAll(repo, cx),
                          (cx) => {
                              this.confirm = null;
                              cx.notify();
                          },
                      ),
                  ]
                : []),
            ...shown.flatMap((f) => this.fileRows(t, repo, f, id, blocked)),
        ];
        const head = repo.head ? `${repo.head.hash} ${repo.head.subject} · ${ago(repo.head.at)}` : "No commits yet";
        return v_flex()
            .flex_none()
            .pb(8)
            .when(Boolean(repo.error), (el) => el.child(bandLine(t, repo.error, t.ansi1)))
            .when(isDiverged(repo), (el) => el.child(bandLine(t, "Diverged · pull fast-forwards only", t.blocked)))
            // Conflicts first, as VS Code's Merge Changes: neither staged nor a change until marked resolved.
            .when(conflicts.length > 0, (el) =>
                el.children(section("conflicts", "MERGE CHANGES", conflicts, conflicts.slice(0, conflictRows))),
            )
            .when(staged.length > 0, (el) =>
                el.children(
                    section("staged", "STAGED", staged, staged.slice(0, stagedRows), () => [
                        linkButton(
                            t,
                            `unstage-all-${repo.path}`,
                            ICON("minus"),
                            "Unstage all",
                            "Unstage every file (git restore --staged); a conflict stays a conflict",
                            (cx) => this.stageEvery(cx, repo, false),
                            blocked,
                        ),
                    ]),
                ),
            )
            .when(changes.length > 0, (el) =>
                el.children(
                    section("changes", "CHANGES", changes, listed, () => [
                        iconButton(
                            t,
                            `discard-all-${repo.path}`,
                            OWN("discard"),
                            `Discard only the ${plural(listed.length, "listed change")}…`,
                            (cx) => this.confirmAll(repo, cx),
                            blocked || !listed.length,
                        ),
                        linkButton(
                            t,
                            `stage-all-${repo.path}`,
                            ICON("plus"),
                            "Stage all",
                            "Stage every change (git add -A); a conflict still holding conflict markers stays",
                            (cx) => this.stageEvery(cx, repo, true),
                            blocked,
                        ),
                    ]),
                ),
            )
            .when(cut > 0 || fewer, (el) =>
                el.child(
                    h_flex()
                        .pl(22)
                        .pt(2)
                        .child(
                            linkButton(
                                t,
                                `show-all-${repo.path}`,
                                fewer ? OWN("fold") : ICON("chevron-down"),
                                fewer
                                    ? "Show fewer"
                                    : filtering
                                      ? `Show all ${repo.files.length} matches`
                                      : `Show all ${plural(repo.files.length, "file")}`,
                                fewer ? `Back to ${BAND_ROWS} rows` : `${plural(cut, "more row")} not drawn yet`,
                                (cx) => {
                                    if (fewer) this.fileAll.delete(repo.path);
                                    else this.fileAll.add(repo.path);
                                    if (this.confirm?.kind === "all") this.confirm = null;
                                    cx.notify();
                                },
                            ),
                        ),
                ),
            )
            .when(repo.total > repo.files.length, (el) =>
                el.child(bandLine(t, `+${repo.total - repo.files.length} more not listed`)),
            )
            .when(!repo.files.length && !repo.error, (el) => el.child(bandLine(t, `No changes · ${head}`).truncate()))
            .when(repo.files.length > 0, (el) => el.child(this.commitBox(t, repo)))
            .when(worktrees.length > 0, (el) => el.children(this.worktreeRows(t, repo, worktrees)));
    }

    /** The Repos view's count of a band's worktrees, in the accent while any of them has changes or commits to sync. */
    worktreeChip(t, repo, worktrees) {
        const busy = worktrees.filter((w) => w.files.length || w.ahead || w.behind).length;
        return h_flex()
            .id(`worktrees-${repo.path}`)
            .flex_none()
            .h(20)
            .px(4)
            .gap(3)
            .items_center()
            .text_size(TEXT.detail)
            .text_color(busy ? t.accent : t.muted)
            .tooltip(
                `${plural(worktrees.length, "worktree")}${busy ? `, ${busy} with changes or commits` : ""} · open the band to list them`,
            )
            .child(svg(ICON("layers")).size(11).flex_none())
            .child(String(worktrees.length));
    }

    /** The Repos view's WORKTREES section at the foot of an open band: a line per worktree of its repository, with the
     * agents in it, its name and branch, ahead/behind, line counts and changed files. A press shows it in Worktrees. */
    worktreeRows(t, repo, worktrees) {
        return [
            sectionHeader(t, {
                id: `section-worktrees-${repo.path}`,
                label: "WORKTREES",
                count: worktrees.length,
                hovered: false,
                onHover: () => {},
            }),
            ...worktrees.map((w) => {
                const { label, branch } = this.repoFacts(w),
                    agents = agentMarks(t, `agents-${w.path}`, this.agents.get(w.path)),
                    sync = badgeText(w),
                    counts = lineCounts(t, w.added, w.removed);
                return h_flex()
                    .id(`worktree-${w.path}`)
                    .h(26)
                    .flex_none()
                    .pl(28)
                    .pr(8)
                    .gap(6)
                    .items_center()
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip(`${w.path} · show it in Worktrees`)
                    .on_click((_e, cx) => this.showWorktree(w, cx))
                    .when(Boolean(agents), (el) => el.child(agents))
                    .child(div().flex_none().max_w(120).truncate().text_size(TEXT.name).child(label))
                    .child(div().flex_auto().min_w(0).truncate().text_size(TEXT.small).text_color(t.dim).child(branch))
                    .when(Boolean(sync), (el) =>
                        el.child(div().flex_none().text_size(TEXT.small).text_color(t.muted).child(sync)),
                    )
                    .when(Boolean(counts), (el) => el.child(counts))
                    .when(w.total > 0, (el) => el.child(countBadge(t, w.total)));
            }),
        ];
    }

    /** Plan only the rows actually offered, with the same Git status as when drawn. */
    confirmAll(repo, cx) {
        const listed = new Map(this.listedRows(repo).listed.map((file) => [file.path, file.xy]));
        if (!listed.size) return;
        const view = this.view;
        const expanded = this.fileAll.has(repo.path);
        const git = this.git(),
            context = this.context;
        cx.spawn(async (cx) => {
            let plan;
            try {
                plan = await changesToDiscard(git, { checkout: repo.path, listed });
            } catch (e) {
                plan = { ok: false, message: this.failure(e, "Reading the changes") };
            }
            if (context !== this.context || view !== this.view || expanded !== this.fileAll.has(repo.path)) return;
            if (!plan.ok) this.notes[repo.path] = { ok: false, message: plan.message, at: Date.now() };
            else if (!plan.revert.length && !plan.remove.length)
                this.notes[repo.path] = {
                    ok: true,
                    message: plan.folders.length
                        ? `Nothing to discard but ${plural(plan.folders.length, "new folder")}, which Discard all leaves for you.`
                        : "Nothing to discard any more.",
                    at: Date.now(),
                };
            else this.confirm = { key: `all:${repo.path}`, kind: "all", plan, expanded };
            cx.notify();
        });
    }

    /** Discard all, once confirmed: what the confirm named, each path checked again (discardChanges). */
    discardAll(repo, cx) {
        const sameRows = this.confirm?.expanded === this.fileAll.has(repo.path);
        const plan = sameRows && this.confirm?.key === `all:${repo.path}` ? this.confirm.plan : null;
        this.confirm = null;
        if (!plan) return cx.notify();
        this.act(cx, repo, (git) => discardChanges(git, { checkout: repo.path, ...plan }), false, "Discarding");
    }

    /** Grouping, the checkouts' states and the header's counts change only when the data or the filter does. */
    rebuildView() {
        if (this.confirm?.kind === "all") this.confirm = null;
        const all = this.repos.length ? groupRepos(this.repos) : [];
        const groups = filterGroups(all, this.filter);
        const repos = groups.flatMap(checkoutsOf);
        // A filter keeps only matching files, so the counts are theirs; otherwise a checkout's own (past the list's cap).
        const filtering = Boolean(this.filter.trim()),
            counted = filtering ? repos.flatMap((r) => r.files) : repos;
        this.view = {
            groups,
            linked: this.repos.filter((r) => r.linked).length, // the worktrees read, for the switch
            repositories: all.length,
            states: groupCheckouts(repos),
            repos: repos.length,
            files: repos.reduce((n, r) => n + (filtering ? r.files.length : Math.max(r.total, r.files.length)), 0),
            added: sumOf(counted, "added"),
            removed: sumOf(counted, "removed"),
        };
    }

    /** The order of the bands for the switch's view (arrangeBands): checkouts with something to show, the most urgent
     * first, then the clean ones for the fold line. Kept until the rows, the filter, the folder, the view or the notes
     * change: Herdr's engine takes about a millisecond to work it out for forty checkouts. */
    arrangement() {
        const root = this.loc?.root ?? "",
            scope = this.scopeShown(),
            key = `${root}\n${scope}\n${Object.keys(this.notes).join("\n")}`;
        if (this.arranged?.view === this.view && this.arranged.key === key) return this.arranged;
        const focusedPath = focusedCheckout(this.repos, root);
        const { bands, clean } = arrangeBands(this.view.groups, this.view.states, {
            scope,
            keep: (repo) => repo.path === focusedPath || Boolean(this.notes[repo.path]),
        });
        this.arranged = { view: this.view, key, focusedPath, scope, bands, clean };
        return this.arranged;
    }

    /** The view the list shows: the switch's choice while the read holds a worktree, else every checkout. */
    scopeShown() {
        return this.view?.linked ? this.scope : "all";
    }

    setScope(scope, cx) {
        if (scope === this.scope) return;
        this.scope = scope;
        writeScope(scope);
        cx?.notify();
    }

    /** A worktree's line in the Repos view, pressed: the Worktrees view, with that worktree open and the keyboard's. */
    showWorktree(repo, cx) {
        this.setScope("worktrees");
        this.setOpen(repo.path, true);
        this.activeRepo = repo.path;
        cx.notify();
    }

    // The bands in arrangement() order, the clean ones folded into one line. Sets this.bands, the checkouts in the order
    // they are drawn, for the keyboard and the header's fold-all.
    list(t) {
        const context = viewForContext(this.context, this.loadedContext, this.repos, {
            error: this.error,
            noFolder: !this.loc?.root,
        });
        this.bands = [];
        if (context.pending) return [skeleton(t)];
        if (!this.view) this.rebuildView();
        const { focusedPath, bands, clean, scope } = this.arrangement();
        this.agents = agentsByCheckout(this.repos, agentPanes(panes(), spaces(), this.loc?.on));
        this.listedWorktrees = new Map(); // band path -> the worktrees the Repos view lists inside it, for isOpen()
        const draw = ({ repo, nested }) => {
            this.bands.push(repo);
            // In the Repos view a band stands for its repository: its worktrees are listed inside it, and it is the
            // focused one when the focused folder is in any of them.
            const worktrees = scope === "repos" ? worktreesOf(this.view.groups, repo) : [];
            if (worktrees.length) this.listedWorktrees.set(repo.path, worktrees);
            const focused = repo.path === focusedPath || worktrees.some((w) => w.path === focusedPath);
            return this.repoBand(t, repo, { nested, focused, worktrees });
        };
        const items = bands.map(draw);
        if (!clean.length) return items;
        // With nothing else to show, or a filter typed, the clean checkouts are the answer: they show without the fold.
        if (!items.length || this.filter.trim()) return [...items, ...clean.map(draw)];
        const word = scope === "worktrees" ? "clean worktree" : "clean repo";
        items.push(
            foldLine(t, "clean-repos", plural(clean.length, word), this.cleanOpen, (cx) => {
                this.cleanOpen = !this.cleanOpen;
                cx.notify();
            }),
        );
        if (this.cleanOpen) items.push(...clean.map(draw));
        return items;
    }

    /** The header's fold-all button: closes every open band, or opens every band with changes when none is open. */
    foldAllButton(t) {
        const anyOpen = (this.bands ?? []).some((repo) => this.isOpen(repo));
        return iconButton(
            t,
            "fold-all",
            OWN(anyOpen ? "fold" : "unfold"),
            anyOpen ? "Fold every repo" : "Open every repo with changes",
            (cx) => this.foldAll(cx),
        );
    }

    /** The header's follow toggle: what the panel follows, and a click to swap it for this space. */
    close() {
        this.releaseAll();
    }

    /** Where the list looks, and the empty states that say what to do about it. `there` is the folder Space mode
     * would list: another place to look when this one holds nothing. */
    emptyState(there) {
        if (!this.loc?.root) return "No folder here: open a terminal, or pick a space with one.";
        if (!this.loaded) return this.error ? null : "Reading repos…";
        if (this.filter.trim())
            return this.scopeShown() === "worktrees" ? "No worktree or file matches." : "No repo or file matches.";
        if (this.repos.length) return null;
        const other = there && there !== this.loc.root;
        if (this.follow)
            return other
                ? "Not a git repository here — cd into one, or list the space's folder."
                : "No git repo in this folder. Open a terminal in one, or switch to Space.";
        return "No git repo in this folder. Open a terminal in one, or switch to Space.";
    }

    render(cx) {
        if (this.picker) return this.picker.render(cx);
        if (this.dialog) return this.dialog.render(cx);
        const t = theme();
        this.locks = shared(RUNNING_KEY) ?? {};
        this.locate();
        if (this.contextChanged && visible()) {
            this.seen = true;
            this.contextChanged = false;
            const context = this.context;
            cx.timer.after(0, (cx) => {
                if (context === this.context && !this.loading) this.refresh(cx);
            });
        }
        if (!this.view) this.rebuildView();
        const loc = this.loc,
            view = this.view;
        const items = this.list(t);
        // Space mode's folder: the other place to look when following a terminal lands nowhere.
        const there = items.length ? null : location(false).root;
        const empty = items.length ? null : this.emptyState(there);
        const chip = this.switching
            ? "Reading…"
            : this.loaded
              ? `${plural(view.repos, "repo")} · ${plural(view.files, "file")}`
              : null;
        const totals = lineCounts(t, view.added, view.removed, TEXT.detail);
        const status = this.fetching
            ? { text: "Fetching every repo…", tone: "working" }
            : this.fetchNote
              ? { text: this.fetchNote.text, tone: "done" }
              : null;
        return v_flex()
            .id("wheelhouse-git")
            .size_full()
            .min_h(0)
            .rounded(10)
            .overflow_hidden()
            .bg(t.background)
            .border_1()
            .border_color(t.border)
            .text_color(t.foreground)
            .text_size(13)
            .on_size_change((size, cx) => {
                if (Math.round(size.width) === Math.round(this.width)) return;
                this.width = size.width;
                cx.notify();
            })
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
                                .tooltip(loc.root || "No folder")
                                .child("Changes"),
                        )
                        .when(Boolean(chip), (el) => el.child(countChip(t, chip)))
                        .child(div().flex_1())
                        .when(Boolean(totals), (el) => el.child(totals)),
                    readAt: this.last,
                    busy: this.refreshState.busy,
                    onRefresh: (cx) => {
                        this.last = 0;
                        this.refresh(cx, true, true);
                    },
                    refreshIcon: OWN("refresh"),
                    extra: [
                        this.bands.length > 1 ? this.foldAllButton(t) : null,
                        this.repos.some((r) => r.remote)
                            ? iconButton(
                                  t,
                                  "repos-fetch-all",
                                  OWN("fetch"),
                                  "Fetch every repo from its remote",
                                  (cx) => this.fetchAll(cx),
                                  this.fetching || this.switching || this.repos.some((r) => this.lock(r)),
                              )
                            : null,
                    ].filter(Boolean),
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
                            .id("repos-filter")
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
                            .child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
                            .child(
                                Input.new(this.input).h_full().flex_1().min_w(0).text_size(12).text_color(t.foreground),
                            ),
                    )
                    .child(
                        followToggle(t, {
                            follow: this.follow,
                            folder: loc.root ? lastSegment(loc.root) || "/" : "No folder",
                            path: loc.root,
                            machine: loc.on ?? null,
                            onToggle: (cx) => this.setFollow(!this.follow, cx),
                        }),
                    ),
            )
            .when(view.linked > 0, (el) =>
                el.child(
                    h_flex()
                        .flex_none()
                        .px(8)
                        .pb(8)
                        .child(
                            segmented(
                                t,
                                "changes-scope",
                                [
                                    { key: "repos", label: "Repos", count: view.repositories },
                                    { key: "worktrees", label: "Worktrees", count: view.linked },
                                ],
                                this.scope,
                                (key, cx) => this.setScope(key, cx),
                            ),
                        ),
                ),
            )
            .child(
                v_flex()
                    .id("repos-list")
                    .flex_1()
                    .min_h(0)
                    .px(8)
                    .pb(8)
                    .gap(6)
                    .overflow_y_scrollbar()
                    .track_focus(this.keys)
                    .on_key_down((e, cx) => {
                        const bands = this.bands,
                            active = bands.find((repo) => repo.path === this.activeRepo);
                        if (e.key === "up" || e.key === "down") {
                            this.activeRepo = moveActive(
                                bands.map((repo) => repo.path),
                                this.activeRepo,
                                e.key === "up" ? -1 : 1,
                            );
                            cx.stop_propagation();
                            cx.notify();
                        } else if ((e.key === "enter" || e.key === "space") && active) {
                            this.setOpen(active.path, !this.isOpen(active));
                            cx.stop_propagation();
                            cx.notify();
                        } else if (e.key === "escape") {
                            for (const repo of bands) this.setOpen(repo.path, false);
                            this.activeRepo = null;
                            cx.stop_propagation();
                            cx.notify();
                        }
                    })
                    .when(Boolean(empty), (el) =>
                        el.child(
                            v_flex()
                                .gap(8)
                                .child(emptyLine(empty, t))
                                .when(this.follow && Boolean(there) && there !== loc.root, (e) =>
                                    e.child(
                                        h_flex()
                                            .px(8)
                                            .child(
                                                textButton(t, "use-space-folder", "Use the space's folder", (cx) =>
                                                    this.setFollow(false, cx),
                                                ),
                                            ),
                                    ),
                                ),
                        ),
                    )
                    .children(items),
            )
            .when(Boolean(status), (el) => el.child(statusLine(t, status)));
    }

    /** Fetch every repository that has the remote, one after another, and say how many moved. A repository's linked
     * worktrees share its fetch: it is fetched once, from its main checkout when that is listed. */
    fetchAll(cx) {
        if (this.fetching || this.switching) return;
        const byRepository = new Map();
        for (const repo of this.repos.filter((r) => r.remote)) {
            const key = repo.common ?? repo.path,
                had = byRepository.get(key);
            if (!had || (had.linked && !repo.linked)) byRepository.set(key, repo);
        }
        const repos = [...byRepository.values()];
        if (!repos.length) return;
        this.fetching = true;
        const git = this.git(),
            context = this.context,
            network = this.configNetwork();
        cx.spawn(async (cx) => {
            let ok = 0,
                failed = 0;
            for (const repo of repos) {
                // One checkout at a time, and never one a panel action or a dialog already holds. hold() is async: awaiting
                // it is what makes the skip real, and the release carries its token so it cannot drop another's claim.
                const token = await this.hold(repo, "Fetching", sameRepository(this.repos, repo));
                if (!token) continue;
                try {
                    const r = await fetchRemote(git, { checkout: repo.path, remote: network.remote, ...network });
                    if (r.ok) ok++;
                    else failed++;
                } catch {
                    failed++;
                } finally {
                    this.release(repo, token);
                }
            }
            this.fetching = false;
            if (context === this.context) {
                this.fetchNote = {
                    text: failed ? `Fetched ${ok}, ${failed} failed` : `Fetched ${plural(ok, "repo")}`,
                    at: Date.now(),
                };
                this.last = 0;
                this.refresh(cx, true, true);
            }
            cx.notify();
        });
        cx.notify();
    }
}
