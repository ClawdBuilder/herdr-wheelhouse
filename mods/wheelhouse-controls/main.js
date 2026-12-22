// The sun owns the Windows power request. Menu and window button instances only draw controls.
import { h_flex, v_flex } from "gpui-base";
import { div, svg, View } from "gpui-kit";
import {
    agents, appHome, checking, closeOverlay, exec, nextCommand, notify, openOverlay, props,
    readTextFile, run, setShared, shared, theme, window, writeTextFile,
} from "herdr";
import { activity, PowerRequest, requested } from "./power.js";

const MODE = "wheelhouse.awake.mode";
const SCREEN = "wheelhouse.awake.screen";
const modes = new Map([["off", "Off"], ["on", "On"], ["agents", "While agents work"]]);
const modeNow = () => modes.has(shared(MODE)) ? shared(MODE) : "off";
const screenOn = () => shared(SCREEN) !== false;

const stop = (_e, cx) => cx.stop_propagation();
const icon = (name, size) => svg(`mods/wheelhouse-controls/icons/${name}.svg`).size(size).flex_none();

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
        .cursor_pointer()
        .accessibility_label(label)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((e, cx) => {
            cx.stop_propagation();
            onClick(e, cx);
        })
        .child(content);
}

export default class WheelhouseControls extends View {
    init(given, cx) {
        const p = props() ?? given ?? {};
        if (p.view || checking()) return;
        this.power = new PowerRequest({
            home: appHome(), exec, read: readTextFile, write: writeTextFile,
            warn: body => notify({ title: "Wheelhouse", body, level: "warning" }),
        });
        // Reads no files and starts no commands when idle. No timer-driven redraws.
        cx.timer.every(2000, task => {
            if (modeNow() === "agents" && window()?.visible === false)
                this.activity = activity(this.activity, agents().map(a => a.status), Date.now());
            this.sync(task);
        });
        cx.spawn(async () => {
            for (;;) {
                const command = await nextCommand();
                if (modes.has(command)) setShared(MODE, command);
            }
        });
    }

    sync(cx) {
        if (window()?.platform !== "windows") return;
        const { busy, until } = this.activity ?? {};
        this.power.update(cx, requested(modeNow(), busy, until, Date.now()), screenOn());
    }

    async close() {
        await this.power?.close();
    }

    menu(t) {
        const item = (id, label, selected, action) => h_flex()
            .id(id).h(31).px(10).gap(8).items_center().rounded(6)
            .accessibility_label(label).cursor_pointer()
            .hover(el => el.bg(t.hover))
            .on_click((_event, cx) => {
                cx.stop_propagation();
                action();
            })
            .child(div().w(16).text_color(t.accent).child(selected ? "✓" : ""))
            .child(label);
        return v_flex()
            .size_full().p(9).gap(3).bg(t.popover).text_color(t.foreground).text_size(13)
            .child(div().px(10).py(6).font_semibold().child("Keep this PC awake"))
            .children([...modes].map(([key, label]) => item("mode-" + key, label, key === modeNow(), () => {
                setShared(MODE, key);
                closeOverlay(props().overlay);
            })))
            .child(div().px(10).text_size(11).text_color(t.dim).child("Agent mode waits 5 minutes after work stops."))
            .child(div().mx(8).my(4).h(1).bg(t.border))
            .child(item("screen", "Keep screen on", screenOn(), () => setShared(SCREEN, !screenOn())));
    }

    sun(t) {
        if (window()?.platform !== "windows") return div();
        const mode = modeNow();
        const status = this.power?.active ? (screenOn() ? "PC and screen awake" : "PC awake") :
            this.power?.retryAt ? "Retrying" : mode === "on" ? "Starting" : modes.get(mode);
        return iconButton(t, "wheelhouse-awake", "Keep awake · " + status +
            "\nClick to switch " + (mode === "off" ? "on" : "off") + ". Right-click for options.",
            icon("sun", 16), () => setShared(MODE, mode === "off" ? "on" : "off"))
            .when(Boolean(this.power?.active), el => el.bg(t.selected).text_color(t.accent))
            .on_mouse_down("right", (_event, cx) => {
                cx.stop_propagation();
                openOverlay({ mod: "wheelhouse-controls", kind: "popup", width: 304, height: 224,
                    props: { view: "awake-menu" } });
            });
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

    render(cx) {
        const t = theme();
        const p = props() ?? {};
        if (p.view === "awake-menu") return this.menu(t);
        if (this.power) {
            const mode = modeNow();
            if (mode === "agents") this.activity = activity(this.activity, agents().map(a => a.status), Date.now());
            else this.activity = null;
            this.sync(cx);
        }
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
