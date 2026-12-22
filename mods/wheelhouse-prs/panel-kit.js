// The look of the Changes and PR & CI panels: bands, section headers, file marks, counts, chips, switches and buttons.
// The same file sits in wheelhouse-git and wheelhouse-prs (npm run check compares them), so both panels share one design.
// Pure: no module state, no timers, no host calls, no stored `cx`. Every colour is a theme token the caller passes in, so
// light and dark layouts both work. The skeleton and the status line are patterns adapted from runkids/skillshare (MIT);
// see NOTICE.
import { h_flex, v_flex } from "gpui-base";
import { div, image, svg } from "gpui-kit";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;

/** Text sizes in px (Herdr zooms them with the window): names at the UI's size, detail a step down. */
export const TEXT = { title: 13, name: 12.5, detail: 11.5, small: 11, label: 10.5 };

const stop = (_e, cx) => cx.stop_propagation();
const isCount = (n) => typeof n === "number" && Number.isFinite(n);

/** Hover looks for a press: lifted onto the hover colour with brighter text, or only faded (a filled button). */
const lift = (t) => (s) => s.bg(t.hover).text_color(t.foreground);
const fade = (s) => s.opacity(0.85);

/** For `.when(live, press(onClick, hover))`: a press that acts here and never reaches the band or row underneath. */
const press = (onClick, hover) => (el) =>
    el
        .cursor_pointer()
        .hover(hover)
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
            cx.stop_propagation();
            onClick(cx);
        });

/** A changed file's letter as VS Code shows it (untracked is U, a conflict !), its theme colour and what it means. */
export function statusMark(t, status) {
    if (status === "??") return { letter: "U", color: t.ansi2, tip: "Untracked" };
    if (status === "A") return { letter: "A", color: t.ansi2, tip: "Added" };
    if (status === "D") return { letter: "D", color: t.ansi1, tip: "Deleted" };
    if (status === "R") return { letter: "R", color: t.ansi4, tip: "Renamed" };
    if (status === "U") return { letter: "!", color: t.ansi1, tip: "Conflict" };
    return { letter: "M", color: t.ansi3, tip: "Modified" };
}

/** A changed path as the list shows it: the name, then the folder it is in ("test/"). A rename shows where it went; an
 * untracked folder keeps its slash. */
export function fileLabel(path) {
    const said = String(path ?? ""),
        target = said.includes(" -> ") ? said.split(" -> ").pop() : said,
        folder = target.endsWith("/");
    const parts = target.replace(/\/+$/, "").split("/"),
        name = `${parts.pop()}${folder ? "/" : ""}`;
    return { name, dir: parts.length ? `${parts.join("/")}/` : "" };
}

/** The dim words after a checkout's name: the folders between the panel's folder and it ("worktrees"). */
export const folderHint = (repo) =>
    String(repo?.name ?? "")
        .split("/")
        .slice(0, -1)
        .join("/");

/** The sum of one count over checkouts or files, or null while none of them has a number for it yet. */
export function sumOf(items, key) {
    let total = null;
    for (const item of items ?? []) if (isCount(item?.[key])) total = (total ?? 0) + item[key];
    return total;
}

/** A count short enough for a band's line: 23059 reads 23k, so a generated or vendored folder can't push the buttons out. */
const shortCount = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : String(n));

/** "+12 −4" in the theme's green and red. A part that is not a number above zero is left out, and so is the whole when
 * neither is. */
export function lineCounts(t, added, removed, size = TEXT.small) {
    const plus = isCount(added) && added > 0 ? added : 0,
        minus = isCount(removed) && removed > 0 ? removed : 0;
    if (!plus && !minus) return null;
    return h_flex()
        .flex_none()
        .gap(4)
        .items_center()
        .text_size(size)
        .when(plus > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${shortCount(plus)}`)))
        .when(minus > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${shortCount(minus)}`)));
}

/** A small round count, as VS Code badges a repo's or a section's changes. */
export const countBadge = (t, count) =>
    h_flex()
        .flex_none()
        .h(16)
        .min_w(16)
        .px(5)
        .justify_center()
        .items_center()
        .rounded(8)
        .bg(t.hover)
        .text_size(TEXT.label)
        .font_semibold()
        .text_color(t.muted)
        .child(String(count));

