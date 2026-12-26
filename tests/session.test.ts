import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { redact } from "../src/acp-connection.ts";
import { agentProfile } from "../src/agents.ts";
import { sessionPaths } from "../src/paths.ts";
import { finalText, RelaySession, type SessionOptions, type Turn } from "../src/session.ts";
import { fakeSbx } from "./helpers.ts";

const sbx = fakeSbx();
process.env.HOST_SECRET = "host-secret-value";
Object.assign(process.env, sbx.env);
after(() => sbx.cleanup());

const sessions: RelaySession[] = [];
afterEach(async () => {
    await Promise.all(sessions.splice(0).map((s) => s.close()));
});

let seq = 0;
async function start(opts: Partial<SessionOptions> = {}): Promise<RelaySession> {
    const s = await RelaySession.start({ profile: agentProfile("claude"), name: `t${++seq}`, sandbox: "box", version: "0.0.0", ...opts });
    sessions.push(s);
    return s;
}

async function ask(s: RelaySession, message: string): Promise<Turn> {
    const { turn } = s.send(message);
    await s.waitTurn(turn, 10_000);
    assert.equal(turn.status, "done");
    return turn;
}

test("複数ターンを同じセッションで送り、cwd を省くとワークスペースになる", async () => {
    const s = await start();
    assert.equal(finalText(await ask(s, "echo hello")), "hello");
    const t = await ask(s, "history");
    assert.equal(finalText(t), "2");
    assert.equal(t.stopReason, "end_turn");
    assert.equal(s.cwd, sbx.dir);
});

test("実行中に送ったメッセージは、前のターンが終わってから送る", async () => {
    const s = await start();
    const slow = s.send("slow").turn;
    const next = s.send("history").turn;
    await s.waitTurn(slow, 200);
    assert.equal(slow.status, "running");
    assert.equal(next.status, "queued");
    const r = await s.cancel(false);
    assert.equal(r.turn?.id, slow.id);
    assert.equal(slow.stopReason, "cancelled");
    await s.waitTurn(next, 10_000);
    assert.equal(finalText(next), "2");
});

test("clearQueue で待ち行列も取り消し、そのあとも続けられる", async () => {
    const s = await start();
    s.send("slow");
    const queued = s.send("echo never").turn;
    const r = await s.cancel(true);
    assert.deepEqual(r.cancelledQueued, [queued.id]);
    assert.equal(queued.stopReason, "cancelled");
    assert.equal(finalText(await ask(s, "history")), "2");
});

test("同じ client_message_id は二重に送らない", async () => {
    const s = await start();
    const a = s.send("echo a", "id-1");
    const b = s.send("echo a", "id-1");
    assert.equal(b.duplicate, true);
    assert.equal(b.turn, a.turn);
    await s.waitTurn(a.turn, 10_000);
    assert.equal(finalText(await ask(s, "history")), "2");
});

test("待つのをやめてもターンは続く", async () => {
    const s = await start();
    const { turn } = s.send("slow");
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await s.waitTurn(turn, 10_000, abort.signal);
    assert.equal(turn.status, "running");
});

test("最終応答は最後の tool_call より後の文で、無ければ前の文を使う", async () => {
    const s = await start();
    const t = await ask(s, "tool");
    assert.equal(finalText(t), "the answer");
    assert.deepEqual(t.toolsUsed, { execute: 1 });
    assert.equal(finalText(await ask(s, "toolonly")), "before");
});

test("fs と terminal を提供せず、mcpServers を空にする", async () => {
    const s = await start();
    const r = JSON.parse(finalText(await ask(s, "host")));
    assert.deepEqual(r.codes, { "fs/read_text_file": -32601, "fs/write_text_file": -32601, "terminal/create": -32601 });
    assert.equal(r.capabilities.fs.readTextFile, false);
    assert.equal(r.capabilities.fs.writeTextFile, false);
    assert.equal(r.capabilities.terminal, false);
    assert.equal(r.mcpServers, 0);
});

test("許可の問い合わせを拒否し、制御文字を除いて記録する", async () => {
    const s = await start();
    const t = await ask(s, "permission");
    assert.deepEqual(JSON.parse(finalText(t)), { outcome: "selected", optionId: "no" });
    assert.deepEqual(t.deniedPermissions, [{ title: "Write [31ma.txt", kind: "edit" }]);
});

