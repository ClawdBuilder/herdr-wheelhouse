// discover.js, the Git panel's read on Windows without sh, against a fake folder tree and fake git answers: which
// folders it searches, which git commands it runs, and that what it prints parses as SCRIPT's output does for the same
// checkouts.
// git-discover-parity.test.ts runs both on real repositories.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mod } from "./support/harness.mjs";

const { readCheckouts } = await mod("discover.js");
const { CAP, FIND_SCRIPT, SCRIPT, parseRepos } = await mod("lib.js");
const { friendlyError } = await mod("refresh.js");

const ROOT = "C:/Users/me",
    APP = `${ROOT}/Projects/app`,
    WT = `${ROOT}/Projects/app-wt`,
    WEB = `${ROOT}/Projects/clients/web`,
    SOLO = `${ROOT}/solo`;
const US = "\x1f";

/** A home folder (a folder ends in "/"). The search finds app, app-wt (a linked worktree: .git is a file),
 *  clients/web (three down) and solo; not a checkout four down, inside a checkout, or in AppData, an old junction,
 *  node_modules or a dot folder. */
const TREE = [
    "notes.txt",
    "solo/.git/",
    "solo/README.md",
    "Projects/clients/notes/",
    "Projects/clients/acme/web/.git/",
    "Projects/clients/web/.git/",
    "Projects/app-wt/.git",
    "Projects/app/.git/",
    "Projects/app/src/",
    "Projects/app/vendor/lib/.git/",
    "AppData/Local/tool/.git/",
    "My Documents/old/.git/",
    "Application Data/x/.git/",
    "Local Settings/y/.git/",
    "node_modules/pkg/.git/",
    ".config/thing/.git/",
].map((path) => `${ROOT}/${path}`);

/** Herdr's fs/promises (readdir with file types, exists, readFile) over a list of paths and the text of some files,
 *  recording what it is asked. */
function folderTree(paths: string[], texts: Record<string, string> = {}) {
    const folders = new Map<string, Map<string, boolean>>();
    for (const full of paths) {
        const parts = full.replace(/\/$/, "").split("/");
        for (let i = 1; i < parts.length; i++) {
            const parent = parts.slice(0, i).join("/"),
                folder = i < parts.length - 1 || full.endsWith("/");
            if (!folders.has(parent)) folders.set(parent, new Map());
            const entries = folders.get(parent) as Map<string, boolean>;
            entries.set(parts[i], folder || Boolean(entries.get(parts[i])));
            if (folder && !folders.has(parts.slice(0, i + 1).join("/")))
                folders.set(parts.slice(0, i + 1).join("/"), new Map());
        }
    }
    const listed: string[] = [],
        probed: string[] = [];
    return {
        listed,
        probed,
        async readdir(path: string, options: any) {
            listed.push(path);
            assert.deepEqual(options, { withFileTypes: true });
            const entries = folders.get(path);
            if (!entries)
                throw Object.assign(new Error(`EPERM: operation not permitted, scandir '${path}'`), { code: "EPERM" });
            return [...entries].map(([name, folder]) => ({ name, isDirectory: () => folder }));
        },
        async exists(path: string) {
            probed.push(path);
            const at = path.lastIndexOf("/");
            return folders.has(path) || Boolean(folders.get(path.slice(0, at))?.has(path.slice(at + 1)));
        },
        async readFile(path: string, encoding: string) {
            assert.equal(encoding, "utf8");
            if (!(path in texts))
                throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
            return texts[path];
        },
    };
}

/** The files a git folder keeps HEAD and a ref in, as `git init` and a clone leave them, for each checkout. */
const gitFiles = (paths: string[]) =>
    Object.fromEntries(
        paths.flatMap((path) => [
            [`${path}/.git/HEAD`, "ref: refs/heads/main\n"],
            [`${path}/.git/refs/remotes/origin/main`, "m1\n"],
        ]),
    );

type Branch = { oid?: string; head: string; upstream?: string; ab?: string };
/** `git status --porcelain=v2 --branch`: a branch, and version 1's file lines ("XY path") as version 2 writes them. */
const v2 = ({ oid = "c0ffee0", head, upstream, ab }: Branch, files: string[] = []) =>
    [
        `# branch.oid ${oid}`,
        `# branch.head ${head}`,
        ...(upstream ? [`# branch.upstream ${upstream}`] : []),
        ...(ab ? [`# branch.ab ${ab}`] : []),
        ...files.map((line) =>
            line.startsWith("?? ")
                ? `? ${line.slice(3)}`
                : `1 ${line.slice(0, 2).replace(/ /g, ".")} N... 100644 100644 100644 1111111 2222222 ${line.slice(3)}`,
        ),
        "",
    ].join("\n");

