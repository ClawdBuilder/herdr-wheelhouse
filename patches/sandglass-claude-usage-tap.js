// Local patch: Claude Code's status line runs this with what it knows about the session, including the plan
// usage it read from its last API reply (`rate_limits`: 5-hour and 7-day, percent used and reset time). This
// keeps the newest reading per account in Herdr's app folder, where Sandglass reads it before asking Anthropic's
// usage endpoint, which rate-limits. It prints nothing, so the status line stays empty. Claude Code settings:
//   "statusLine": { "type": "command", "command": "node <this file>" }
// In WSL, run the Windows copy (/mnt/c/...): the reading then lands where Sandglass on Windows looks.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'sandglass-claude-usage.json');
const WINDOWS = ['five_hour', 'seven_day'];
// Two readings whose resets are this close are of one window.
const SAME_WINDOW_SEC = 600;

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

// The account the session is signed in to, from the profile's .claude.json (beside ~/.claude for the default).
const account = () => {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  const doc = readJson(dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json'));
  return doc?.oauthAccount?.accountUuid ?? null;
};

// Usage only grows inside a window, so of two readings of one window the higher is the later; a later reset
// is a later window. A session that last heard from the API long ago cannot overwrite a newer reading.
const keeps = (old, fresh) => {
  if (!old) return true;
  if (Math.abs(fresh.resets_at - old.resets_at) < SAME_WINDOW_SEC) {
    return fresh.used_percentage >= old.used_percentage;
  }
  return fresh.resets_at > old.resets_at;
};

const save = (input) => {
  const limits = JSON.parse(input)?.rate_limits;
  const id = account();
  if (!limits || !id) return;
  const all = readJson(FILE) ?? {};
  const kept = all[id] ?? {};
  let changed = false;
  for (const key of WINDOWS) {
    const { used_percentage: used, resets_at: resets } = limits[key] ?? {};
    if (typeof used !== 'number' || typeof resets !== 'number') continue;
    const fresh = { used_percentage: used, resets_at: resets, at: Date.now() };
    if (!keeps(kept[key], fresh)) continue;
    kept[key] = fresh;
    changed = true;
  }
  if (!changed) return;
  all[id] = kept;
  const temp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(all));
  renameSync(temp, FILE);
};

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  try {
    save(input);
  } catch {
    // A status line must never fail: Claude Code shows its errors.
  }
});
