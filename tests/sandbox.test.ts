import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { agentProfile } from "../src/agents.ts";
import { sanitize, sessionPaths } from "../src/paths.ts";
import { deriveSandboxName, resolveSandbox } from "../src/sandbox.ts";

const root = mkdtempSync(join(tmpdir(), "sbx-acp-relay-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

function project(name: string, yaml?: string): string {
    const dir = join(root, name);
    mkdirSync(join(dir, "sub/deep"), { recursive: true });
    if (yaml !== undefined) writeFileSync(join(dir, "sbxenv.yaml"), yaml);
    return dir;
}

test("環境変数が sbxenv.yaml より優先される", () => {
    const dir = project("env", "name: from-file\n");
    assert.equal(resolveSandbox("configured-box", {}, dir).name, "configured-box");
});

test("sbxenv.yaml の name を使い、親ディレクトリにもさかのぼる", () => {
    const dir = project("named", 'schemaVersion: "1"\nname: "my-box" # comment\nagent: codex\n');
    assert.equal(resolveSandbox(undefined, {}, dir).name, "my-box");
    assert.equal(resolveSandbox(undefined, {}, join(dir, "sub/deep")).name, "my-box");
    assert.equal(resolveSandbox(undefined, { CLAUDE_PROJECT_DIR: dir }, root).name, "my-box");
});

test("name が無ければ sbx と同じ規則で導出する", () => {
    const dir = project("My_Repo.v2", "agent: codex\n");
    assert.equal(resolveSandbox(undefined, {}, join(dir, "sub")).name, "codex-my-repo.v2");
    assert.equal(deriveSandboxName("claude", "/x/A B@c+d"), "claude-a-b-c-d");
    assert.equal(deriveSandboxName("claude", "/x/..x--y__"), "claude-x--y");
    assert.equal(deriveSandboxName("claude", "/x/ほげ"), undefined);
});

test("決められないときは環境変数での指定を求める", () => {
    assert.throws(() => resolveSandbox(undefined, {}, project("none")), /set SBX_ACP_RELAY_SANDBOX/);
    assert.throws(() => resolveSandbox(undefined, {}, project("expr", "name: ${{ env.args.NAME }}\n")), /set SBX_ACP_RELAY_SANDBOX/);
    assert.throws(() => resolveSandbox(undefined, {}, project("ほげ", "agent: claude\n")), /set SBX_ACP_RELAY_SANDBOX/);
});

test("パスや引数として危険な名前を受け付けない", () => {
    for (const name of ["../x", "a/b", "-e", "..", ""]) assert.throws(() => sessionPaths(name, "main"), /invalid sandbox name/);
    assert.throws(() => sessionPaths("box", "../x"), /invalid session name/);
    assert.throws(() => resolveSandbox("--help", {}, root), /invalid sandbox name/);
});

test("知らないエージェントを受け付けない", () => {
    assert.equal(agentProfile("codex").command, "codex-acp");
    assert.throws(() => agentProfile("toString"), /unknown agent/);
});

test("制御文字を取り除き、改行とタブは残す", () => {
    assert.equal(sanitize("a\u001b[31mb\r\n\tc\u009b"), "a[31mb\n\tc");
});