type Repo = {
    dirs: string;
    remote?: boolean;
    head?: string;
    refs?: string;
    status: string;
    cached?: string;
    worktree?: string;
    lines?: Record<string, number>;
    bases?: Record<string, string>;
    counts?: Record<string, number>;
};
const own = (path: string) => `${path}/.git\n${path}/.git\n`;
const clean = (path: string): Repo => ({ dirs: own(path), status: v2({ head: "main" }) });
const REFS = [
    "refs/heads/main\tm1\t",
    "refs/remotes/origin/HEAD\tm1\trefs/remotes/origin/main",
    "refs/remotes/origin/main\tm1\t",
    "",
].join("\n");
const REPOS: Record<string, Repo> = {
    [APP]: {
        dirs: own(APP),
        remote: true,
        head: `abc1234${US}Add login${US}1700000000`,
        refs: REFS,
        status: v2({ head: "feature/login", upstream: "origin/feature/login", ab: "+1 -0" }, [
            "M  a.js",
            "MM b.js",
            " D gone.txt",
            "M  logo.png",
            "D  old-name.js",
            "A  new-name.js",
            "?? blob.bin",
            "?? empty.txt",
            "?? new.txt",
            "?? newdir/",
        ]),
        cached: "3\t1\ta.js\n2\t0\tb.js\n-\t-\tlogo.png\n7\t0\tnew-name.js\n0\t7\told-name.js\n",
        worktree: "1\t1\tb.js\n0\t4\tgone.txt\n",
        lines: { "new.txt": 5 },
        bases: { m1: "b1" },
        counts: { m1: 2 },
    },
    // Two merge bases with origin/main: the count is taken from the first, as `git merge-base` (one answer) gives it.
    [WT]: {
        dirs: `${APP}/.git\n${APP}/.git/worktrees/app-wt\n`,
        remote: true,
        head: `def5678${US}Try a worktree${US}1700000100`,
        refs: REFS,
        status: v2({ head: "wt" }, [" M a.js"]),
        worktree: "2\t2\ta.js\n",
        bases: { m1: "b2\nb3" },
        counts: { m1: 5, b2: 3 },
    },
    [WEB]: {
        dirs: own(WEB),
        remote: true,
        head: `0a1b2c3${US}Ship it${US}1690000000`,
        refs: "refs/heads/main\tw1\t\nrefs/remotes/origin/main\tw1\t\n",
        status: v2({ head: "main", upstream: "origin/main", ab: "+0 -0" }),
    },
    [SOLO]: {
        dirs: own(SOLO),
        status: v2({ oid: "(initial)", head: "main" }, ["?? README.md"]),
        lines: { "README.md": 2 },
    },
};

/** What SCRIPT prints for each of REPOS, by hand. Its "@@git" line ends in a tab: tr turns git's last newline into
 *  one. */
const SAID: Record<string, string[]> = {
    [APP]: [
        `@@git ${APP}/.git\t${APP}/.git\t`,
        "@@remote origin",
        `@@head abc1234${US}Add login${US}1700000000`,
        "@@base origin/main\tb1\t2",
        "## feature/login...origin/feature/login [ahead 1]",
        "M  a.js",
        "MM b.js",
        " D gone.txt",
        "M  logo.png",
        "D  old-name.js",
        "A  new-name.js",
        "?? blob.bin",
        "?? empty.txt",
        "?? new.txt",
        "?? newdir/",
        "=10",
        "@@u new.txt:5",
        "@@n 1\t1\tb.js",
        "@@n 0\t4\tgone.txt",
        "@@nt 1\t5",
        "@@s 3\t1\ta.js",
        "@@s 2\t0\tb.js",
        "@@s -\t-\tlogo.png",
        "@@s 7\t0\tnew-name.js",
        "@@s 0\t7\told-name.js",
        "@@st 12\t8",
    ],
    [WT]: [
        `@@git ${APP}/.git\t${APP}/.git/worktrees/app-wt\t`,
        "@@remote origin",
        `@@head def5678${US}Try a worktree${US}1700000100`,
        "@@base origin/main\tb2\t3",
        "## wt",
        " M a.js",
        "=1",
        "@@n 2\t2\ta.js",
        "@@nt 2\t2",
    ],
    [WEB]: [
        `@@git ${WEB}/.git\t${WEB}/.git\t`,
        "@@remote origin",
        `@@head 0a1b2c3${US}Ship it${US}1690000000`,
        "## main...origin/main",
        "=0",
    ],
    [SOLO]: [
        `@@git ${SOLO}/.git\t${SOLO}/.git\t`,
        "## No commits yet on main",
        "?? README.md",
        "=1",
        "@@u README.md:2",
    ],
};
const scriptSays = (root: string, paths: string[]) => {
    const block = (path: string) => SAID[path] ?? [`@@git ${path}/.git\t${path}/.git\t`, "## main", "=0"];
    return [`@@root ${root}`, ...paths.flatMap((path) => [`@@repo ${path}`, ...block(path)]), ""].join("\n");
};