/** The header's outlined summary, "25 repos · 7 files". */
export const countChip = (t, text) =>
    h_flex()
        .flex_none()
        .h(20)
        .px(7)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(t.border)
        .text_size(TEXT.small)
        .text_color(t.muted)
        .child(text);

/** A raised, rounded band: one checkout in Changes, one repository in PR & CI. `active` outlines it in the accent (the
 * keyboard's band); `nested` indents it under the band above. */
export const band = (t, id, { active = false, nested = false } = {}) =>
    v_flex()
        .id(id)
        .flex_none()
        .when(nested, (el) => el.ml(14))
        .rounded(8)
        .overflow_hidden()
        .bg(t.surface)
        .border_1()
        .border_color(active ? t.accent : t.border);

/** The switch under the filter, Repos | Worktrees or Workspace | Mine: `options` are `{ key, label, count }`, the count
 * dim after the label. A press on another option picks it. */
export function segmented(t, id, options, value, onPick) {
    return h_flex()
        .id(id)
        .flex_none()
        .w_full()
        .h(30)
        .p(2)
        .gap(2)
        .rounded(8)
        .bg(t.surface)
        .border_1()
        .border_color(t.border)
        .children(
            options.map(({ key, label, count }) => {
                const on = key === value;
                return h_flex()
                    .id(`${id}-${key}`)
                    .flex_1()
                    .min_w(0)
                    .h_full()
                    .gap(6)
                    .justify_center()
                    .items_center()
                    .rounded(6)
                    .text_size(TEXT.detail)
                    .text_color(on ? t.foreground : t.muted)
                    .when(on, (el) => el.bg(t.hover).font_semibold())
                    .when(!on, press((cx) => onPick(key, cx), (s) => s.text_color(t.foreground)))
                    .child(div().min_w(0).truncate().child(label))
                    .when(isCount(count), (el) => el.child(div().flex_none().text_color(t.dim).child(String(count))));
            }),
        );
}

/** The agents in a checkout, as their program icons (two at most, then "+n"), and a dot when one is working (the theme's
 * working colour) or waiting on the person (blocked). The tooltip names each and what it is doing. `agents` are
 * `{ name, icon, tint, status }`; none draws nothing. */
export function agentMarks(t, id, agents) {
    if (!agents?.length) return null;
    const mark = (agent) =>
        agent.icon
            ? agent.tint
                ? svg(agent.icon).size(13).flex_none().text_color(t.muted)
                : image(agent.icon).size(13).flex_none()
            : div().w(13).h(13).flex_none().rounded(3).bg(t.hover);
    const state = agents.some((a) => a.status === "blocked")
        ? t.blocked
        : agents.some((a) => a.status === "working")
          ? t.working
          : null;
    return h_flex()
        .id(id)
        .flex_none()
        .gap(3)
        .items_center()
        .tooltip(agents.map((a) => (a.status ? `${a.name} · ${a.status}` : a.name)).join("\n"))
        .children(agents.slice(0, 2).map(mark))
        .when(agents.length > 2, (el) =>
            el.child(div().text_size(TEXT.label).text_color(t.dim).child(`+${agents.length - 2}`)),
        )
        .when(Boolean(state), (el) => el.child(div().w(5).h(5).flex_none().rounded_full().bg(state)));
}

/** A small square icon or glyph button that stops the click from reaching the row under it. */
export function iconButton(t, id, content, tip, onClick, disabled = false, busy = false) {
    return div()
        .id(id)
        .flex_none()
        .w(22)
        .h(20)
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .text_color(disabled || busy ? t.dim : t.muted)
        .when(disabled || busy, (el) => el.opacity(0.45))
        .when(!disabled, press(onClick, lift(t)))
        .tooltip(tip)
        .child(typeof content === "string" ? svg(content).size(13) : content);
}

/** A labelled button: plain, primary (the theme's solid) or danger (red, for what cannot be undone). */
export function textButton(t, id, label, onClick, danger = false, disabled = false, tip = null, primary = false) {
    return div()
        .id(id)
        .flex_none()
        .h(24)
        .px(10)
        .flex()
        .items_center()
        .rounded(6)
        .text_size(TEXT.detail)
        .when(primary || danger, (el) => el.font_semibold())
        .bg(danger ? t.ansi1 : primary ? t.solid : t.hover)
        .text_color(danger ? t.background : primary ? t.solid_foreground : t.foreground)
        .when(disabled, (el) => el.opacity(0.45))
        .when(!disabled, press(onClick, fade))
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .child(label);
}

