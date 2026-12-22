// discover.js's search on Windows: which folders it passes over, and the junctions and symbolic links to folders it
// follows. AppData and the old junctions Windows puts in a home folder are passed over there only; a folder of the same
// name elsewhere is searched, as SCRIPT's search in sh does. A junction or a symbolic link to a folder is followed, as
// sh's */ follows it, and a checkout it reaches twice (or through a loop) is listed once.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mod, SH } from "./support/harness.mjs";

const { readCheckouts } = await mod("discover.js");
const { SCRIPT, parseRepos } = await mod("lib.js");

/** A folder tree for Herdr's fs/promises (a folder ends in "/"), with links: a link's entry is not a folder to
 *  readdir's file types (what Node reports for a junction, and Rust for one or a symbolic link), but a path through it
 *  reads its target. Records each path listed and each path probed. */
function linkedTree(paths: string[], links: Record<string, string> = {}) {
    const folders = new Map<string, Map<string, boolean>>();
    const add = (parent: string, name: string, folder: boolean) => {
        if (!folders.has(parent)) folders.set(parent, new Map());
        const entries = folders.get(parent) as Map<string, boolean>;
        entries.set(name, folder || Boolean(entries.get(name)));
    };
    for (const full of paths) {
        const parts = full.replace(/\/$/, "").split("/");
        for (let i = 1; i < parts.length; i++) {
            const folder = i < parts.length - 1 || full.endsWith("/");
            add(parts.slice(0, i).join("/"), parts[i], folder);
            if (folder && !folders.has(parts.slice(0, i + 1).join("/"))) folders.set(parts.slice(0, i + 1).join("/"), new Map());
        }
    }
    for (const link of Object.keys(links)) {
        const at = link.lastIndexOf("/");
        add(link.slice(0, at), link.slice(at + 1), false);
    }
    /** The path a link leads to, links resolved from the left (a loop is followed as far as the path goes). */
    const real = (path: string) => {
        const parts = path.split("/");
        let at = parts[0];
        for (const part of parts.slice(1)) {
            at = `${at}/${part}`;
            if (links[at]) at = links[at];
        }
        return at;
    };
    const listed: string[] = [],
        probed: string[] = [];
    return {
        listed,
        probed,
        real,
        async readdir(path: string, options: any) {
            listed.push(path);
            assert.deepEqual(options, { withFileTypes: true });
            const entries = folders.get(real(path));
            if (!entries) throw Object.assign(new Error(`ENOTDIR: not a directory, scandir '${path}'`), { code: "ENOTDIR" });
            return [...entries].map(([name, folder]) => ({ name, isDirectory: () => folder }));
        },
        async exists(path: string) {
            probed.push(path);
            const at = real(path),
                cut = at.lastIndexOf("/");
            return folders.has(at) || Boolean(folders.get(at.slice(0, cut))?.has(at.slice(cut + 1)));
        },
        async readFile(path: string) {
            throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
        },
    };
}

/** git for a tree's checkouts, each clean on main with no commits: its folders are where its path really leads, as git
 *  resolves junctions and symbolic links. Records the folders git ran in. */
function gitFor(tree: ReturnType<typeof linkedTree>) {
    const ran = new Set<string>();
    const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
    const exec = async (cmd: string, args: string[]) => {
        assert.equal(cmd, "git");
        const cwd = args[1],
            said = args.slice(2).filter((arg) => !arg.startsWith("-") && !arg.includes("=")).join(" ");
        if (args.includes("--show-toplevel")) return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
        ran.add(cwd);
        const real = tree.real(cwd);
        if (said.startsWith("rev-parse")) return ok(`${real}/.git\n${real}/.git\n`);
        if (said.startsWith("status")) return ok("# branch.oid (initial)\n# branch.head main\n");
        if (said.startsWith("for-each-ref")) return ok("");
        return { code: 128, stdout: "", stderr: "fatal: no" };
    };
    return { exec, ran };
}

const found = async (tree: ReturnType<typeof linkedTree>, root: string) => {
    const git = gitFor(tree);
    const r = await readCheckouts(git.exec, tree, root, "", null);
    assert.equal(r.code, 0, r.stderr);
    return parseRepos(r.stdout, root).map((repo: any) => repo.name);
};