const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
const failed = (code: number, stderr: string) => ({ code, stdout: "", stderr });
const GIT_SH = "C:/Program Files/Git/bin/sh.exe";

/** git's answers for these checkouts, by folder and command, recording each call, the checkouts read at once, and any
 *  command no checkout answers. Answers come a turn later, so calls made side by side are in flight together. */
function gitFor(repos: Record<string, Repo>, { found = "" } = {}) {
    const calls: Array<{ cwd: string; flags: string[]; args: string[] }> = [],
        unexpected: string[] = [],
        busy = new Map<string, number>();
    let most = 0;
    const answer = (cwd: string, args: string[]) => {
        const key = args.join(" ");
        if (key === "rev-parse --show-toplevel") {
            const top = Object.keys(repos).find((path) => cwd === path || cwd.startsWith(`${path}/`));
            return top
                ? ok(`${top}\n`)
                : failed(128, "fatal: not a git repository (or any of the parent directories): .git");
        }
        const repo = repos[cwd];
        if (!repo) return failed(128, `fatal: cannot change to '${cwd}': No such file or directory`);
        if (key === "rev-parse --path-format=absolute --git-common-dir --absolute-git-dir") return ok(repo.dirs);
        if (key === "remote get-url origin")
            return repo.remote ? ok("https://example.com/app.git\n") : failed(2, "error: No such remote 'origin'");
        if (key === "log -1 --format=%h%x1f%s%x1f%ct")
            return repo.head
                ? ok(`${repo.head}\n`)
                : failed(128, "fatal: your current branch 'main' does not have any commits yet");
        if (key.startsWith("for-each-ref --format=%(refname)%09%(objectname)%09%(symref) refs/remotes/origin/HEAD "))
            return ok(repo.refs ?? "");
        if (key === "status --porcelain=v2 --branch --no-renames") return ok(repo.status);
        if (key === "diff --numstat --no-renames --no-ext-diff --no-textconv --cached") return ok(repo.cached ?? "");
        if (key === "diff --numstat --no-renames --no-ext-diff --no-textconv") return ok(repo.worktree ?? "");
        if (key.startsWith("grep --untracked -I -c -e ^ -- "))
            return ok(
                args
                    .slice(args.indexOf("--") + 1)
                    .filter((path) => repo.lines?.[path])
                    .map((path) => `${path}:${repo.lines?.[path]}\n`)
                    .join(""),
            );
        const base = /^merge-base --all (\S+) HEAD$/.exec(key)?.[1];
        if (base) return repo.bases?.[base] ? ok(`${repo.bases[base]}\n`) : failed(1, "");
        const past = /^rev-list --count (\S+)\.\.HEAD$/.exec(key)?.[1];
        if (past)
            return repo.counts && past in repo.counts
                ? ok(`${repo.counts[past]}\n`)
                : failed(128, "fatal: bad revision");
        unexpected.push(`${cwd}: git ${key}`);
        return failed(1, "unexpected");
    };
    const exec = async (cmd: string, args: string[], _options: any) => {
        if (cmd === "git" && args[0] === "--exec-path") return ok("C:/Program Files/Git/mingw64/libexec/git-core\n");
        // gitShell's check that the sh it found starts.
        if (cmd === GIT_SH && args.join(" ") === "-c exit 0") return ok("");
        if (cmd === GIT_SH && args[0] === "-c" && args[1].endsWith(`\n${FIND_SCRIPT}`) && args.length === 2) return ok(found);
        if (cmd !== "git" || args[0] !== "-C") {
            unexpected.push(`${cmd} ${args.join(" ")}`);
            return failed(1, "unexpected");
        }
        const cwd = args[1];
        let at = 2;
        while (at < args.length && args[at].startsWith("-")) at += args[at] === "-c" ? 2 : 1;
        calls.push({ cwd, flags: args.slice(2, at), args: args.slice(at) });
        busy.set(cwd, (busy.get(cwd) ?? 0) + 1);
        most = Math.max(most, [...busy.values()].filter(Boolean).length);
        await new Promise((resolve) => setImmediate(resolve));
        busy.set(cwd, (busy.get(cwd) ?? 1) - 1);
        return answer(cwd, args.slice(at));
    };
    return { exec, calls, unexpected, most: () => most, of: (cwd: string) => calls.filter((call) => call.cwd === cwd) };
}
const byPath = (repos: any[]) => [...repos].sort((a, b) => (a.path < b.path ? -1 : 1));
const names = (repos: any[]) => repos.map((repo) => repo.name);

