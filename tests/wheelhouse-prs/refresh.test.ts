import "./support/use-prs.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, flush, load, mod } from "../wheelhouse-git/support/harness.mjs";
import { checkVisibility } from "../wheelhouse-git/support/visibility.mjs";

const lib = await mod("lib.js");
const raw = (slug: string, id: string) => ({
    id, number: 1, title: "Example", state: "OPEN", url: "https://github.com/" + slug + "/pull/1",
    repository: { nameWithOwner: slug }, headRepository: { nameWithOwner: slug }, headRefName: "topic",
});
const ok = (data: any) => ({ code: 0, stdout: JSON.stringify(data), stderr: "" });
const commit = (state: string, hasNextPage = false) => ({
    commits: { nodes: [{ commit: { statusCheckRollup: {
        state, contexts: { nodes: [{ name: "build", conclusion: "SUCCESS" }], pageInfo: { hasNextPage } },
    } } }] },
});
async function panel() {
    const ctx = context("/a", { machine: "wsl", platform: "linux" });
    ctx.exec = async () => ({ code: 0, stdout: "", stderr: "" });
    const result = await load();
    await flush();
    return { ...result, ctx };
}

test("PR & CI only reads when shown", () => checkVisibility("wheelhouse-prs"));

test("a finished terminal under a Windows folder refreshes PR & CI", async () => {
    const { terminalFinished } = await mod("refresh.js");
    const before = [{ address: "t", status: "working" }];
    const after = [{ address: "t", status: "done", cwd: "c:\\Repo\\src" }];
    assert.equal(terminalFinished(before, after, "C:/repo"), true);
    assert.equal(terminalFinished(before, after, "C:/rep"), false);
});

test("missing, skipped, partial and failing check results cannot produce a green check", () => {
    const state = (node: any) => lib.prState(lib.shapeNode(node, "me/a"));
    assert.equal(state({}), "unknown");
    assert.equal(lib.prState({ checks: [] }), "unknown");
    assert.equal(lib.prState({ checks: [{ bucket: "skip" }] }), "unknown");
    assert.equal(state(commit("SUCCESS")), "pass");
    assert.equal(state(commit("SUCCESS", true)), "unknown");
    assert.equal(state(commit("FAILURE", true)), "fail");
    assert.equal(state(commit("PENDING", true)), "pending");
});

test("Mine scopes stored rows before requesting checks, retaining conflicts on both lookup paths", async () => {
    const { view, cx, ctx } = await panel();
    ctx.exec = async (_cmd: string, args: string[]) => {
        if (args[0] === "pr") return ok({ mergeable: "CONFLICTING", statusCheckRollup: [{ conclusion: "SUCCESS" }] });
        assert.doesNotMatch(args.join(" "), /OUTSIDE/);
        return ok({ data: { nodes: [{ id: "A", mergeable: "CONFLICTING", ...commit("SUCCESS") }] } });
    };
    const reply = Promise.resolve({ data: [raw("me/a", "A"), raw("other/b", "OUTSIDE")] });
    const data = await view.loadMine(cx, view.contextKey, reply, { repos: [{ slug: "Me/A" }] });
    assert.equal(data.prs.length, 1);
    assert.equal(lib.prState(data.prs[0]), "fail");
    const retry = lib.shapePr(raw("me/a", "A"), "me/a");
    await view.fetchChecks(retry, cx);
    assert.equal(lib.prState(retry), "fail");
});

test("a delayed Mine reply cannot overwrite a single repo or the same folder after a round trip", async () => {
    const { view, cx } = await panel();
    const first = view.where;
    let resolve: any;
    const reply = new Promise((r) => resolve = r);
    const read = view.loadMine(cx, view.contextKey, reply, { repos: [{ slug: "me/a" }] });
    view.enter({ ...first, root: "/b" });
    view.enter(first);
    view.single = true;
    view.tab = "mine";
    view.data.mine = { list: [], here: null };
    resolve({ data: [raw("me/a", "A")] });
    await read;
    assert.deepEqual(view.data.mine, { list: [], here: null });
    assert.deepEqual(view.shownPrs(), []);
});

test("branch selection checks the head repo, prefers open, and respects explicit bindings", () => {
    const repo = { slug: "me/a", branch: "topic" };
    const mine = raw(repo.slug, "A");
    const other = raw("fork/a", "B");
    const old = { ...mine, state: "CLOSED" };
    const result = { b0: { nodes: [other, mine] }, b0Past: { nodes: [old] } };
    const { where } = lib.branchesQuery([repo]);
    const answer = lib.readBranches({ data: { r0: result } }, where).get(lib.lookupKey(repo));
    assert.equal(answer.pr.id, "A");
    assert.equal(answer.pr.state, "OPEN");
    assert.equal(lib.branchPr(repo, [other]), null);
    const line = lib.describeLine("/a", "*\trefs/heads/topic\t\t", "remote.origin.url https://github.com/me/a.git\nbranch.topic.herdr-pr upstream/app#42");
    const bound = lib.parseRepos(line).repos[0];
    assert.equal(bound.slug, "upstream/app");
    assert.ok(!("remote" in bound));
    assert.match(lib.branchesQuery([bound]).query, /pullRequest\(number: 42\)/);
    assert.equal(lib.branchResult(bound, { here: { ...other, number: 42 } }, "here").id, "B");
});

test("single-repository Mine finds the branch and other PRs with one gh invocation", async () => {
    const { view, ctx } = await panel();
    let reads = 0;
    ctx.exec = async () => {
        reads++;
        return ok([raw("me/a", "A"), { ...raw("me/a", "B"), number: 2, headRefName: "other" }]);
    };
    const data = await view.loadOne({ repos: [{ slug: "me/a", path: "/a", branch: "topic" }] }, "mine");
    assert.equal(reads, 1);
    assert.equal(data.here.n, 1);
    assert.deepEqual(data.list.map((p: any) => p.n), [2]);
});
