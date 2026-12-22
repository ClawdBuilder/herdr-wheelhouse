// Small blocks for layouts whose tab bar isn't jig-tabs (estro, 2code), chosen by props.view:
//  - (default) the keep-awake sun, a copy of the one in the jig tab bar. It only says what the person wants
//    (shared "jig-keep-awake.mode"); the jig-keep-awake worker, given a 0px block in the same layout, holds the
//    request and publishes "jig-keep-awake.active". Click: on/off. Right-click: the three modes.
//  - "window-buttons": minimize, maximize/restore, close, for Windows and Linux (macOS draws its own), so they can
//    sit at the far right after other blocks. Better Tabs is told not to draw its own with props.windowButtons false.
// props: { view?, bg?: theme color behind the block, borderBottom?: true for a 1px border line at the bottom,
//          top?: px from the top to pin the buttons at, so they stay on a wrapping tab bar's first line
//          (else centred) }

import { h_flex } from "gpui-base";
import { div, svg, View } from "gpui-kit";
import { openOverlay, props, run, setShared, shared, theme, window } from "herdr";

const stop = (_e, cx) => cx.stop_propagation();
const icon = (name, size) => svg(`mods/keep-awake-button/icons/${name}.svg`).size(size).flex_none();

function iconButton(t, id, label, content, onClick) {
    return div()
        .id(id)
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .tooltip(label)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((e, cx) => {
            cx.stop_propagation();
            onClick(e, cx);
        })
        .child(content);
}

export default class KeepAwakeButton extends View {
    sun(t) {
        const mode = ["off", "on", "agents"].includes(shared("jig-keep-awake.mode")) ? shared("jig-keep-awake.mode") : "off";
        const awake = shared("jig-keep-awake.active") === true;
        const screenOn = shared("jig-keep-awake.display") !== false;
        const label = mode === "on" ? "On until switched off or Herdr closes" : mode === "agents" ? "While agents work" : "Off";
        return div()
            .id("keep-awake-button")
            .size(26)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(6)
            .when(awake, (el) => el.bg(t.selected).text_color(t.accent))
            .when(!awake, (el) => el.text_color(t.dim))
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(
                `Keep awake: ${label}` +
                    (awake ? ` — the computer will not sleep${screenOn ? ", and the screen stays on" : "; the screen may still turn off"}` : "") +
                    `\nClick to turn it ${mode === "off" ? "on" : "off"}; right-click for the modes`,
            )
            .on_mouse_down("left", stop)
            .on_mouse_down("right", (_e, cx) => {
                cx.stop_propagation();
                openOverlay({ mod: "jig-keep-awake", kind: "popup", width: 330, height: 252, props: { menu: true } });
            })
            .on_click((_e, cx) => {
                cx.stop_propagation();
                setShared("jig-keep-awake.mode", mode === "off" ? "on" : "off");
            })
            .child(svg("mods/jig-keep-awake/jig-keep-awake.svg").size(15));
    }

    windowButtons(t) {
        const w = window();
        if (!w?.buttons) return [];
        const windows = w.platform === "windows";
        return [
            iconButton(t, "kab-minimize", "Minimize", windows ? icon("win-min", 16) : "−", () => run("window.minimize")),
            iconButton(t, "kab-maximize", w.maximized ? "Restore" : "Maximize",
                windows ? icon(w.maximized ? "win-restore" : "win-max", 16) : "□", () => run("window.maximize")),
            iconButton(t, "kab-close", "Close window", icon("close", 13), () => run("window.close")),
        ];
    }

    render() {
        const t = theme();
        const p = props() ?? {};
        const bar = h_flex()
            .size_full()
            .when(typeof p.top === "number", (el) => el.items_start().pt(p.top))
            .when(typeof p.top !== "number", (el) => el.items_center())
            .when(Boolean(p.bg), (el) => el.bg(t[p.bg] ?? p.bg))
            .when(p.borderBottom === true, (el) => el.border_b(1).border_color(t.border));
        if (p.view === "window-buttons") return bar.justify_end().gap(6).pr(10).children(this.windowButtons(t));
        return bar.justify_center().child(this.sun(t));
    }
}