test("a home folder: the checkouts one to three folders down, read as SCRIPT reads them", async () => {
    const fs = folderTree(TREE),
        git = gitFor(REPOS);
    const r = await readCheckouts(git.exec, fs, "C:\\Users\\me\\", "", null);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(git.unexpected, []);
    const read = parseRepos(r.stdout, ROOT);
    assert.deepEqual(byPath(read), byPath(parseRepos(scriptSays(ROOT, [APP, WT, WEB, SOLO]), ROOT)));
    // In the order of their paths, as JavaScript sorts them (sh's glob may put app-wt before app).
    assert.deepEqual(names(read), ["Projects/app", "Projects/app-wt", "Projects/clients/web", "solo"]);

    const [app, wt, web, solo] = read;
    assert.deepEqual([app.linked, wt.linked, wt.worktreeOf], [false, true, APP]);
    assert.deepEqual([app.added, app.removed, wt.added, wt.removed, web.added, solo.added], [18, 13, 2, 2, 0, 2]);
    assert.deepEqual(app.base, { ref: "origin/main", name: "main", mergeBase: "b1", count: 2 });
    assert.deepEqual(wt.base, { ref: "origin/main", name: "main", mergeBase: "b2", count: 3 });
    assert.deepEqual([solo.unborn, solo.head, solo.remote], [true, null, null]);
});

test("the search lists only folders it may hold a checkout in, and looks at the third level without listing it", async () => {
    const fs = folderTree(TREE);
    await readCheckouts(gitFor(REPOS).exec, fs, ROOT, "", null);
    assert.deepEqual(
        [...fs.listed].sort(),
        [
            ROOT,
            `${ROOT}/Projects`,
            `${ROOT}/Projects/app`,
            `${ROOT}/Projects/app-wt`,
            `${ROOT}/Projects/clients`,
            SOLO,
        ].sort(),
    );
    assert.deepEqual(
        [...fs.probed].sort(),
        [`${ROOT}/.git`, ...["acme", "notes", "web"].map((name) => `${ROOT}/Projects/clients/${name}/.git`)].sort(),
    );
    const skipped = /AppData|My Documents|Application Data|Local Settings|node_modules|\.config|vendor/;
    assert.ok(![...fs.listed, ...fs.probed].some((path) => skipped.test(path)));
});

