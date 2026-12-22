// A click on a file opens its working-tree diff in Better Changes' diff tab, which Better Changes' own sidebar drives
// through its shared "better-changes.diff-tabs" entry for the space (better-changes/views/diff.js pick()).
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, flush, load } from "./support/harness.mjs";

const ROOT = "/home/me/work";
// git's output is faked, so the panel reads on a WSL machine, where the mod reads with its sh script.
const scan = `@@root ${ROOT}
@@repo ${ROOT}/app
@@git ${ROOT}/app/.git\t${ROOT}/app/.git
@@head abc1234\x1fwork\x1f1700000000
## main
 M src/changed.ts
M  src/staged.ts
MM src/both.ts
UU src/conflict.ts
?? notes/
=5
`;

async function panel() {
    const ctx: any = context(ROOT, { machine: "wsl", platform: "linux" });
    ctx.exec = async (cmd: string) => ({ code: 0, stdout: cmd === "sh" ? scan : "", stderr: "" });
    ctx.tabs = [{ id: "t1", name: "Terminal" }];
    const { view } = await load();
    for (let i = 0; i < 100 && !view.loaded; i++) await flush(1);
    const repo = view.repos[0];
    const click = (path: string) => view.review(repo, repo.files.find((f: any) => f.path === path));
    return { ctx, repo, click };
}

test("the first click makes Better Changes' diff tab for the file, with the props its own pick() gives it", async () => {
    const { ctx, repo, click } = await panel();
    click("src/changed.ts");
    const source = { cwd: repo.path, on: "wsl" };
    assert.deepEqual(ctx.runs.length, 1);
    const [name, args] = ctx.runs[0];
    assert.equal(name, "tab.new");
    assert.equal(args.space, "s");
    assert.equal(args.name, "changed.ts");
    assert.equal(args.mod, "better-changes");
    assert.equal(args.props.mode, "diff");
    assert.equal(args.props.space, "s");
    assert.deepEqual(args.props.source, source);
    const selection = args.props.selection;
    assert.deepEqual({ ...selection, at: 0 }, {
        context: JSON.stringify(source),
        root: repo.path,
        on: "wsl",
        path: "src/changed.ts",
        scope: "unstaged",
        at: 0,
    });
    const entry = ctx.shared["better-changes.diff-tabs"].s;
    assert.deepEqual(entry.source, source);
    assert.deepEqual(entry.selection, selection);
    assert.equal(typeof entry.pending, "number");
    assert.deepEqual(ctx.shared["better-changes.selection"], selection);
    // Better Changes' diff tab shows a pick only when its context is the JSON of the source the tab follows.
    assert.equal(entry.selection.context, JSON.stringify(entry.source));
});

test("a second click while the tab is still opening retargets it instead of making another", async () => {
    const { ctx, click } = await panel();
    click("src/changed.ts");
    const pending = ctx.shared["better-changes.diff-tabs"].s.pending;
    click("src/staged.ts");
    assert.deepEqual(
        ctx.runs.map(([name]: [string]) => name),
        ["tab.new"],
    );
    const entry = ctx.shared["better-changes.diff-tabs"].s;
    assert.equal(entry.selection.path, "src/staged.ts");
    assert.equal(entry.pending, pending);
});

test("once the tab exists, a click renames and selects it", async () => {
    const { ctx, click } = await panel();
    ctx.tabs.push({ id: "t2", name: "changed.ts" });
    ctx.panes.push({ pane: "bc", tab: "t2", mod: "better-changes" });
    ctx.shared["better-changes.diff-tabs"] = { other: { source: { cwd: "/x", on: null } } };
    click("src/both.ts");
    assert.deepEqual(ctx.runs, [
        ["tab.rename", { id: "t2", name: "both.ts" }],
        ["tab.select", { id: "t2" }],
    ]);
    const tabs = ctx.shared["better-changes.diff-tabs"];
    assert.equal(tabs.s.selection.path, "src/both.ts");
    assert.equal(tabs.s.pending, null);
    assert.deepEqual(tabs.other, { source: { cwd: "/x", on: null } }, "another space's tab is left alone");
});

test("the diff shown is the unstaged one when there is any, else the staged one, and a conflict as a conflict", async () => {
    const { ctx, click } = await panel();
    const scopes: Record<string, string> = {};
    for (const path of ["src/changed.ts", "src/staged.ts", "src/both.ts", "src/conflict.ts"]) {
        click(path);
        scopes[path] = ctx.shared["better-changes.diff-tabs"].s.selection.scope;
    }
    assert.deepEqual(scopes, {
        "src/changed.ts": "unstaged",
        "src/staged.ts": "staged",
        "src/both.ts": "unstaged",
        "src/conflict.ts": "conflict",
    });
});

test("an untracked folder opens nothing: Better Changes lists the files inside it, never the folder", async () => {
    const { ctx, click } = await panel();
    click("notes/");
    assert.deepEqual(ctx.runs, []);
    assert.equal(ctx.shared["better-changes.diff-tabs"], undefined);
});
