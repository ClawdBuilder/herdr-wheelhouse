// The PR & CI list by repository: prCards' bands and their order, and the panel drawing a folder of many repositories
// and a single one. GitHub is not asked: the tests hand the panel what a read would have stored.
import "./support/use-prs.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, flush, load, mod } from "../wheelhouse-git/support/harness.mjs";

const check = (bucket: string, name = bucket) => ({ name, bucket, url: null });
const pr = (n: number, slug: string, extra: any = {}) => ({
    id: null,
    n,
    title: `PR ${n}`,
    url: `https://github.com/${slug}/pull/${n}`,
    draft: false,
    state: "OPEN",
    review: "",
    branch: `b${n}`,
    updated: null,
    author: "me",
    mergeable: null,
    slug,
    checks: [check("pass")],
    additions: 0,
    deletions: 0,
    ...extra,
});
const repo = (path: string, slug: string | null, extra: any = {}) => ({
    path: `/w/${path}`,
    name: path,
    branch: "feature",
    slug,
    onDefault: false,
    upstream: null,
    status: "nopr",
    pr: null,
    err: null,
    ...extra,
});

// Five checkouts in three GitHub repositories, plus one with no remote and one on its default branch.
const workspace = {
    repos: [
        repo("app", "me/app", { status: "pr", pr: pr(1, "me/app") }),
        repo("app-wt", "me/app", { status: "pr", pr: pr(2, "me/app", { checks: [check("fail", "lint")] }) }),
        repo("api", "me/api", { status: "pr", pr: pr(3, "me/api", { checks: [check("pending")] }) }),
        repo("api-wt", "me/api", { status: "nopr" }),
        repo("docs", "me/docs", { status: "merged", pr: pr(4, "me/docs", { state: "MERGED" }) }),
        repo("trunk", "me/trunk", { status: "nopr", onDefault: true }),
        repo("local", null, { status: "noremote" }),
    ],
};

test("prState reads a pull request as fail, pending, unknown, pass, merged or closed", async () => {
    const { prState } = await mod("lib.js");
    assert.equal(prState(pr(1, "a/b", { checks: [check("fail"), check("pass")] })), "fail");
    assert.equal(prState(pr(1, "a/b", { review: "CHANGES_REQUESTED" })), "fail");
    assert.equal(prState(pr(1, "a/b", { mergeable: "CONFLICTING" })), "fail");
    assert.equal(prState(pr(1, "a/b", { checks: [check("pending"), check("pass")] })), "pending");
    assert.equal(prState(pr(1, "a/b", { checks: null })), "unknown");
    assert.equal(prState(pr(1, "a/b")), "pass");
    assert.equal(prState(pr(1, "a/b", { state: "MERGED" })), "merged");
    assert.equal(prState(pr(1, "a/b", { state: "CLOSED" })), "closed");
});

test("Workspace groups checkouts by repository, the most urgent band and line first, the quiet ones apart", async () => {
    const { prCards } = await mod("lib.js");
    const { cards, quiet } = prCards(workspace, "main");
    assert.deepEqual(
        cards.map((c: any) => c.name),
        ["app", "api"],
    );
    // app: the failing #2 before the passing #1; api: its PR, then the worktree's branch with none.
    assert.deepEqual(
        cards[0].items.map((i: any) => i.pr?.n),
        [2, 1],
    );
    assert.deepEqual(
        cards[1].items.map((i: any) => i.kind),
        ["pr", "nopr"],
    );
    assert.deepEqual(
        quiet.map((c: any) => [c.name, c.parked]),
        [
            ["docs", null],
            ["trunk", null],
            ["local", "no remote"],
        ],
    );
});

test("two checkouts on one branch share its line", async () => {
    const { prCards } = await mod("lib.js");
    const same = pr(7, "me/app");
    const { cards } = prCards(
        { repos: [repo("app", "me/app", { status: "pr", pr: same }), repo("clone", "me/app", { status: "pr", pr: same })] },
        "main",
    );
    assert.equal(cards[0].items.length, 1);
    assert.equal(cards[0].items[0].where, "app, clone");
});

test("Mine groups your pull requests by repository", async () => {
    const { prCards } = await mod("lib.js");
    const { cards, quiet } = prCards({ inFolder: ["me/a", "me/b"], prs: [pr(1, "me/a"), pr(2, "me/b", { checks: null }), pr(3, "me/a")] }, "mine");
    assert.deepEqual(
        cards.map((c: any) => [c.name, c.items.length]),
        [
            ["b", 1],
            ["a", 2],
        ],
    );
    assert.deepEqual(quiet, []);
});