test("each checkout runs only the reads it needs: no diff when clean, no staged diff with nothing staged, one grep", async () => {
    const git = gitFor(REPOS);
    await readCheckouts(git.exec, folderTree(TREE), ROOT, "", null);
    const reads = (cwd: string) =>
        git
            .of(cwd)
            .map((call) => call.args[0])
            .sort();
    const FIVE = ["for-each-ref", "log", "remote", "rev-parse", "status"];
    assert.deepEqual(reads(WEB), FIVE);
    assert.deepEqual(reads(SOLO), [...FIVE, "grep"].sort());
    assert.deepEqual(reads(WT), [...FIVE, "diff", "merge-base", "rev-list", "rev-list"].sort());
    assert.ok(!git.of(WT).some((call) => call.args.includes("--cached")));
    assert.deepEqual(reads(APP), [...FIVE, "diff", "diff", "grep", "merge-base", "rev-list"].sort());

    const grep = git.of(APP).find((call) => call.args[0] === "grep");
    assert.deepEqual(grep?.args.slice(grep.args.indexOf("--") + 1), ["blob.bin", "empty.txt", "new.txt"]);
    assert.ok(grep?.flags.includes("--literal-pathspecs"));
    for (const call of git.calls.filter((call) => ["status", "diff"].includes(call.args[0])))
        assert.deepEqual(call.flags, [
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.quotePath=false",
        ]);
    assert.deepEqual(
        [...new Set(git.calls.map((call) => call.cwd))].sort(),
        [ROOT, APP, WT, WEB, SOLO].sort(),
        "no git call in a folder that is not a checkout, but root's own question",
    );
});

test("a root that is a checkout, or inside one, reads that checkout alone", async () => {
    const at = folderTree(TREE),
        atGit = gitFor(REPOS);
    const own = await readCheckouts(atGit.exec, at, APP, "", null);
    assert.deepEqual(parseRepos(own.stdout, APP), parseRepos(scriptSays(APP, [APP]), APP));
    assert.deepEqual(at.listed, []);
    assert.ok(!atGit.calls.some((call) => call.args.includes("--show-toplevel")));

    const inside = `${APP}/src`;
    const r = await readCheckouts(gitFor(REPOS).exec, folderTree(TREE), inside, "", null);
    assert.deepEqual(parseRepos(r.stdout, inside), parseRepos(scriptSays(inside, [APP]), inside));
    assert.deepEqual(names(parseRepos(r.stdout, inside)), ["app"]);
});

test("named checkouts are read again without a search, and one that is gone is left out", async () => {
    const fs = folderTree(TREE),
        git = gitFor(REPOS);
    const r = await readCheckouts(git.exec, fs, ROOT, `${WEB}\n${ROOT}/gone\n`, null);
    assert.equal(r.code, 0);
    assert.deepEqual(parseRepos(r.stdout, ROOT), parseRepos(scriptSays(ROOT, [WEB]), ROOT));
    assert.deepEqual(fs.listed, []);
    assert.ok(!git.calls.some((call) => call.args.includes("--show-toplevel")));
});

test("eight checkouts are read at a time", async () => {
    const paths = Array.from({ length: 20 }, (_, i) => `C:/w/r${String(i).padStart(2, "0")}`);
    const git = gitFor(Object.fromEntries(paths.map((path) => [path, clean(path)])));
    const r = await readCheckouts(git.exec, folderTree([]), "C:/w", paths.join("\n"), null);
    assert.deepEqual(
        parseRepos(r.stdout, "C:/w").map((repo: any) => repo.path),
        paths,
    );
    assert.equal(git.most(), 8);
});

test("a folder Herdr may not list is searched by Git's own sh", async () => {
    const svc = "D:/work/svc";
    const git = gitFor({ [svc]: clean(svc) }, { found: `${svc}\n` });
    const r = await readCheckouts(git.exec, folderTree(TREE), "D:/work", "", null);
    assert.deepEqual(git.unexpected, []);
    assert.deepEqual(parseRepos(r.stdout, "D:/work"), parseRepos(scriptSays("D:/work", [svc]), "D:/work"));
});

test("without git the read fails as git not installed, and another machine or a POSIX path reads with SCRIPT in sh", async () => {
    const missing = await readCheckouts(
        async () => {
            throw new Error("spawn git ENOENT");
        },
        folderTree(TREE),
        ROOT,
        "",
        null,
    );
    assert.equal(missing.code, 127);
    assert.equal(friendlyError(missing), "git isn't installed on this machine.");

    const calls: any[] = [];
    const sh = async (cmd: string, args: string[], options: any) => {
        calls.push([cmd, args, options.on]);
        return ok("@@root /home/me\n");
    };
    const fs = folderTree(TREE);
    await readCheckouts(sh, fs, "/home/me", "", null);
    await readCheckouts(sh, fs, ROOT, "", "wsl");
    assert.deepEqual(calls, [
        ["sh", ["-c", SCRIPT, "sh", "/home/me", ""], null],
        ["sh", ["-c", SCRIPT, "sh", ROOT, ""], "wsl"],
    ]);
    assert.deepEqual([fs.listed, fs.probed], [[], []]);
});

