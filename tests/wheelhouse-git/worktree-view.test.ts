// The Changes list's Repos | Worktrees switch: which bands each view draws and in what order (arrangeBands), the agents
// shown in each checkout (agentPanes, agentsByCheckout), and the panel drawing both views. git's output is faked, so the
// panel reads on a WSL machine, where the mod reads with its sh script.
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, flush, load, mod } from "./support/harness.mjs";

const ROOT = "/home/me/work";
const block = (name: string, own: string, status: string) => `@@repo ${ROOT}/${name}
@@git ${ROOT}/app/.git\t${own}
@@head abc1234\x1fwork\x1f1700000000
${status}
`;
// app is clean; its worktree wt-a has a change and wt-b is clean; lib is another clean repository.
const scan = `@@root ${ROOT}
${block("app", `${ROOT}/app/.git`, "## main")}${block("wt-a", `${ROOT}/app/.git/worktrees/wt-a`, "## feature-a\n M src/a.ts\n=1")}${block(
    "wt-b",
    `${ROOT}/app/.git/worktrees/wt-b`,
    "## feature-b",
)}@@repo ${ROOT}/lib
@@git ${ROOT}/lib/.git\t${ROOT}/lib/.git
@@head abc1234\x1fwork\x1f1700000000
## main
`;

async function read() {
    const lib = await mod("lib.js");
    const repos = lib.parseRepos(scan, ROOT);
    const groups = lib.groupRepos(repos);
    const states = lib.groupCheckouts(repos);
    const names = (list: any[]) => list.map((b) => b.repo.folder);
    return { lib, repos, groups, states, names };
}

test("with no switch every checkout is a band, a changed worktree first", async () => {
    const { lib, groups, states, names } = await read();
    const { bands, clean } = lib.arrangeBands(groups, states, { scope: "all" });
    assert.deepEqual(names(bands), ["wt-a"]);
    assert.deepEqual(names(clean), ["app", "wt-b", "lib"]);
});

test("Repos draws one band per repository, raised by its worktree's change", async () => {
    const { lib, groups, states, names } = await read();
    const { bands, clean } = lib.arrangeBands(groups, states, { scope: "repos" });
    assert.deepEqual(names(bands), ["app"]);
    assert.deepEqual(names(clean), ["lib"]);
    assert.deepEqual(
        lib.worktreesOf(groups, bands[0].repo).map((r: any) => r.folder),
        ["wt-a", "wt-b"],
    );
});

test("Worktrees draws only the linked worktrees, none indented", async () => {
    const { lib, groups, states, names } = await read();
    const { bands, clean } = lib.arrangeBands(groups, states, { scope: "worktrees" });
    assert.deepEqual(names(bands), ["wt-a"]);
    assert.deepEqual(names(clean), ["wt-b"]);
    assert.ok([...bands, ...clean].every((b) => b.nested === false));
});

test("a clean checkout kept (focused, or with a note) keeps its band in every view", async () => {
    const { lib, groups, states, names } = await read();
    const keep = (repo: any) => repo.folder === "wt-b";
    assert.deepEqual(names(lib.arrangeBands(groups, states, { scope: "worktrees", keep }).bands), ["wt-a", "wt-b"]);
    assert.deepEqual(names(lib.arrangeBands(groups, states, { scope: "repos", keep: (r: any) => r.folder === "lib" }).bands), [
        "app",
        "lib",
    ]);
});