/** A quiet icon-and-word action, as a section header's "Stage all". */
export function linkButton(t, id, icon, label, tip, onClick, disabled = false) {
    return h_flex()
        .id(id)
        .flex_none()
        .h(20)
        .px(6)
        .gap(4)
        .items_center()
        .rounded(5)
        .text_size(TEXT.small)
        .text_color(t.muted)
        .when(disabled, (el) => el.opacity(0.45))
        .when(!disabled, press(onClick, lift(t)))
        .tooltip(tip)
        .child(svg(icon).size(11).flex_none())
        .child(label);
}

/** The branch a band shows, with the branch icon; a click opens the branch picker. It shrinks with an ellipsis first. */
export function branchChip(t, id, branch, tip, onClick, disabled = false) {
    return h_flex()
        .id(id)
        .min_w(0)
        .h(20)
        .px(4)
        .gap(4)
        .items_center()
        .rounded(5)
        .text_size(TEXT.detail)
        .text_color(t.muted)
        .when(!disabled, press(onClick, lift(t)))
        .tooltip(tip)
        .child(svg(ICON("git-branch")).size(11).flex_none())
        .child(div().min_w(0).truncate().child(branch));
}

/** "↑1" or "↓2" beside a branch: an arrow and a count, or a word ("Publish"), that pushes or pulls when pressed. */
export function syncChip(t, id, icon, text, tip, onClick, disabled = false) {
    const live = Boolean(onClick) && !disabled;
    return h_flex()
        .id(id)
        .flex_none()
        .h(20)
        .px(4)
        .gap(2)
        .items_center()
        .rounded(5)
        .text_size(TEXT.detail)
        .text_color(t.foreground)
        .when(disabled, (el) => el.opacity(0.45))
        .when(live, press(onClick, lift(t)))
        .tooltip(tip)
        .child(svg(icon).size(11).flex_none().text_color(t.muted))
        .child(String(text));
}

/** What the list shows and where it comes from: the focused terminal's folder or the space's; a press swaps them. */
export function followToggle(t, { follow, folder, path, machine, onToggle }) {
    const chip = h_flex()
        .id("panel-follow")
        .flex_none()
        .max_w(150)
        .h(30)
        .px(8)
        .gap(5)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .text_size(TEXT.detail)
        .text_color(t.muted)
        .tooltip(
            `${path || "No folder"} · ${
                follow
                    ? "follows the focused terminal; click to use the space's folder"
                    : "the space's folder; click to follow the focused terminal"
            }`,
        )
        .child(
            svg(ICON(follow ? "terminal" : "folder"))
                .size(12)
                .flex_none()
                .text_color(follow ? t.accent : t.muted),
        )
        .child(
            h_flex()
                .min_w(0)
                .when(Boolean(machine), (el) => el.child(div().flex_none().text_color(t.dim).child(`${machine}:`)))
                .child(div().min_w(0).truncate().child(folder)),
        );
    return press(onToggle, lift(t))(chip);
}

/** STAGED 2 or CHANGES 3: a band's section title and count, and its actions while the pointer is on it. `actions` makes
 * them, called only then. */
export function sectionHeader(t, { id, label, count, hovered, onHover, actions = () => [] }) {
    return h_flex()
        .id(id)
        .h(26)
        .flex_none()
        .pl(28)
        .pr(8)
        .gap(6)
        .items_center()
        .on_hover((on, cx) => onHover(on, cx))
        .child(div().flex_none().text_size(TEXT.label).font_semibold().text_color(t.muted).child(label))
        .child(countBadge(t, count))
        .child(div().flex_1())
        .when(hovered, (el) => el.children(actions()));
}

/** A quiet line inside a band: a reason, a hint, the last commit. */
export const bandLine = (t, text, color) =>
    div()
        .flex_none()
        .pl(28)
        .pr(10)
        .py(3)
        .text_size(TEXT.small)
        .text_color(color ?? t.dim)
        .child(text);

