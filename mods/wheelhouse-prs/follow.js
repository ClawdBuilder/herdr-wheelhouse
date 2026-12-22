// Which folder the panel shows (from jig-herdr's repo panels).
// Follow the focused terminal by default, or the space's folder when the header says Space. The choice is per space, and
// one for both git panels: Changes and PR & CI keep it in Herdr's shared state under FOLLOW, so flipping it in one flips
// the other. A choice made before that, in this mod's localStorage, still counts until the next flip.
import { focused, panes, setShared, shared, spaces } from "herdr";

import { pickRoot, readFollow as ownFollow, writeFollow as keepFollow } from "./follow-state.js";

const FOLLOW = "wheelhouse.follow"; // { [space id]: true (Terminal) | false (Space) }, the same key in wheelhouse-git

export function readFollow(spaceId) {
    const said = shared(FOLLOW)?.[spaceId ?? "none"];
    return typeof said === "boolean" ? said : ownFollow(spaceId);
}

export function writeFollow(spaceId, follow) {
    keepFollow(spaceId, follow);
    setShared(FOLLOW, { ...(shared(FOLLOW) ?? {}), [spaceId ?? "none"]: follow });
}

export function location(follow) {
    const space = spaces().find((s) => s.active);
    const f = focused();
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
    // Herdr names a Windows folder with backslashes; git, the Changes panel and the folder button use slashes.
    return { root: /^([A-Za-z]:\\|\\\\)/.test(root ?? "") ? root.replace(/\\/g, "/") : root, on, space: space?.id, follow };
}
