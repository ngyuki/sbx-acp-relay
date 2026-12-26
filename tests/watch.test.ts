import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import { EventFormatter, openWatchPane } from "../src/watch.ts";

const dir = mkdtempSync(join(tmpdir(), "sbx-acp-relay-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const update = (u: object) => ({ type: "acp", dir: "recv", message: { method: "session/update", params: { sessionId: "s", update: u } } });
const say = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

function render(events: object[]): string[] {
    const f = new EventFormatter();
    return events.flatMap((e) => f.format(e)).map(stripVTControlCharacters);
}

test("指示、応答、ターンの終わりを表示する", () => {
    assert.deepEqual(render([
        { type: "relay", subtype: "started", agent: "codex", model: "m", resume: null },
        { type: "relay", subtype: "turn_started", message: "do it\nnow" },
        say("one\ntw"), say("o"),
        { type: "relay", subtype: "turn_finished", stop_reason: "end_turn", error: null },
        { type: "relay", subtype: "turn_finished", stop_reason: "error", error: "bad" },
    ]), ["── session started (codex, model m)", "▶ main agent:", "  do it\n  now", "one", "two", "✔ done", "", "✖ error bad", ""]);
});

// verification.md の 12 章までに記録した、実際の通知の形
test("Claude のツールは、入力が決まってから題名と結果を表示する", () => {
    assert.deepEqual(render([
        say("before"),
        update({ sessionUpdate: "tool_call", toolCallId: "a", rawInput: {}, status: "pending", title: "Terminal", kind: "execute", content: [] }),
        update({ sessionUpdate: "tool_call_update", toolCallId: "a", rawInput: { command: "echo ok" }, title: "echo ok" }),
        update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", rawOutput: "ok", content: [{ type: "content", content: { type: "text", text: "```console\nok\n```" } }] }),
    ]), ["before", "  ⚙ echo ok", "  │ ```console\n  │ ok\n  │ ```"]);
});

test("Codex のツールは、_meta にある出力を表示する", () => {
    assert.deepEqual(render([
        update({ sessionUpdate: "tool_call", toolCallId: "a", title: "ls", kind: "execute", status: "in_progress", rawInput: { command: "ls" }, content: [{ type: "terminal", terminalId: "a" }] }),
        update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", _meta: { terminal_output_delta: { data: "x\ny\n" } } }),
        update({ sessionUpdate: "tool_call", toolCallId: "b", title: "false", kind: "execute", status: "in_progress", rawInput: { command: "false" } }),
        update({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "failed" }),
    ]), ["  ⚙ ls", "  │ x\n  │ y", "  ⚙ false", "  │ (no output)"]);
});

test("サブエージェント由来の制御文字を端末に出さない", () => {
    const f = new EventFormatter();
    const out = [
        { type: "relay", subtype: "turn_started", message: "\u001b]0;x\u0007" },
        say("\u001b[2Jhi\n"),
        update({ sessionUpdate: "tool_call", toolCallId: "a", title: "\u001b[2J", rawInput: { a: 1 } }),
        update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", _meta: { terminal_output_delta: { data: "\u001b[2J" } } }),
        { type: "relay", subtype: "turn_finished", stop_reason: "error", error: "\u001b[2J" },
    ].flatMap((e) => f.format(e)).join("\n");
    assert.ok(!out.includes("\u001b[2J") && !out.includes("\u001b]") && !out.includes("\u0007"));
});

test("ログを追跡し、サブエージェントが止まったら終わる", async () => {
    const events = join(dir, "x.events.jsonl");
    const owner = join(dir, "x.owner");
    writeFileSync(owner, String(process.pid));
    const child = spawn(process.execPath, [fileURLToPath(new URL("../src/main.ts", import.meta.url)), "watch", events]);
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    const wait = async (s: string) => {
        for (let i = 0; !out.includes(s); i++) {
            assert.ok(i < 100, `not shown: ${s}\n${out}`);
            await new Promise((r) => setTimeout(r, 50));
        }
    };
    await wait("watching");
    // 日本語の文字の途中で書き込みが分かれても、文字化けしない
    const line = Buffer.from(JSON.stringify(say("こんにちは\n")) + "\n");
    const middle = line.indexOf(Buffer.from("ん")) + 1;
    writeFileSync(events, line.subarray(0, middle));
    await new Promise((r) => setTimeout(r, 500));
    writeFileSync(events, line.subarray(middle), { flag: "a" });
    await wait("こんにちは");
    writeFileSync(events, "");
    await wait("log restarted");
    unlinkSync(owner);
    const code = await new Promise((r) => child.once("exit", r));
    assert.equal(code, 0);
    assert.match(out, /sub agent stopped/);
});

test("tmux のペインで、ログのパスを渡して起動する", async () => {
    const tmux = join(dir, "tmux");
    writeFileSync(tmux, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${dir}/args"\necho %9\n`);
    chmodSync(tmux, 0o755);
    const saved = { ...process.env };
    try {
        process.env.PATH = `${dir}:${saved.PATH}`;
        process.env.TMUX = "x";
        process.env.TMUX_PANE = "%1";
        assert.equal(await openWatchPane("/a b/it's.events.jsonl", ["-h"], undefined), "%9");
        const args = readFileSync(join(dir, "args"), "utf8").trim().split("\n");
        assert.deepEqual(args.slice(0, 7), ["split-window", "-h", "-P", "-F", "#{pane_id}", "-t", "%1"]);
        assert.ok(args[7].endsWith(`'watch' '/a b/it'\\''s.events.jsonl'`));
        delete process.env.TMUX;
        await assert.rejects(openWatchPane("/x.events.jsonl", [], undefined), /not running inside tmux/);
    } finally {
        process.env = saved;
    }
});
