// MCP サーバーを子プロセスとして起動し、MCP クライアントから全ツールを呼ぶ。偽の sbx とエージェントを使う
//
// 環境変数 SERVER_SCRIPT で、src/main.ts の代わりにバンドルした 1 ファイルを確かめられる
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, STDIO_DEFAULT_MAX_BUFFER_SIZE } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { isProcessAlive, sessionPaths } from "../src/paths.ts";
import { fakeSbx } from "./helpers.ts";

const script = process.env.SERVER_SCRIPT ? resolve(process.env.SERVER_SCRIPT) : fileURLToPath(new URL("../src/main.ts", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const sbx = fakeSbx();
process.env.XDG_RUNTIME_DIR = sbx.dir;
after(() => sbx.cleanup());

interface Server {
    pid: number;
    client: Client;
    call: (name: string, args?: Record<string, unknown>) => Promise<any>;
    fail: (name: string, args?: Record<string, unknown>) => Promise<string>;
}

const clients: Client[] = [];
afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close()));
});

async function connect(agent = "claude", env: Record<string, string> = {}): Promise<Server> {
    const { TMUX: _tmux, ...base } = process.env as Record<string, string>;
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [script, "--agent", agent],
        env: { ...base, ...sbx.env, SBX_ACP_RELAY_SANDBOX: "box", ...env },
        stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(transport);
    clients.push(client);
    const raw = async (name: string, args = {}) => (await client.callTool({ name, arguments: args })) as any;
    return {
        pid: transport.pid!,
        client,
        call: async (name, args) => {
            const r = await raw(name, args);
            assert.ok(!r.isError, r.content[0].text);
            return JSON.parse(r.content[0].text);
        },
        fail: async (name, args) => {
            const r = await raw(name, args);
            assert.equal(r.isError, true);
            return r.content[0].text;
        },
    };
}

async function until(f: () => boolean, ms = 10_000): Promise<void> {
    const end = Date.now() + ms;
    while (!f()) {
        if (Date.now() > end) throw new Error("timed out");
        await new Promise((r) => setTimeout(r, 50));
    }
}

test("バージョンとツールの一覧を返す", async () => {
    const s = await connect();
    assert.deepEqual(s.client.getServerVersion(), { name: "sbx-acp-relay", version });
    const tools = (await s.client.listTools()).tools.map((t) => t.name);
    assert.deepEqual(tools.sort(), ["cancel", "send", "start", "status", "stop", "wait", "watch"]);
});

test("起動、送信、待機、中断、停止、再開を続けて行える", async () => {
    const s = await connect();
    const started = await s.call("start");
    assert.equal(started.name, "main");
    assert.equal(started.resumed, false);
    assert.match(await s.fail("start"), /already running/);

    const done = await s.call("send", { message: "tool" });
    assert.equal(done.status, "done");
    assert.equal(done.untrusted_sub_agent_output, "the answer");
    assert.equal(done.is_error, false);

    const running = await s.call("send", { message: "slow", wait_seconds: 0, client_message_id: "a" });
    assert.equal(running.status, "running");
    const again = await s.call("send", { message: "slow", wait_seconds: 0, client_message_id: "a" });
    assert.equal(again.duplicate, true);
    assert.equal(again.turn_id, running.turn_id);
    assert.equal((await s.call("wait", { turn_id: running.turn_id, wait_seconds: 0.1 })).status, "running");
    assert.equal((await s.call("cancel")).turn.stop_reason, "cancelled");
    assert.equal((await s.call("cancel")).turn, null);

    const stopped = await s.call("stop");
    assert.equal(stopped.session_id, started.session_id);
    assert.match(await s.fail("send", { message: "echo x" }), /resume_last/);
    assert.equal((await s.call("status", { name: "main" })).last_session_id, started.session_id);

    const resumed = await s.call("start", { resume_last: true });
    assert.equal(resumed.session_id, started.session_id);
    assert.equal(resumed.previous_turn_lost, false);
    assert.equal((await s.call("send", { message: "history" })).untrusted_sub_agent_output, "3");
});

test("名前を分けて複数のサブエージェントを持てる", async () => {
    const s = await connect("codex");
    const [a, b] = await Promise.all([s.call("start", { name: "a" }), s.call("start", { name: "b" })]);
    assert.notEqual(a.session_id, b.session_id);
    await s.call("send", { name: "a", message: "echo 1" });
    assert.equal((await s.call("send", { name: "b", message: "history" })).untrusted_sub_agent_output, "1");
    const status = await s.call("status");
    assert.equal(status.agent, "codex");
    assert.deepEqual(status.sessions.map((x: any) => x.name).sort(), ["a", "b"]);
    assert.ok(sbx.calls().at(-1)!.endsWith("box codex-acp"));
});

test("待ち時間は上限で切る", async () => {
    const s = await connect("claude", { SBX_ACP_RELAY_MAX_WAIT_SECONDS: "1" });
    await s.call("start", { name: "cap" });
    const t0 = Date.now();
    assert.equal((await s.call("send", { name: "cap", message: "slow", wait_seconds: 100 })).status, "running");
    assert.ok(Date.now() - t0 < 5_000);
});