test("a long status lists CAP files and counts them all; new files go to git grep in parts under Windows' command-line limit", async () => {
    const changed = Array.from({ length: CAP + 5 }, (_, i) => `src/f${i}.js`);
    const fresh = Array.from({ length: 150 }, (_, i) => `${"n".repeat(196)}${String(i).padStart(3, "0")}.md`);
    const big = "C:/w/big";
    const repo: Repo = {
        dirs: own(big),
        status: v2({ head: "main" }, [...changed.map((path) => ` M ${path}`), ...fresh.map((path) => `?? ${path}`)]),
        worktree: changed.map((path) => `3\t1\t${path}\n`).join(""),
        lines: Object.fromEntries(fresh.map((path) => [path, 1])),
    };
    const git = gitFor({ [big]: repo });
    const r = await readCheckouts(git.exec, folderTree([]), "C:/w", big, null);
    const [read] = parseRepos(r.stdout, "C:/w");
    assert.equal(read.files.length, CAP);
    assert.equal(read.total, CAP + 5 + 150);
    assert.deepEqual([read.added, read.removed], [3 * (CAP + 5), CAP + 5]);
    assert.ok(read.files.every((file: any) => file.added === 3 && file.removed === 1));
    assert.equal(r.stdout.split("\n").filter((line: string) => line.startsWith("@@n ")).length, CAP);

    // Only the new files among the CAP listed ones are counted, as SCRIPT does: none here, as the changed ones fill it.
    assert.ok(!git.calls.some((call) => call.args[0] === "grep"));
    const listed = { ...repo, status: v2({ head: "main" }, fresh.map((path) => `?? ${path}`)), worktree: "" };
    const again = gitFor({ [big]: listed });
    const [counted] = parseRepos((await readCheckouts(again.exec, folderTree([]), "C:/w", big, null)).stdout, "C:/w");
    const greps = again.calls.filter((call) => call.args[0] === "grep");
    assert.equal(greps.length, 2);
    const parts = greps.map((call) => call.args.slice(call.args.indexOf("--") + 1));
    for (const part of parts) assert.ok(part.join(" ").length < 24_000);
    assert.deepEqual(parts.flat().sort(), [...fresh].sort());
    assert.equal(counted.added, 150);
});

/** The git commands a checkout ran, by their first word, sorted. */
const readsOf = (git: any, cwd: string) =>
    git
        .of(cwd)
        .map((call: any) => call.args[0])
        .sort();
const FULL = ["for-each-ref", "log", "remote", "rev-parse", "status"];

test("a background read runs an unchanged checkout's status and diffs alone, and prints what a full read printed", async () => {
    const fs = folderTree(TREE, gitFiles([APP, WEB, SOLO])),
        git = gitFor(REPOS);
    const full = await readCheckouts(git.exec, fs, ROOT, "", null);
    git.calls.length = 0;
    const again = await readCheckouts(git.exec, fs, ROOT, "", null, true);
    assert.equal(again.stdout, full.stdout);
    assert.deepEqual(readsOf(git, APP), ["diff", "diff", "status"]);
    assert.deepEqual(readsOf(git, WT), ["diff", "status"]);
    assert.deepEqual(readsOf(git, WEB), ["status"]);
    assert.deepEqual(readsOf(git, SOLO), ["status"]);
});

test("a background read reads a checkout in full again after a commit, a new file or a base ref that moved", async () => {
    const texts = gitFiles([APP, WEB, SOLO]),
        repos = { ...REPOS };
    const fs = folderTree(TREE, texts),
        git = gitFor(repos);
    await readCheckouts(git.exec, fs, ROOT, "", null);
    repos[APP] = { ...REPOS[APP], status: REPOS[APP].status.replace("c0ffee0", "beef123") };
    repos[WT] = { ...REPOS[WT], status: v2({ head: "wt" }, [" M a.js", "?? more.txt"]), lines: { "more.txt": 4 } };
    texts[`${WEB}/.git/refs/remotes/origin/main`] = "m2\n";
    git.calls.length = 0;
    const r = await readCheckouts(git.exec, fs, ROOT, "", null, true);
    assert.deepEqual(readsOf(git, APP), [...FULL, "diff", "diff", "grep", "merge-base", "rev-list"].sort());
    assert.deepEqual(readsOf(git, WT), [...FULL, "diff", "grep", "merge-base", "rev-list", "rev-list"].sort());
    assert.deepEqual(readsOf(git, WEB), FULL);
    assert.deepEqual(readsOf(git, SOLO), ["status"]);
    const full = await readCheckouts(gitFor(repos).exec, folderTree(TREE, texts), ROOT, "", null);
    assert.equal(r.stdout, full.stdout);
    assert.ok(r.stdout.includes("@@u more.txt:4"));
});

