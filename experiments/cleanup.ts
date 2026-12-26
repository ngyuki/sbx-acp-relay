// ホスト側の止め方ごとに、サンドボックス内にプロセスが残るかを時系列で確かめる。
// API の利用料がかかる。
//
// usage: node experiments/cleanup.ts [idle|turn-eof|turn-kill|background]...   （省略時はすべて）

import { PROFILE, SbxAcp, hostSbxExecProcs, now, sandboxPs, sleep } from "./lib/acp.ts";

// 関係するプロセスだけを短い名前にして返す
function snapshot(): string[] {
    const out: string[] = [];
    for (const l of sandboxPs().split("\n")) {
        const f = l.trim().split(/\s+/);
        if (f.length < 4 || f[0] === "PID") continue;
        const [pid, ppid] = f;
        const args = f.slice(3).join(" ");
        let name: string | null = null;
        if (new RegExp(`/usr/local/bin/${PROFILE.command}`).test(args)) name = "wrapper";
        else if (new RegExp(`${PROFILE.command}/dist/index\\.js`).test(args)) name = "adapter";
        else if (PROFILE.process.test(args)) name = PROFILE.cli;
        else if (/^sleep \d+$/.test(args) && !/infinity/.test(args)) name = args;
        if (name) out.push(`${name}(${pid}<-${ppid})`);
    }
    return out;
}

async function watch(label: string, maxSec: number): Promise<void> {
    const t0 = now();
    let prev = "";
    let emptyCount = 0;
    while ((now() - t0) / 1000 < maxSec) {
        const snap = snapshot().join(" ");
        const host = hostSbxExecProcs().length;
        const line = `${snap || "(none)"} | host sbx exec: ${host}`;
        if (line !== prev) {
            console.log(`  [${label}] +${((now() - t0) / 1000).toFixed(1)}s ${line}`);
            prev = line;
        }
        if (!snap && host === 0) {
            if (++emptyCount >= 2) return;
        } else {
            emptyCount = 0;
        }
        await sleep(1000);
    }
    console.log(`  [${label}] still present after ${maxSec}s`);
}

async function startSession(label: string): Promise<{ c: SbxAcp; sessionId: string }> {
    const c = SbxAcp.start({ label: `cleanup-${label}`, quiet: true });
    await c.initialize();
    const s = await c.newSession();
    await c.setModel(s.sessionId);
    return { c, sessionId: s.sessionId };
}

// 長いコマンドを実行させ、tool_call が届いてから少し待つ
// async 関数から Promise をそのまま返すと await でターンの終わりまで待ってしまうので、オブジェクトに包んで返す
async function startLongTurn(c: SbxAcp, sessionId: string, cmd: string): Promise<{ done: Promise<unknown> }> {
    let saw = false;
    const p = c.prompt(sessionId, `Bash で \`${cmd}\` をフォアグラウンドで実行し、終わったら結果を報告してください。`, (u) => {
        if (u.sessionUpdate === "tool_call") saw = true;
    }).then((r) => {
        console.log(`  turn ended: ${r.response.stopReason}`);
    }, (e) => {
        console.log(`  turn rejected: ${e?.message ?? e}`);
    });
    const t0 = now();
    while (!saw && now() - t0 < 60000) await sleep(200);
    await sleep(2000);
    return { done: p };
}

const cases: Record<string, () => Promise<void>> = {
    // (a) アイドル中に stdin を閉じる
    async idle() {
        const { c, sessionId } = await startSession("idle");
        await c.prompt(sessionId, "「はい」とだけ答えてください。");
        c.closeInput();
        const ex = await c.waitExit(30000);
        console.log(`  host exit: ${JSON.stringify(ex)}`);
        await watch("idle", 60);
    },
    // (b) ターン中（sleep 30）に stdin を閉じる
    async "turn-eof"() {
        const { c, sessionId } = await startSession("turn-eof");
        await startLongTurn(c, sessionId, "sleep 30 && echo done");
        const t = now();
        c.closeInput();
        const ex = await c.waitExit(90000);
        console.log(`  host exit: ${JSON.stringify(ex)} after ${((now() - t) / 1000).toFixed(1)}s`);
        await watch("turn-eof", 90);
    },
    // (c) ターン中（sleep 30）にホストの sbx exec を SIGKILL
    async "turn-kill"() {
        const { c, sessionId } = await startSession("turn-kill");
        await startLongTurn(c, sessionId, "sleep 30 && echo done");
        c.child.kill("SIGKILL");
        console.log(`  host exit: ${JSON.stringify(await c.waitExit(10000))}`);
        await watch("turn-kill", 90);
    },
    // (d) run_in_background のタスク（sleep 90）がある状態で stdin を閉じる
    async background() {
        const { c, sessionId } = await startSession("background");
        const r = await c.prompt(sessionId, "Bash ツールの run_in_background を使って `sleep 90` をバックグラウンドで起動してください。起動したら完了を待たずに「起動しました」とだけ答えてください。");
        console.log(`  turn: ${r.response.stopReason}`);
        await sleep(2000);
        console.log(`  before close: ${snapshot().join(" ")}`);
        const t = now();
        c.closeInput();
        const ex = await c.waitExit(150000);
        console.log(`  host exit: ${JSON.stringify(ex)} after ${((now() - t) / 1000).toFixed(1)}s`);
        await watch("background", 150);
    },
};

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cases);
for (const name of names) {
    const f = cases[name];
    if (!f) {
        console.error(`unknown case: ${name}`);
        process.exit(2);
    }
    console.log(`== ${name}`);
    await f();
}
process.exit(0);
