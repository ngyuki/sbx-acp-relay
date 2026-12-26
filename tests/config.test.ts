import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../src/config.ts";

const DEFAULT_TMUX_ARGS = ["-d", "-v", "-l", "30%", "-b"];

const env = {
    SBX_ACP_RELAY_AGENT: "codex",
    SBX_ACP_RELAY_SANDBOX: "env-box",
    SBX_ACP_RELAY_MODEL: "env-model",
    SBX_ACP_RELAY_MAX_WAIT_SECONDS: "10",
    SBX_ACP_RELAY_WATCH_TMUX_ARGS: "-h",
};

test("エージェントだけを指定すると、ほかは既定値になる", () => {
    const { agent, ...rest } = readConfig({ agent: "claude" }, {});
    assert.equal(agent.id, "claude");
    assert.deepEqual(rest, { sandbox: undefined, model: undefined, maxWaitSeconds: 240, watchTmuxArgs: DEFAULT_TMUX_ARGS, watchOnStart: true });
});

test("すべての設定を環境変数で指定できる", () => {
    const { agent, ...rest } = readConfig({}, env);
    assert.equal(agent.id, "codex");
    assert.deepEqual(rest, { sandbox: "env-box", model: "env-model", maxWaitSeconds: 10, watchTmuxArgs: ["-h"], watchOnStart: true });
});

test("コマンドライン引数が環境変数より優先される", () => {
    const args = { agent: "claude", sandbox: "arg-box", model: "arg-model", "max-wait-seconds": "20", "watch-tmux-args": "-v  -l 5" };
    const { agent, ...rest } = readConfig(args, env);
    assert.equal(agent.id, "claude");
    assert.deepEqual(rest, { sandbox: "arg-box", model: "arg-model", maxWaitSeconds: 20, watchTmuxArgs: ["-v", "-l", "5"], watchOnStart: true });
    assert.equal(readConfig({ model: "" }, env).model, undefined);
});

test("tmux のオプションが空なら、自動では開かない", () => {
    for (const c of [readConfig({ "watch-tmux-args": "" }, env), readConfig({}, { ...env, SBX_ACP_RELAY_WATCH_TMUX_ARGS: "" })]) {
        assert.equal(c.watchOnStart, false);
        assert.deepEqual(c.watchTmuxArgs, DEFAULT_TMUX_ARGS);
    }
});

test("誤った値はエラーにする", () => {
    assert.throws(() => readConfig({}, {}), /--agent or SBX_ACP_RELAY_AGENT is required/);
    assert.throws(() => readConfig({ agent: "gemini" }, env), /unknown agent/);
    for (const v of ["x", "0", "-1"]) assert.throws(() => readConfig({ "max-wait-seconds": v }, env), /invalid max wait seconds/);
});