test("an agent belongs to the deepest checkout its folder is in, on the checkout's machine only", async () => {
    const { lib, repos } = await read();
    const spaces = [
        { id: "s", machine: "wsl", tabs: [{ id: "t1" }] },
        { id: "w", machine: null, tabs: [{ id: "t2" }] },
    ];
    const panes = [
        { tab: "t1", terminal: "a", cwd: `${ROOT}/wt-a/src`, status: "working", program: { agent: true, name: "Claude Code" } },
        { tab: "t1", terminal: "b", cwd: `${ROOT}/app`, status: "idle", program: { agent: true, name: "Codex", icon: "x.svg", tint: true } },
        { tab: "t1", terminal: "c", cwd: `${ROOT}/app`, status: "idle", program: { agent: false, name: "bash", shell: true } },
        { tab: "t2", terminal: "d", cwd: `${ROOT}/app`, status: "working", program: { agent: true, name: "Pi" } },
    ];
    const agents = lib.agentPanes(panes, spaces, "wsl");
    assert.deepEqual(
        agents.map((a: any) => a.name),
        ["Claude Code", "Codex"],
    );
    const found = lib.agentsByCheckout(repos, agents);
    assert.deepEqual(found.get(`${ROOT}/wt-a`).map((a: any) => a.name), ["Claude Code"]);
    assert.deepEqual(found.get(`${ROOT}/app`), [{ cwd: `${ROOT}/app`, status: "idle", name: "Codex", icon: "x.svg", tint: true }]);
    assert.equal(found.get(`${ROOT}/lib`), undefined);
});

async function panel(stdout = scan) {
    const ctx: any = context(ROOT, { machine: "wsl", platform: "linux" });
    ctx.exec = async (cmd: string) => ({ code: 0, stdout: cmd === "sh" ? stdout : "", stderr: "" });
    ctx.tabs = [{ id: "t1", name: "Terminal" }];
    ctx.panes.push({
        pane: "a",
        tab: "t1",
        terminal: "t9",
        cwd: `${ROOT}/wt-a`,
        status: "working",
        program: { agent: true, name: "Claude Code" },
    });
    const loaded = await load();
    for (let i = 0; i < 100 && !loaded.view.loaded; i++) await flush(1);
    const draw = () => {
        ctx.drawn = [];
        loaded.view.render(loaded.cx);
        const drawn = ctx.drawn;
        ctx.drawn = null;
        return drawn;
    };
    return { ...loaded, ctx, draw };
}

test("the panel offers Repos | Worktrees once a worktree is read, and Repos lists a band's worktrees inside it", async () => {
    const { view, cx, draw } = await panel();
    let drawn = draw();
    assert.ok(drawn.includes("Repos") && drawn.includes("Worktrees"), "the switch is drawn");
    assert.equal(view.scopeShown(), "repos");
    assert.deepEqual(
        view.bands.map((r: any) => r.folder),
        ["app"],
    );
    // The repository is clean, but its worktree wt-a has changes, so its band opens to list them.
    assert.ok(drawn.includes("WORKTREES"), "a changed worktree opens its repository's band");
    view.setOpen(`${ROOT}/app`, false);
    assert.ok(!draw().includes("WORKTREES"), "a folded band lists nothing");
    view.setOpen(`${ROOT}/app`, true);
    drawn = draw();
    assert.ok(drawn.includes("WORKTREES"));
    assert.ok(drawn.includes("wt-a") && drawn.includes("wt-b"));
    assert.equal(view.agents.get(`${ROOT}/wt-a`)?.[0]?.name, "Claude Code");
    // A worktree's line opens it in the Worktrees view.
    const wt = view.repos.find((r: any) => r.folder === "wt-a");
    view.showWorktree(wt, cx);
    drawn = draw();
    assert.equal(view.scopeShown(), "worktrees");
    assert.equal(view.activeRepo, wt.path);
    assert.deepEqual(
        view.bands.map((r: any) => r.folder),
        ["wt-a"],
    );
    assert.ok(drawn.includes("1 clean worktree"));
    // In Worktrees a band's hint is the repository it is a worktree of.
    assert.ok(drawn.includes("app"));
});

test("a folder with no worktree shows no switch and the list as before", async () => {
    const plain = `@@root ${ROOT}
@@repo ${ROOT}/lib
@@git ${ROOT}/lib/.git\t${ROOT}/lib/.git
@@head abc1234\x1fwork\x1f1700000000
## main
 M x.ts
=1
`;
    const { view, draw } = await panel(plain);
    const drawn = draw();
    assert.equal(view.scopeShown(), "all");
    assert.ok(!drawn.includes("Worktrees"));
    assert.deepEqual(
        view.bands.map((r: any) => r.folder),
        ["lib"],
    );
});