test("bands of one urgency go alphabetically, whatever was updated last", async () => {
    const { prCards } = await mod("lib.js");
    const fail = { checks: [check("fail")] };
    const prs = [pr(1, "me/zeta"), pr(2, "you/Alpha"), pr(3, "me/gamma", fail), pr(4, "me/beta", fail), pr(5, "me/alpha")];
    assert.deepEqual(
        prCards({ prs, inFolder: prs.map((p) => p.slug.toLowerCase()) }, "mine").cards.map((c: any) => `${c.owner}/${c.name}`),
        ["me/beta", "me/gamma", "me/alpha", "you/Alpha", "me/zeta"],
    );
});

test("Mine on a folder lists only your pull requests in the folder's repositories", async () => {
    const { prCards, minePrs } = await mod("lib.js");
    // The folder holds me/app (its remote says Me/App) and me/api; me/other is elsewhere on GitHub.
    const data = { prs: [pr(1, "Me/App"), pr(2, "me/other", { checks: null }), pr(3, "me/api")], inFolder: ["me/app", "me/api"] };
    const { cards, quiet } = prCards(data, "mine");
    assert.deepEqual(
        [...cards, ...quiet].map((c: any) => c.name),
        ["api", "App"],
    );
    assert.deepEqual(
        minePrs(data).map((p: any) => p.n),
        [1, 3],
    );
    // A filter does not reach outside the folder either.
    assert.deepEqual(prCards(data, "mine", "#2").cards, []);
    // An older cache with no scope must not expose another folder's pull requests.
    assert.equal(prCards({ prs: data.prs }, "mine").cards.length, 0);
});

test("a filter keeps matching lines, a band whose name matches keeps all, and quiet matches show", async () => {
    const { prCards } = await mod("lib.js");
    assert.deepEqual(
        prCards(workspace, "main", "#3").cards.map((c: any) => [c.name, c.items.length]),
        [["api", 1]],
    );
    assert.deepEqual(
        prCards(workspace, "main", "APP").cards.map((c: any) => [c.name, c.items.length]),
        [["app", 2]],
    );
    assert.deepEqual(
        prCards(workspace, "main", "docs").cards.map((c: any) => c.name),
        ["docs"],
    );
});

async function panel() {
    const ctx: any = context("/w", { machine: "wsl", platform: "linux" });
    ctx.exec = async () => ({ code: 1, stdout: "", stderr: "offline in tests" });
    const loaded = await load();
    await flush();
    const { view, cx } = loaded;
    const show = (single: boolean, tab: string, data: any) => {
        view.error = null;
        view.single = single;
        view.tab = tab;
        view.data = { [tab]: data };
        view.loadedAt = { [tab]: Date.now() };
        view.loadedContext = view.contextKey;
    };
    const draw = () => {
        ctx.drawn = [];
        view.render(cx);
        const drawn = ctx.drawn;
        ctx.drawn = null;
        return drawn;
    };
    return { view, cx, ctx, show, draw };
}

test("a folder of many repositories draws a band per repository, urgent ones open, quiet ones folded", async () => {
    const { view, cx, show, draw } = await panel();
    show(false, "main", workspace);
    let drawn = draw();
    assert.ok(drawn.includes("Workspace") && drawn.includes("Mine"), "the switch");
    assert.ok(drawn.includes("app") && drawn.includes("api"));
    // app needs fixing and api waits on checks, so both are open and show their lines.
    assert.ok(drawn.includes("PR 2") && drawn.includes("PR 1") && drawn.includes("PR 3"));
    assert.ok(drawn.includes("3 repos with no open pull request"));
    assert.ok(!drawn.includes("PR 4"), "the merged one waits in the fold");
    assert.ok(drawn.includes("3 PRs · 1 failing"), "the header's count");
    assert.deepEqual(view.cardKeys, ["me/app", "me/api"]);
    view.quietOpen = true;
    drawn = draw();
    assert.ok(drawn.includes("docs") && drawn.includes("not on GitHub") === false && drawn.includes("no remote"));
    // A pull request's line opens its facts, checks and links.
    view.toggleChecks(workspace.repos[1].pr, cx);
    drawn = draw();
    assert.ok(drawn.includes("lint") && drawn.includes("Open on GitHub"));
});

