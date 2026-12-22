// Every test process gets its own git identity and global config, so a computer with no git settings of its own (or
// different ones) behaves the same. Spawned commands inherit these, including the mod's real git and sh calls.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "wheelhouse-git-env-"));
const config = join(dir, "gitconfig");
writeFileSync(
    config,
    [
        "[user]",
        "\tname = Wheelhouse Tests",
        "\temail = tests@example.invalid",
        "[init]",
        "\tdefaultBranch = main",
        "[commit]",
        "\tgpgsign = false",
        "[tag]",
        "\tgpgsign = false",
        "",
    ].join("\n"),
);
process.env.GIT_CONFIG_GLOBAL = config;
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = "Wheelhouse Tests";
process.env.GIT_AUTHOR_EMAIL = "tests@example.invalid";
process.env.GIT_COMMITTER_NAME = "Wheelhouse Tests";
process.env.GIT_COMMITTER_EMAIL = "tests@example.invalid";
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
