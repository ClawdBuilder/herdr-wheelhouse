// The toolbar owns a short-lived request. File writes are conditional so a closing
// view cannot revoke the lease of a newer view after a reload.
export const GRACE_MS = 5 * 60_000;
const RENEW_MS = 30_000;
const EXPIRY_MS = 75_000;

export function activity(previous, statuses, now) {
    const busy = statuses.some(s => s === "working" || s === "blocked");
    const until = !busy && previous?.busy ? now + GRACE_MS : previous?.until ?? 0;
    return { busy, until };
}

export function requested(mode, busy, until, now) {
    return mode === "on" || (mode === "agents" && (busy || until > now));
}

export const leaseText = (session, screen, now) =>
    JSON.stringify({ session, screen, until: now + EXPIRY_MS });

export class PowerRequest {
    constructor({ home, exec, read, write, warn }) {
        this.path = home + "/wheelhouse-power.json";
        this.command = home + "/mods/wheelhouse-controls/hold.ps1";
        this.exec = exec;
        this.read = read;
        this.write = write;
        this.warn = warn;
        this.active = false;
        this.retryAt = 0;
    }

    async release() {
        const previous = this.text;
        this.session = this.text = null;
        this.active = false;
        if (previous) await this.write(this.path, "{}", previous).catch(() => {});
    }

    fail(cx) {
        if (!this.retryAt) this.warn("Could not keep this PC awake. Check the Windows helper and PowerShell permissions.");
        this.retryAt = Date.now() + RENEW_MS;
        this.active = false;
        cx.notify();
    }

    launch(cx, session) {
        cx.spawn(async (task) => {
            const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                "-File", this.command, "-Lease", this.path, "-Session", session];
            const result = await this.exec("powershell.exe", args, { timeout: 600_000 }).catch(() => null);
            if (this.session !== session) return;
            const early = Date.now() - this.started < 500_000;
            await this.release();
            if (this.closed) return;
            if (result?.code !== 0 || early) this.fail(task);
            else this.update(task, this.wanted, this.screen);
        });
    }

    update(cx, wanted, screen) {
        this.wanted = wanted;
        this.screen = screen;
        const now = Date.now();
        if (this.closed || this.pending) return;
        if (!wanted && !this.session) {
            this.retryAt = 0;
            return;
        }
        if (wanted && (now < this.retryAt || (this.active && this.sent === screen && now < this.renewAt))) return;
        this.pending = true;
        cx.spawn(async (task) => {
            try {
                if (!wanted) {
                    await this.release();
                    this.retryAt = 0;
                    task.notify();
                    return;
                }
                const start = !this.session;
                const id = this.session ?? now.toString(36) + "-" + Math.random().toString(36).slice(2);
                if (start || this.sent !== screen || now >= this.renewAt) {
                    const old = start ? await this.read(this.path) : this.text;
                    if (this.closed || !this.wanted) return;
                    const next = leaseText(id, screen, now);
                    await this.write(this.path, next, old);
                    if (this.closed || !this.wanted || (!start && id !== this.session)) {
                        await this.write(this.path, "{}", next).catch(() => {});
                        return;
                    }
                    this.text = next;
                    this.sent = screen;
                    this.renewAt = now + RENEW_MS;
                }
                if (start) {
                    this.started = now;
                    this.session = id;
                    this.launch(task, id);
                } else if (!this.active) {
                    const ready = await this.read(this.path + ".ready");
                    if (this.session !== id || this.closed) return;
                    if (ready === id) {
                        this.active = true;
                        this.retryAt = 0;
                        task.notify();
                    } else if (now - this.started > 15_000) {
                        throw new Error("No startup acknowledgement");
                    }
                }
            } catch {
                await this.release();
                if (!this.closed) this.fail(task);
            } finally {
                this.pending = false;
            }
        });
    }

    close() {
        this.closed = true;
        return this.release();
    }
}