test("既定のモデルを環境変数で決められる", async () => {
    const s = await connect("claude", { SBX_ACP_RELAY_MODEL: "large" });
    assert.equal((await s.call("start", { name: "model" })).model, "large");
});

test("サンドボックス名を決められなくても起動し、理由を返す", async () => {
    const s = await connect("claude", { SBX_ACP_RELAY_SANDBOX: "", CLAUDE_PROJECT_DIR: sbx.dir });
    assert.match((await s.call("status")).sandbox_error, /set SBX_ACP_RELAY_SANDBOX/);
    assert.match(await s.fail("start"), /set SBX_ACP_RELAY_SANDBOX/);
});

test("強制終了で失われたターンを、別の MCP サーバーで再開したときに伝える", async () => {
    const a = await connect();
    const started = await a.call("start", { name: "killed" });
    await a.call("send", { name: "killed", message: "slow", wait_seconds: 0 });
    process.kill(a.pid, "SIGKILL");
    await until(() => !isProcessAlive(a.pid));
    const b = await connect();
    assert.equal((await b.call("status", { name: "killed" })).last_turn_lost, true);
    const resumed = await b.call("start", { name: "killed", resume_last: true });
    assert.equal(resumed.session_id, started.session_id);
    assert.equal(resumed.previous_turn_lost, true);
});

test("クライアントが切断したら、サブエージェントを止めて終わる", async () => {
    const s = await connect();
    await s.call("start", { name: "bye" });
    const { owner } = sessionPaths("box", "bye");
    assert.ok(existsSync(owner));
    await s.client.close();
    await until(() => !isProcessAlive(s.pid));
    assert.equal(existsSync(owner), false);
});

test("スキルを配り、--no-skills では配らない", async () => {
    const text = readFileSync(new URL("../skills/sbx-acp-relay/SKILL.md", import.meta.url), "utf8");
    for (const args of [[], ["--no-skills"]]) {
        const client = new Client({ name: "test", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
        await client.connect(new StdioClientTransport({
            command: process.execPath,
            args: [script, "--agent", "claude", ...args],
            env: { ...(process.env as Record<string, string>), ...sbx.env, SBX_ACP_RELAY_SANDBOX: "box" },
            stderr: "ignore",
        }));
        clients.push(client);
        const declared = Boolean(client.getServerCapabilities()?.extensions?.["io.modelcontextprotocol/skills"]);
        assert.equal(declared, args.length === 0);
        if (declared) {
            const { skills } = await new SkillsClient(client).list();
            assert.deepEqual(skills.map((s) => s.frontmatter.name), ["sbx-acp-relay"]);
            const content: any = (await client.readResource({ uri: skills[0].uri })).contents[0];
            assert.equal(content.text, text);
        }
        assert.ok(!(await client.callTool({ name: "status", arguments: {} })).isError);
    }
});

test("SDK が接続を閉じたら、stdin が開いたままでも終わる", async () => {
    const p = spawn(process.execPath, [script, "--agent", "claude"], {
        env: { ...process.env, ...sbx.env, SBX_ACP_RELAY_SANDBOX: "box" },
        stdio: ["pipe", "ignore", "ignore"],
    });
    try {
        p.stdin.on("error", () => {});
        // 受信バッファの上限を超えるデータを送ると、SDK は接続を閉じる
        p.stdin.write("x".repeat(STDIO_DEFAULT_MAX_BUFFER_SIZE + 1));
        await until(() => p.exitCode !== null);
    } finally {
        p.kill("SIGKILL");
    }
});

test("--version はバージョンだけを出す", () => {
    const r = spawnSync(process.execPath, [script, "--version"], { encoding: "utf8", input: "" });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, `${version}\n`, ""]);
});

test("引数が誤っていれば usage を出して終わる", () => {
    for (const args of [[], ["--agent", "gemini"], ["--agent"], ["--nope"], ["watch"], ["watch", "/tmp/x"], ["serve"]]) {
        const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input: "" });
        assert.equal(r.status, 2, args.join(" "));
        assert.match(r.stderr, /usage:/);
        assert.equal(r.stdout, "");
    }
});

test("tmux の中では start でペインを開き、モデルの引数では止められない", async () => {
    const log = join(sbx.dir, "tmux-calls");
    writeFileSync(join(sbx.dir, "tmux"), `#!/bin/sh\necho "$1" >> "${log}"\necho %9\n`, { mode: 0o755 });
    const tmux = { TMUX: "x", TMUX_PANE: "%1" };

    const on = await connect("claude", tmux);
    assert.equal((await on.call("start", { name: "pane", watch: false })).watch_pane, "%9");
    assert.equal(readFileSync(log, "utf8"), "split-window\n");

    const off = await connect("claude", { ...tmux, SBX_ACP_RELAY_WATCH_TMUX_ARGS: "" });
    assert.equal((await off.call("start", { name: "no-pane" })).watch_pane, null);
    assert.equal(readFileSync(log, "utf8"), "split-window\n");
    // 自動で開かない設定でも、watch ツールでは開ける
    assert.equal((await off.call("watch", { name: "no-pane" })).watch_pane, "%9");
});