test("a read the person asks for reads everything, and a background read does once what it kept is ten minutes old", async () => {
    const fs = folderTree(TREE, gitFiles([APP, WEB, SOLO])),
        git = gitFor(REPOS);
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => clock;
    try {
        await readCheckouts(git.exec, fs, ROOT, "", null);
        git.calls.length = 0;
        await readCheckouts(git.exec, fs, ROOT, "", null);
        assert.deepEqual(readsOf(git, WEB), FULL);
        clock += 10 * 60_000;
        git.calls.length = 0;
        await readCheckouts(git.exec, fs, ROOT, "", null, true);
        assert.deepEqual(readsOf(git, WEB), FULL);
        git.calls.length = 0;
        await readCheckouts(git.exec, fs, ROOT, "", null, true);
        assert.deepEqual(readsOf(git, WEB), ["status"]);
    } finally {
        Date.now = realNow;
    }
});

test("where Herdr may not read the git folder, a background read asks git for the base refs", async () => {
    const svc = "D:/work/svc";
    const git = gitFor({ [svc]: { ...clean(svc), refs: REFS } }),
        fs = folderTree([]);
    const full = await readCheckouts(git.exec, fs, "D:/work", svc, null);
    git.calls.length = 0;
    const again = await readCheckouts(git.exec, fs, "D:/work", svc, null, true);
    assert.deepEqual(readsOf(git, svc), ["for-each-ref", "status"]);
    assert.equal(again.stdout, full.stdout);
});

test("version 2's status is printed as version 1's: detached, gone, behind, unmerged, and paths with spaces", async () => {
    const at = (name: string) => `C:/w/${name}`;
    const repos: Record<string, Repo> = {
        [at("detached")]: {
            dirs: own(at("detached")),
            status: [
                "# branch.oid 1234567",
                "# branch.head (detached)",
                "u UU N... 100644 100644 100644 100644 1111111 2222222 3333333 both changed.txt",
                "1 .M N... 100644 100644 100644 1111111 2222222 with  two spaces.txt",
                '? "tab\\there.txt"',
                "? new folder/",
                "",
            ].join("\n"),
        },
        [at("gone")]: { dirs: own(at("gone")), status: v2({ head: "x", upstream: "origin/x" }) },
        [at("behind")]: { dirs: own(at("behind")), status: v2({ head: "x", upstream: "origin/x", ab: "+0 -3" }) },
        [at("both")]: { dirs: own(at("both")), status: v2({ head: "x", upstream: "origin/x", ab: "+2 -3" }) },
        [at("unborn")]: { dirs: own(at("unborn")), status: v2({ oid: "(initial)", head: "main", upstream: "origin/main" }) },
    };
    const r = await readCheckouts(gitFor(repos).exec, folderTree([]), "C:/w", Object.keys(repos).join("\n"), null);
    const statusOf = (name: string) =>
        r.stdout
            .split("@@repo ")
            .find((block: string) => block.startsWith(`${at(name)}\n`))
            ?.split("\n")
            .filter((line: string) => !line.startsWith("@@") && !line.startsWith("=") && line && line !== at(name));
    assert.deepEqual(statusOf("detached"), [
        "## HEAD (no branch)",
        'UU "both changed.txt"',
        ' M "with  two spaces.txt"',
        '?? "tab\\there.txt"',
        '?? "new folder/"',
    ]);
    assert.deepEqual(statusOf("gone"), ["## x...origin/x [gone]"]);
    assert.deepEqual(statusOf("behind"), ["## x...origin/x [behind 3]"]);
    assert.deepEqual(statusOf("both"), ["## x...origin/x [ahead 2, behind 3]"]);
    assert.deepEqual(statusOf("unborn"), ["## No commits yet on main...origin/main [gone]"]);
});
