// The Git panel's read on this Windows computer, without sh. Herdr has none there, and Git for Windows' own runs every
// command through its POSIX layer: 1.4 s for one checkout, 10 s for a home folder. Here Herdr's file reads find the
// checkouts and git runs directly, several checkouts at a time and each one's reads side by side. What it prints is
// SCRIPT's output (lib.js), so parseRepos reads both alike.
// Each git command costs a Windows process, and the panel reads every minute while it is shown: a read nobody asked for
// runs a checkout's status, and keeps the rest of what its last full read found while nothing shows a change since.
import { CAP, FIND_SCRIPT, gitShell, gitShellArgs, isWindowsPath, SCRIPT, unquote } from "./lib.js";
import { GIT_READ, run } from "./refresh.js";

/** Checkouts read at once; each runs five git commands side by side, then the few that need their answers. Four at once
 *  opened a home folder about a tenth slower and spent no less git time. */
const JOBS = 8;

/** How long what a full read found in a checkout is kept: the longest a read in the background may miss what its status
 *  cannot show, such as the lines of a new file edited since, or a remote added. */
const KEEP_MS = 10 * 60_000;

/** Per checkout: what its last full read found besides the status and the changed lines, the key it holds for, and
 *  when. Every copy of the panel shares it. */
const kept = new Map();

/** The refs branch_base looks at; origin's HEAD branch comes through refs/remotes/origin/HEAD. */
const BASE_REFS = [
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/develop",
    "refs/remotes/origin/main",
    "refs/remotes/origin/master",
    "refs/heads/develop",
    "refs/heads/main",
    "refs/heads/master",
];

/** Folders the search passes over at every depth, as SCRIPT's search does: dot folders and node_modules. */
const skipFolder = (name) => name.startsWith(".") || name === "node_modules";

/** And directly inside a Windows home folder only: AppData, and the old junctions Windows puts there (each points at a
 *  folder that is searched anyway, or into AppData). A folder of one of these names anywhere else is searched. */