test("AppData and the old junctions are passed over directly inside a home folder only", async () => {
    const tree = linkedTree(
        [
            "AppData/Local/tool/.git/",
            "Templates/starter/.git/",
            "Recent/x/.git/",
            "Projects/Templates/starter/.git/",
            "Projects/clients/Recent/.git/",
            "Projects/AppData/tool/.git/",
            "Projects/app/.git/",
        ].map((path) => `C:/Users/me/${path}`),
    );
    assert.deepEqual(await found(tree, "C:/Users/me"), [
        "Projects/AppData/tool",
        "Projects/Templates/starter",
        "Projects/app",
        "Projects/clients/Recent",
    ]);
    assert.ok(!tree.listed.some((path) => /^C:\/Users\/me\/(AppData|Templates|Recent)/.test(path)));
    // The same home folder below a root above it: still passed over, as the home folder's own folders.
    const above = linkedTree(["C:/Users/me/AppData/tool/.git/", "C:/Users/me/Templates/.git/", "C:/Users/me/app/.git/"]);
    assert.deepEqual(await found(above, "C:/Users"), ["me/app"]);
    // A folder that is not a home folder: its Templates and AppData are ordinary folders.
    const work = linkedTree(["D:/work/Templates/starter/.git/", "D:/work/AppData/tool/.git/", "D:/work/Recent/.git/"]);
    assert.deepEqual(await found(work, "D:/work"), ["AppData/tool", "Recent", "Templates/starter"]);
});

test("a junction or a symbolic link to a folder is followed, and a checkout reached twice or through a loop is listed once", async () => {
    const R = "C:/Users/me/code";
    const tree = linkedTree(
        [
            `${R}/notes.txt`,
            `${R}/LICENSE`,
            `${R}/real/app/.git/`,
            `${R}/real/lib/.git/`,
            `${R}/solo/.git/`,
            "C:/Users/me/elsewhere/proj/.git/",
            "C:/Users/me/elsewhere/deep/er/.git/",
        ],
        {
            // A link to a folder outside the search, one to a folder the search also reaches, one back to the root.
            [`${R}/linked`]: "C:/Users/me/elsewhere",
            [`${R}/again`]: `${R}/real`,
            [`${R}/real/loop`]: R,
        },
    );
    assert.deepEqual(await found(tree, R), ["linked/deep/er", "linked/proj", "real/app", "real/lib", "solo"]);
    // A name with an extension is a file: never listed. One without may be a link: it is tried, and fails as a file.
    assert.ok(!tree.listed.includes(`${R}/notes.txt`));
    assert.ok(tree.listed.includes(`${R}/LICENSE`));
});

/** Herdr's fs/promises, as Node's: a junction's entry is not a folder to readdir's file types. */
const nodeFs = {
    readdir,
    readFile,
    exists: (file: string) =>
        access(file).then(
            () => true,
            () => false,
        ),
};
const exec = (cmd: string, args: string[], options: any = {}) =>
    new Promise((resolve, reject) =>
        execFile(cmd, args, { cwd: options.cwd, encoding: "utf8", windowsHide: true }, (error: any, stdout, stderr) => {
            if (error && typeof error.code !== "number") reject(error);
            else resolve({ code: error ? error.code : 0, stdout, stderr });
        }),
    );
const slashed = (file: string) => file.replace(/\\/g, "/");

test("on real junctions the search finds what SCRIPT in Git's sh finds, each checkout once", {
    skip: process.platform !== "win32" && "junctions are Windows'",
    timeout: 120_000,
}, async (t) => {
    const top = slashed(mkdtempSync(path.join(tmpdir(), "wheelhouse-search-")));
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const home = `${top}/home`;
    for (const dir of ["home/Templates/starter", "home/clients/Recent/site", "home/plain/app", "elsewhere/proj"]) {
        mkdirSync(`${top}/${dir}`, { recursive: true });
        execFileSync("git", ["init", "-q", "-b", "main"], { cwd: `${top}/${dir}` });
    }
    symlinkSync(`${top}/elsewhere`, `${home}/linked`, "junction");
    symlinkSync(`${home}/plain`, `${home}/again`, "junction");
    symlinkSync(home, `${home}/plain/loop`, "junction");

    const r = await readCheckouts(exec, nodeFs, home, "", null);
    assert.equal(r.code, 0, r.stderr);
    const read = parseRepos(r.stdout, home);
    assert.deepEqual(
        read.map((repo: any) => repo.name),
        ["Templates/starter", "clients/Recent/site", "linked/proj", "plain/app"],
    );
    // sh lists a checkout once per way to it; the same checkouts, by their git folder.
    const said = parseRepos(execFileSync(SH, ["-c", SCRIPT, "sh", home, ""], { encoding: "utf8" }), home);
    const dirs = (repos: any[]) => [...new Set(repos.map((repo: any) => repo.common.toLowerCase()))].sort();
    assert.ok(said.length > read.length);
    assert.deepEqual(dirs(read), dirs(said));
});
