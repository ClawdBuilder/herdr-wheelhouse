import assert from "node:assert/strict";
import { context, flush, load } from "./harness.mjs";

// Use an actual stack with both children. An absent block is a standalone mod pane in Herdr.
export async function checkVisibility(mod) {
    const ctx = context("/first", { machine: "wsl", platform: "linux" });
    ctx.layout = {
        type: "stack",
        active: "usage",
        children: [{ id: "usage", content: { mod: "sandglass" } }, { id: "test", content: { mod } }],
    };
    const reads = [];
    ctx.exec = async (cmd, args) => {
        assert.equal(cmd, "sh");
        reads.push(args[3]);
        return { code: 0, stdout: "", stderr: "" };
    };
    const { cx, view, timers } = await load();
    await flush();
    for (const name of ["second", "last"]) {
        ctx.folder = ctx.panes[0].cwd = ctx.focused.cwd = "/" + name;
        view.tick(cx);
        await flush();
    }
    assert.deepEqual(reads, [], "no reads during hidden init or navigation");
    ctx.layout.active = "test";
    for (let i = 0; i < 3; i++) view.render(cx);
    for (const timer of timers.filter((t) => t.ms === 0)) timer.fn(cx);
    await flush();
    view.tick(cx);
    await flush();
    assert.deepEqual(reads, ["/last"], "only the newest folder is read on reveal");
    ctx.visible = false;
    view.refreshScheduler.sweep(1);
    view.tick(cx);
    await flush();
    assert.equal(reads.length, 1, "no periodic read while minimized");
}