const HOME_SKIPPED = new Set([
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

/** A Windows home folder, where Windows keeps them: <drive>:/Users/<name>. */
const isHome = (path) => /^[A-Za-z]:\/Users\/[^/]+$/i.test(path);

/** A name taken for a file's: one with an extension. Herdr's file types cannot tell a junction or a symbolic link to a
 *  folder (both of which SCRIPT's search in sh follows) from a file, so an entry that is not a folder is tried as one
 *  unless its name says it is a file: the files of a home folder would otherwise cost a read each. */
const looksLikeFile = (name) => /\.[^.]+$/.test(name);

/** Characters of paths one `git grep` takes, well under Windows' command-line limit (32767). */
const PATHS_PER_CALL = 24000;

const textLines = (text) => (text ? text.replace(/\n$/, "").split("\n") : []);

const QUIET = [...GIT_READ, "-c", "core.quotePath=false"];
const NUMSTAT = [...QUIET, "diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv"];
const REFS = ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref)", ...BASE_REFS];

/** Runs `task` over `items`, no more than `limit` at a time. */
async function inParallel(items, limit, task) {
    let next = 0;
    const lane = async () => {
        while (next < items.length) await task(items[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/**
 * What SCRIPT prints for `root` on the machine `on`: read here on this Windows computer, elsewhere by SCRIPT in that
 * machine's sh. `targets` is SCRIPT's second argument, the checkouts to read again (one per line) instead of a search;
 * `fs` is Herdr's fs/promises. `background` is a read nobody asked for, which may keep what an earlier read found.
 */
export function readCheckouts(exec, fs, root, targets, on, background = false) {
    if (!on && isWindowsPath(root)) return readHere(exec, fs, root, targets, background);
    return run(exec, "sh", ["-c", SCRIPT, "sh", root, targets], { on });
}

async function readHere(exec, fs, root, targets, background) {
    const base = root.replace(/\\/g, "/").replace(/\/+$/, ""),
        dir = /^[A-Za-z]:$/.test(base) ? `${base}/` : base;
    const git = (cwd, args) => run(exec, "git", ["-C", cwd, ...args]);
    let list = textLines(targets).filter(Boolean);
    const linked = new Set();
    if (!list.length && (await fs.exists(`${dir}/.git`).catch(() => false))) list = [base];
    if (!list.length) {
        // The search starts beside git's answer to whether root is inside a checkout, and is dropped when it is.
        const search = findCheckouts(fs, base, linked);
        const top = await git(dir, ["rev-parse", "--show-toplevel"]);
        if (top.code === 127 || top.code === 124) return top;
        list = top.code === 0 && top.stdout.trim() ? [top.stdout.trim()] : await search;
        if (!list) {
            // Outside the home folder, where Herdr's file reads may not go, Git's sh searches.
            const listed = await run(exec, await gitShell(exec), gitShellArgs(FIND_SCRIPT, [dir]));
            if (listed.code !== 0) return { ...listed, cmd: "sh" };
            list = textLines(listed.stdout);
        }
    }
    const now = Date.now();
    for (const [path, found] of kept) if (now - found.at >= KEEP_MS) kept.delete(path);
    const blocks = new Array(list.length);
    await inParallel(list.map((path, i) => [path, i]), JOBS, async ([path, i]) => {
        blocks[i] = await readCheckout(git, fs, path, background);
    });
    // A checkout reached twice, through a junction or a symbolic link to a folder, or a loop of them, is listed once:
    // where the search reached it without one if it did, else where it reached it first. git names its folders as
    // they really are, whichever way it was asked.
    const seen = new Set();
    for (const i of [...list.keys()].sort((a, b) => Number(linked.has(list[a])) - Number(linked.has(list[b])))) {
        const dirs = blocks[i] && gitDirsOf(blocks[i]);
        if (!dirs) continue;
        if (seen.has(dirs)) blocks[i] = null;
        else seen.add(dirs);
    }
    return { code: 0, cmd: "git", stdout: `${[`@@root ${base}`, ...blocks.filter(Boolean)].join("\n")}\n`, stderr: "" };
}

/** SCRIPT's search with Herdr's file reads: folders one to three levels below `root` holding a `.git` (a folder for a
 *  main checkout, a file for a linked worktree), without looking inside a checkout. Null when Herdr may not list root.
 *  A junction or a symbolic link to a folder is followed, as sh follows it, and each checkout found through one is
 *  added to `linked`. Three levels bound a loop of them. Herdr reads where a link really leads, so a link out of the
 *  home folder reads as nothing. */
async function findCheckouts(fs, root, linked) {
    const children = (path, entries, through) => {
        const home = isHome(path);
        return entries
            .filter(
                (entry) =>
                    !skipFolder(entry.name) &&
                    !(home && HOME_SKIPPED.has(entry.name)) &&
                    (entry.isDirectory() || !looksLikeFile(entry.name)),
            )
            .map((entry) => ({ path: `${path}/${entry.name}`, through: through || !entry.isDirectory() }))
            .sort((a, b) => (a.path < b.path ? -1 : 1));
    };
    const found = (child) => {
        if (child.through) linked.add(child.path);
        return [child.path];
    };
    const walk = async (child, depth) => {
        if (depth === 3) return (await fs.exists(`${child.path}/.git`).catch(() => false)) ? found(child) : [];
        const entries = await fs.readdir(child.path, { withFileTypes: true }).catch(() => []);
        if (entries.some((entry) => entry.name === ".git")) return found(child);
        const next = children(child.path, entries, child.through);
        return (await Promise.all(next.map((grandchild) => walk(grandchild, depth + 1)))).flat();
    };
    const top = await fs.readdir(root || "/", { withFileTypes: true }).catch(() => null);
    return top && (await Promise.all(children(root, top, false).map((child) => walk(child, 1)))).flat();
}

/** One checkout as SCRIPT prints it, or null for a folder that is gone, which SCRIPT skips too. Its status is read first,
 *  beside the files that show whether its base refs moved; a background read keeps what the last full read found while
 *  neither shows a change since, and reads only the changed lines again. A full read runs its other reads beside the
 *  status, then side by side what needs their answers: the base branch, the lines of the new files, and the lines
 *  changed in what the status lists (a clean checkout runs no diff). */
async function readCheckout(git, fs, path, background) {
    const read = (args) => git(path, args);
    const before = kept.get(path),
        trusted = background ? before : null;
    const others = () =>
        Promise.all([
            read(["rev-parse", "--path-format=absolute", "--git-common-dir", "--absolute-git-dir"]),
            read(["remote", "get-url", "origin"]),
            read(["log", "-1", "--format=%h%x1f%s%x1f%ct"]),
            read(REFS),
        ]);
    // The base refs as they are before git's reads, which a full read keeps its findings under.
    const [status, seen, first] = await Promise.all([
        read([...QUIET, "status", "--porcelain=v2", "--branch", "--no-renames"]),
        trusted ? refsNow(fs, read, before.common) : before ? refsSeen(fs, before.common) : null,
        trusted ? null : others(),
    ]);
    if (/cannot change to/i.test(status.stderr)) {
        kept.delete(path);
        return null;
    }
    // As in SCRIPT, git's complaint takes the status's place, where parseRepos reads it as the checkout's error.
    const lines = status.code === 0 ? statusLines(status.stdout) : textLines(status.stderr || status.stdout);
    const key = status.code === 0 ? keyOf(status.stdout, lines) : null;
    if (trusted && key !== null && `${key}\n${seen}` === trusted.key)
        return block(path, trusted.found, lines, await changedLines(read, lines));
    const [dirs, remote, head, refs] = first ?? (await others());
    const common = textLines(dirs.stdout)[0];
    const [base, fresh, changed, files] = await Promise.all([
        baseLine(read, lines[0], refs),
        newFileLines(read, lines.slice(1, CAP + 1)),
        changedLines(read, lines),
        // A checkout read for the first time has its files read after git's reads: a ref that moves in between is
        // missed until the next full read.
        seen ?? refsSeen(fs, common),
    ]);
    const found = {
        git: `@@git ${textLines(dirs.stdout).join("\t")}`,
        remote: remote.code === 0 ? "@@remote origin" : null,
        head: head.code === 0 ? `@@head ${head.stdout.replace(/\n+$/, "")}` : null,
        base,
        fresh,
    };
    if (key !== null && dirs.code === 0)
        kept.set(path, { key: `${key}\n${files ?? refs.stdout}`, common, found, at: Date.now() });
    else kept.delete(path);
    return block(path, found, lines, changed);
}

/** The git folders a checkout's block names in its "@@git" line, in one case; empty when git did not say. */
const gitDirsOf = (block) => block.split("\n", 2)[1].slice("@@git ".length).toLowerCase();

/** The checkout's part of SCRIPT's output: what a full read found, the status and the changed lines. */
const block = (path, found, lines, changed) =>
    [
        `@@repo ${path}`,
        found.git,
        found.remote,
        found.head,
        found.base,
        ...lines.slice(0, CAP + 1),
        `=${Math.max(0, lines.length - 1)}`,
        ...found.fresh,
        ...changed,
    ]
        .filter((line) => line !== null)
        .join("\n");

/** `git status --porcelain=v2 --branch` as SCRIPT's `--porcelain=v1 -b` lines: the branch line, then one per file.
 *  Version 2 also names the commit HEAD is at, which says whether a background read may keep the rest. */
function statusLines(stdout) {
    const branch = {},
        files = [];
    for (const line of textLines(stdout)) {
        const [kind, ...fields] = line.split(" ");
        if (kind === "#") branch[fields[0]] = fields.slice(1).join(" ");
        else if (kind === "?") files.push(`?? ${v1Path(fields.join(" "))}`);
        // "1 XY sub mH mI mW hH hI <path>", where version 2 writes "." for no change; an unmerged file's "u" line has
        // three fields more.
        else if (kind === "1" || kind === "u")
            files.push(`${fields[0].replace(/\./g, " ")} ${v1Path(fields.slice(kind === "1" ? 7 : 9).join(" "))}`);
    }
    return [branchLine(branch), ...files];
}

/** Version 1 also quotes a path for having a space in it. */
const v1Path = (path) => (path.includes(" ") && !path.startsWith('"') ? `"${path}"` : path);

/** Version 1's "## " line from version 2's "# branch." lines. An upstream with no ahead-behind line is gone. */
function branchLine(said) {
    const head = said["branch.head"];
    if (head === "(detached)") return "## HEAD (no branch)";
    const line = `## ${said["branch.oid"] === "(initial)" ? "No commits yet on " : ""}${head}`,
        upstream = said["branch.upstream"];
    if (!upstream) return line;
    const [, ahead, behind] = /^\+(\d+) -(\d+)$/.exec(said["branch.ab"] ?? "") ?? [];
    const track =
        ahead === undefined
            ? "gone"
            : [ahead !== "0" && `ahead ${ahead}`, behind !== "0" && `behind ${behind}`].filter(Boolean).join(", ");
    return `${line}...${upstream}${track ? ` [${track}]` : ""}`;
}

/** What says whether the rest of a full read still holds, from the status: HEAD's commit, the branch, its upstream and
 *  how far apart they are, and the new files listed. The base refs are added to it (refsNow). */
const keyOf = (stdout, lines) =>
    [
        ...textLines(stdout).filter((line) => line.startsWith("# ")),
        ...lines.slice(1, CAP + 1).filter((line) => line.startsWith("?? ")),
    ].join("\n");

/** The files git keeps HEAD, config (the remotes) and the base refs in, under the common git folder: each base ref's
 *  own file (origin's HEAD branch's too), packed-refs, or a reftable's list of tables. Moving a ref changes one of them.
 *  Null where Herdr may not read (outside the home folder). */
async function refsSeen(fs, common) {
    const readRef = async (name) => {
        try {
            return await fs.readFile(`${common}/${name}`, "utf8");
        } catch {
            return "";
        }
    };
    const names = ["HEAD", "config", "packed-refs", "reftable/tables.list", ...BASE_REFS];
    const said = await Promise.all(names.map(readRef));
    // origin/HEAD's file only names origin's HEAD branch, which is a base ref too: when that branch is none of
    // BASE_REFS (trunk, say), its own file is read as well, or its moving would go unseen.
    const target = /^ref: (refs\/remotes\/[^\s]+)\s*$/.exec(said[names.indexOf("refs/remotes/origin/HEAD")])?.[1];
    if (target && !target.includes("..") && !BASE_REFS.includes(target)) said.push(await readRef(target));
    return said[0] ? said.join("\0") : null;
}

/** The base refs as they are now: their files, or where Herdr may not read them, git's list of them. */
const refsNow = async (fs, read, common) => (await refsSeen(fs, common)) ?? (await read(REFS)).stdout;

/** The changed lines of the tracked files the status lists: `git diff --numstat` of the working tree and of the index,
 *  each only when the status lists a change there. */
async function changedLines(read, lines) {
    const tracked = lines.slice(1).filter((line) => !line.startsWith("?? "));
    const [unstaged, staged] = await Promise.all([
        tracked.some((line) => line[1] !== " ") ? read(NUMSTAT) : null,
        tracked.some((line) => line[0] !== " ") ? read([...NUMSTAT, "--cached"]) : null,
    ]);
    return [...(unstaged ? numstatLines("n", unstaged.stdout) : []), ...(staged ? numstatLines("s", staged.stdout) : [])];
}

/** SCRIPT's "@@n" or "@@s" lines and their "@@nt" or "@@st" totals, from `git diff --numstat`. */
function numstatLines(tag, stdout) {
    const lines = textLines(stdout);
    let added = 0,
        removed = 0;
    for (const line of lines) {
        const [plus, minus] = line.split("\t");
        if (plus === "-") continue;
        added += Number(plus);
        removed += Number(minus);
    }
    return [...lines.slice(0, CAP).map((line) => `@@${tag} ${line}`), `@@${tag}t ${added}\t${removed}`];
}

/** SCRIPT's "@@u <path>:<lines>" for the new files among these status lines, from `git grep -c` (which prints nothing for
 *  a binary or empty file). A new folder is not counted. */
async function newFileLines(read, lines) {
    const calls = [];
    let paths = [],
        size = 0;
    for (const line of lines) {
        const path = line.startsWith("?? ") ? unquote(line.slice(3)) : "/";
        if (path.endsWith("/")) continue;
        if (size + path.length > PATHS_PER_CALL) {
            calls.push(paths);
            paths = [];
            size = 0;
        }
        paths.push(path);
        size += path.length + 3;
    }
    if (paths.length) calls.push(paths);
    const said = await Promise.all(
        calls.map((part) =>
            read(["--literal-pathspecs", "-c", "core.quotePath=false", "grep", "--untracked", "-I", "-c", "-e", "^", "--", ...part]),
        ),
    );
    return said.flatMap((r) => textLines(r.stdout).map((line) => `@@u ${line}`));
}

/** SCRIPT's branch_base from the refs read beside the status: its "@@base" line, or null on a base branch itself or with
 *  nothing ahead. Each candidate commit is counted once, its merge base found beside the count of HEAD's commits past
 *  it: the same number when there is one merge base, and counted again from the first when there are more. */
async function baseLine(read, branchLine, refs) {
    if (!branchLine?.startsWith("## ")) return null;
    const said = branchLine.slice(3);
    const current = said.startsWith("HEAD (no branch)") ? "" : said.replace(/^No commits yet on /, "").split("...")[0];
    const sha = new Map();
    let originHead = "";
    for (const line of textLines(refs.stdout)) {
        const [ref, object, symref] = line.split("\t");
        sha.set(ref, object);
        if (ref === "refs/remotes/origin/HEAD" && symref) originHead = symref.replace(/^refs\/remotes\//, "");
    }
    if (["develop", "main", "master"].includes(current)) return null;
    if (originHead && current === originHead.replace(/^origin\//, "")) return null;
    const refOf = (name) => (name.startsWith("origin/") ? `refs/remotes/${name}` : `refs/heads/${name}`);
    if (originHead) sha.set(refOf(originHead), sha.get("refs/remotes/origin/HEAD"));
    const candidates = [];
    for (const name of ["origin/develop", originHead, "origin/main", "origin/master", "develop", "main", "master"]) {
        const at = name && sha.get(refOf(name));
        if (!at || (!name.startsWith("origin/") && sha.get(`refs/remotes/origin/${name}`) === at)) continue;
        candidates.push({ name, at });
    }
    const counted = new Map();
    await Promise.all(
        [...new Set(candidates.map((c) => c.at))].map(async (at) => {
            const [bases, past] = await Promise.all([
                read(["merge-base", "--all", at, "HEAD"]),
                read(["rev-list", "--count", `${at}..HEAD`]),
            ]);
            const [commit, ...more] = textLines(bases.stdout);
            if (bases.code !== 0 || !commit) return;
            const count = more.length ? await read(["rev-list", "--count", `${commit}..HEAD`]) : past;
            if (count.code === 0) counted.set(at, { commit, count: Number(count.stdout.trim()) });
        }),
    );
    let best = null;
    for (const { name, at } of candidates) {
        const found = counted.get(at);
        if (found && (!best || found.count < best.count)) best = { name, ...found };
    }
    return best && best.count > 0 ? `@@base ${best.name}\t${best.commit}\t${best.count}` : null;
}