test("sbx にホストの環境変数を渡さず、作業ディレクトリを指定する", async () => {
    await start({ cwd: "/tmp" });
    const calls = sbx.calls().slice(-2);
    assert.deepEqual(calls, ["exec --no-progress -w /tmp box pwd", "exec -i --no-progress -w /tmp box claude-agent-acp"]);
    assert.ok(!sbx.calls().join("\n").includes("host-secret-value"));
});

test("アダプターが落ちたら、実行中と待ち行列のターンを終わらせる", async () => {
    const s = await start();
    const crash = s.send("crash").turn;
    const queued = s.send("echo x").turn;
    await s.waitTurn(queued, 10_000);
    assert.equal(crash.stopReason, "session_ended");
    assert.match(crash.error!, /exit code 3/);
    assert.equal(queued.stopReason, "session_ended");
    assert.equal(s.alive, false);
    assert.deepEqual(s.snapshot().stderr_tail, ["fake agent crashed"]);
    assert.throws(() => s.send("echo y"), /not running/);
    assert.equal(existsSync(s.paths.owner), false);
});

test("未ログインのエラーを分かる形で返し、セッションは続く", async () => {
    const s = await start();
    const t = await ask(s, "auth");
    assert.equal(t.stopReason, "error");
    assert.match(t.error!, /Claude Code is not logged in inside sandbox "box"/);
    assert.equal(finalText(await ask(s, "echo ok")), "ok");
});

test("止めたあとに再開でき、終わったターンは失われた扱いにしない", async () => {
    const a = await start({ name: "resume" });
    await ask(a, "echo x");
    const running = a.send("slow").turn;
    await a.close();
    assert.equal(running.stopReason, "cancelled");
    const last = RelaySession.lastState("box", "resume");
    assert.equal(last.sessionId, a.sessionId);
    const b = await start({ name: "resume", resume: last.sessionId });
    assert.equal(b.previousTurnLost, false);
    assert.equal(finalText(await ask(b, "history")), "3");
});

test("異常終了で失われたターンに、再開したときに気づける", async () => {
    const a = await start({ name: "lost" });
    await ask(a, "echo x");
    await a.close();
    const state = JSON.parse(readFileSync(a.paths.state, "utf8"));
    writeFileSync(a.paths.state, JSON.stringify({ ...state, turnRunning: true }));
    // 終了済みの PID が残っていても、所有者として扱わない
    writeFileSync(a.paths.owner, "999999999\n");
    const b = await start({ name: "lost", resume: a.sessionId });
    assert.equal(b.previousTurnLost, true);
});

test("同じ名前を同時に使わせない", async () => {
    const s = await start({ name: "owned" });
    await assert.rejects(start({ name: "owned" }), /in use by this relay server/);
    await s.close();
    writeFileSync(s.paths.owner, `${process.ppid}\n`);
    await assert.rejects(start({ name: "owned" }), /in use by another relay server/);
    writeFileSync(s.paths.owner, "");
});

test("起動の失敗を説明し、所有者ファイルを残さない", async () => {
    await assert.rejects(start({ name: "bad", sandbox: "no-such-sandbox" }), /cannot use sandbox "no-such-sandbox": sandbox not found/);
    await assert.rejects(start({ name: "bad", cwd: "/no/such/dir" }), /cannot use cwd "\/no\/such\/dir"/);
    await assert.rejects(start({ name: "bad", model: "huge" }), /unknown model: huge \(available: small, large\)/);
    await assert.rejects(start({ name: "bad", resume: "missing" }), /Resource not found/);
    assert.equal(existsSync(sessionPaths("box", "bad").owner), false);
});

test("モデルを変えられる", async () => {
    assert.equal((await start()).model, "small");
    assert.equal((await start({ model: "large" })).model, "large");
});

test("イベントログを本人だけが読める形で残し、認証の中身を伏せる", async () => {
    const s = await start();
    await ask(s, "echo logged");
    await s.close();
    assert.match(readFileSync(s.paths.events, "utf8"), /logged/);
    assert.equal(statSync(s.paths.events).mode & 0o777, 0o600);
    assert.deepEqual(redact({ method: "_auth/status_update", params: { token: "x" } }), { method: "_auth/status_update", params: "[redacted]" });
    assert.deepEqual(redact({ result: { authMethods: [{ id: "x" }] } }), { result: { authMethods: "[redacted]" } });
    assert.deepEqual(redact({ method: "session/update", params: { a: 1 } }), { method: "session/update", params: { a: 1 } });
});