/** An action's result at the foot of its checkout's band: green when it went through, red with a dismiss when not. */
export function noteLine(t, id, note, onDismiss) {
    const color = note.ok ? t.done : t.ansi1;
    return h_flex()
        .id(id)
        .flex_none()
        .min_h(24)
        .pl(28)
        .pr(8)
        .py(3)
        .gap(6)
        .items_center()
        .border_t(1)
        .border_color(t.border)
        .text_size(TEXT.small)
        .text_color(color)
        .child(div().w(6).h(6).flex_none().rounded_full().bg(color))
        .child(
            note.ok
                ? div().flex_1().min_w(0).truncate().child(note.message)
                : div().flex_1().min_w(0).child(note.message),
        )
        .when(!note.ok, (el) =>
            el.child(
                press(onDismiss, (s) => s.text_color(t.foreground))(div().id(`${id}-dismiss`))
                    .flex_none()
                    .px(4)
                    .text_color(t.muted)
                    .tooltip("Dismiss")
                    .child("×"),
            ),
        );
}

/** An inline "are you sure" for what cannot be undone: the warning, then Cancel and the red button. */
export function confirmBox(t, id, text, yes, onYes, onNo) {
    return v_flex()
        .flex_none()
        .mx(8)
        .my(4)
        .p(8)
        .gap(8)
        .rounded(6)
        .bg(t.background)
        .border_1()
        .border_color(t.border)
        .text_size(TEXT.small)
        .child(div().text_color(t.ansi1).child(text))
        .child(
            h_flex()
                .gap(6)
                .justify_end()
                .child(textButton(t, `${id}-no`, "Cancel", onNo))
                .child(textButton(t, `${id}-yes`, yes, onYes, true)),
        );
}

/** The folded line at the foot of the list ("18 clean repos"); a press shows or hides what it stands for. */
export function foldLine(t, id, label, open, onToggle) {
    return h_flex()
        .id(id)
        .h(30)
        .flex_none()
        .px(8)
        .gap(6)
        .items_center()
        .rounded(8)
        .text_size(TEXT.detail)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => onToggle(cx))
        .child(
            svg(ICON(open ? "chevron-down" : "chevron-right"))
                .size(12)
                .flex_none()
                .text_color(t.dim),
        )
        .child(label);
}

/** Placeholder bands with the shape of real ones while the first read runs; no text and no timers. */
export function skeleton(t, rows = 4) {
    return v_flex()
        .id("panel-skeleton")
        .flex_none()
        .gap(6)
        .children(
            Array.from({ length: rows }, () =>
                h_flex()
                    .h(34)
                    .px(10)
                    .gap(8)
                    .items_center()
                    .rounded(8)
                    .bg(t.surface)
                    .border_1()
                    .border_color(t.border)
                    .child(div().h(10).w(110).rounded(4).bg(t.hover))
                    .child(div().h(8).w(80).rounded(4).bg(t.hover)),
            ),
        );
}

export const emptyLine = (text, t) => div().px(8).py(8).text_size(TEXT.detail).text_color(t.muted).child(text);

/** The panel's one line above its foot: a fetch's result, or the spinner while one runs. */
export function statusLine(t, state) {
    if (!state) return null;
    return h_flex()
        .id("panel-status")
        .h(30)
        .flex_none()
        .px(12)
        .gap(8)
        .items_center()
        .border_t(1)
        .border_color(t.border)
        .text_size(TEXT.detail)
        .text_color(state.tone === "error" ? t.ansi1 : state.tone === "done" ? t.done : t.muted)
        .child(
            state.tone === "working"
                ? svg(ICON("spinner")).size(13).spin(900)
                : div()
                      .w(6)
                      .h(6)
                      .flex_none()
                      .rounded_full()
                      .bg(state.tone === "error" ? t.ansi1 : t.done),
        )
        .child(div().flex_1().min_w(0).truncate().child(state.text));
}

/** Pure active-row movement for the list keyboard handler. */
export function moveActive(ids, active, delta) {
    if (!ids.length) return null;
    const at = ids.indexOf(active);
    if (at < 0) return ids[delta < 0 ? ids.length - 1 : 0];
    return ids[(at + delta + ids.length) % ids.length];
}