test("a band shows six lines until asked for all", async () => {
    const { view, show, draw } = await panel();
    const prs = Array.from({ length: 9 }, (_, i) => pr(i + 1, "me/big", { checks: [check("fail")] }));
    show(false, "mine", { prs, inFolder: ["me/big"] });
    let drawn = draw();
    assert.ok(drawn.includes("PR 6") && !drawn.includes("PR 7"));
    assert.ok(drawn.includes("Show all 9"));
    view.cardAll.add("me/big");
    drawn = draw();
    assert.ok(drawn.includes("PR 9") && drawn.includes("Show fewer"));
});

test("Mine draws and reads only the folder's pull requests, nothing from elsewhere on GitHub", async () => {
    const { view, cx, ctx, show, draw } = await panel();
    const graphql: string[] = [];
    let release = () => {};
    const answered = new Promise<void>((resolve) => (release = resolve));
    ctx.exec = async (cmd: string, args: string[]) => {
        if (cmd === "gh" && args[0] === "api") graphql.push(args.join(" "));
        await answered; // GitHub answers once the test has seen the read under way
        return { code: 0, stdout: JSON.stringify({ data: { nodes: [] } }), stderr: "" };
    };
    show(false, "mine", null);
    const raw = (n: number, slug: string) => ({
        id: `PR_${n}`,
        repository: { name: slug.split("/")[1], nameWithOwner: slug },
        number: n,
        title: `PR ${n}`,
        url: `https://github.com/${slug}/pull/${n}`,
        isDraft: false,
        updatedAt: "2026-12-01T00:00:00Z",
    });
    const early = Promise.resolve({ data: [raw(1, "me/app"), raw(2, "vendor/other"), raw(3, "vendor/far")] });
    const loading = view.loadMine(cx, view.contextKey, early, { repos: [{ slug: "Me/App" }] });
    await flush();
    let drawn = draw();
    assert.ok(drawn.includes("app") && drawn.includes("reading…"), "the folder's repository, its checks being read");
    assert.ok(!drawn.some((s: string) => /other|far/.test(s)), "your pull requests elsewhere are not drawn");
    release();
    await loading;
    drawn = draw();
    assert.equal(graphql.length, 1);
    assert.ok(graphql[0].includes("PR_1") && !/PR_2|PR_3/.test(graphql[0]), "only the folder's checks are read");
    assert.ok(drawn.includes("1 PR") && !drawn.includes("None of your open pull requests"));
});

test("repositories with no open pull request are one list: name, owner, and their branch or why", async () => {
    const { view, show, draw } = await panel();
    show(false, "main", {
        repos: [
            repo("trunk", "me/trunk", { status: "nopr", onDefault: true, branch: "main" }),
            repo("local", null, { status: "noremote" }),
            repo("docs", "me/docs", { status: "merged", pr: pr(4, "me/docs", { state: "MERGED" }) }),
        ],
    });
    view.quietOpen = true;
    const drawn = draw();
    assert.ok(drawn.includes("3 repos with no open pull request"));
    assert.ok(drawn.includes("trunk") && drawn.includes("main"));
    assert.ok(drawn.includes("local") && drawn.includes("no remote"));
    assert.ok(drawn.includes("docs") && drawn.includes("#4 merged"));
    assert.ok(!drawn.includes("No feature branch with a pull request here"), "no empty band to open");
});

test("Mine says so when none of yours is in the folder's repos", async () => {
    const { show, draw } = await panel();
    show(false, "mine", { prs: [], inFolder: ["me/app"] });
    const drawn = draw();
    assert.ok(drawn.includes("None of your open pull requests is in this folder's repos."));
    assert.ok(!drawn.some((s: string) => s.includes("far")), "nor a line for those elsewhere");
});

test("Mine says so when gh cannot be started on the machine", async () => {
    const { view, cx, ctx } = await panel();
    ctx.exec = async () => {
        throw new Error("cannot start gh: No such file or directory (os error 2)");
    };
    await assert.rejects(view.loadMine(cx, view.contextKey, null, { repos: [] }), /can't start gh/);
});

test("inside one repository: one band with THIS BRANCH and OPEN", async () => {
    const { show, draw } = await panel();
    show(true, "main", {
        slug: "me/app",
        branch: "feature",
        name: "app",
        here: pr(5, "me/app"),
        runs: null,
        runsError: null,
        list: [pr(6, "me/app"), pr(8, "me/app")],
    });
    const drawn = draw();
    assert.ok(drawn.includes("Repo") && drawn.includes("THIS BRANCH") && drawn.includes("OPEN"));
    assert.ok(drawn.includes("PR 5") && drawn.includes("PR 6") && drawn.includes("PR 8"));
});
