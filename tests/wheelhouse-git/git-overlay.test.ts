// The branch picker as Herdr shows it: a refused switch says why. git's output is faked, so the picker reads on a WSL
// machine, where the mod reads with its sh script.
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, flush, loadFile } from "./support/harness.mjs";

const state = (dirty: number) => `@@top /r
@@current main
@@ref refs/heads/main\t/r
@@ref refs/remotes/origin/feature\t
@@originhead origin/main
@@has-main
@@dirty ${dirty}
`;

test("a refused switch renders its reason in the picker", async () => {
    const ctx: any = context("/r", { machine: "wsl", platform: "linux" });
    ctx.exec = async (cmd: string, args: string[]) => ({ code: 0, stdout: cmd === "sh" ? state(1) : "", stderr: "" });
    const { view, cx } = await loadFile("picker.js", "BranchPicker", {
        overlay: {},
        picker: { on: "wsl", path: "/r", name: "r" },
    });
    await flush();
    assert.match(String(view.warning), /1 file with uncommitted changes/);
    const feature = view.branches.find((b: any) => b.remote);
    view.pick(cx, feature);
    await flush();
    assert.match(String(view.message), /uncommitted changes/);
    view.render(cx);
});
