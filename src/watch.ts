// MCP サーバーが書き出すイベントログ（JSON Lines）を追跡し、サブエージェントの動きを表示する
// 表示専用で、サブエージェントのプロセスには一切触れない
//
// ペインの環境変数は MCP サーバーと違うことがあるので、イベントログのパスは引数で受け取る
import { execFile } from "node:child_process";
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { isProcessAlive, sanitize } from "./paths.ts";

const color = (code: number) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
const c = { bold: color(1), dim: color(2), red: color(31), green: color(32), yellow: color(33), cyan: color(36) };

const MAX_MESSAGE_LINES = 20;
const MAX_TITLE_LINES = 3;
const MAX_OUTPUT_LINES = 6;

function clip(s: string, maxLines: number, maxChars = 2000): string {
    const t = s.length > maxChars ? s.slice(0, maxChars) + "…" : s;
    const lines = t.split("\n");
    return lines.length > maxLines ? [...lines.slice(0, maxLines), `… (${lines.length - maxLines} more lines)`].join("\n") : t;
}

const indent = (s: string, prefix: string) => s.split("\n").map((l) => prefix + l).join("\n");

// サブエージェント由来の値を、制御文字を除いた文字列にする
const text = (v: unknown) => sanitize(typeof v === "string" ? v : "");

interface ToolCall {
    title: string;
    printed: boolean;
    output: string;
}

function contentText(content: unknown): string {
    if (!Array.isArray(content)) return "";
    return content.map((x) => {
        if (x?.type === "content" && x.content?.type === "text") return text(x.content.text);
        if (x?.type === "diff") return `(edited ${text(x.path)})`;
        return "";
    }).filter((s) => s !== "").join("\n");
}

// イベントを表示する行に変える。サブエージェント由来の文字列は sanitize し、こちらで付けた色だけを使う
export class EventFormatter {
    private pending = "";
    private tools = new Map<string, ToolCall>();

    format(ev: any): string[] {
        if (ev?.type === "relay") return this.relay(ev);
        if (ev?.type === "acp" && ev.dir === "recv" && ev.message?.method === "session/update") return this.update(ev.message.params?.update);
        return [];
    }

    // 改行を待っている、応答の途中の行を出す
    private flush(): string[] {
        const rest = this.pending;
        this.pending = "";
        return rest.trim() === "" ? [] : [rest];
    }

    private relay(ev: any): string[] {
        switch (ev.subtype) {
            case "started":
                return [c.dim(`── session started (${text(ev.agent)}, model ${text(ev.model) || "default"}${ev.resume ? ", resumed" : ""})`)];
            case "turn_started":
                this.tools.clear();
                return [c.bold(c.cyan("▶ main agent:")), indent(clip(text(ev.message), MAX_MESSAGE_LINES), "  ")];
            case "turn_finished": {
                const label = ev.stop_reason === "end_turn" ? c.green("✔ done") : c.red(`✖ ${text(ev.stop_reason)}`);
                return [...this.flush(), label + (ev.error ? c.red(` ${text(ev.error)}`) : ""), ""];
            }
            case "ended":
                return [...this.flush(), c.dim(`── session ended (${text(ev.reason)})`)];
        }
        return [];
    }

    private update(u: any): string[] {
        if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
            const lines = (this.pending + text(u.content.text)).split("\n");
            this.pending = lines.pop() ?? "";
            return lines;
        }
        if (u?.sessionUpdate !== "tool_call" && u?.sessionUpdate !== "tool_call_update") return [];

        const out = u.sessionUpdate === "tool_call" ? this.flush() : [];
        const id = String(u.toolCallId);
        const t = this.tools.get(id) ?? { title: "", printed: false, output: "" };
        this.tools.set(id, t);
        if (u.title) t.title = text(u.title);
        // Codex は、ツールの出力を標準の content ではなく _meta に入れてくる
        t.output += text(u._meta?.terminal_output_delta?.data);
        const finished = u.status === "completed" || u.status === "failed";
        // Claude は最初に仮の題名を送り、入力が決まってから本当の題名を送る。入力が届くまで表示を待つ
        const ready = finished || Object.keys(u.rawInput ?? {}).length > 0;
        if (!t.printed && ready) {
            t.printed = true;
            out.push(c.yellow(`  ⚙ ${clip(t.title || "tool", MAX_TITLE_LINES, 300)}`));
        }
        if (finished) {
            const output = clip((contentText(u.content) || t.output || text(u.rawOutput)).trimEnd(), MAX_OUTPUT_LINES);
            out.push(indent(output || "(no output)", u.status === "failed" ? c.red("  │ ") : c.dim("  │ ")));
            this.tools.delete(id);
        }
        return out;
    }
}

function ownerAlive(path: string): boolean {
    try {
        return isProcessAlive(Number(readFileSync(path, "utf8").trim()));
    } catch {
        return false;
    }
}

const EVENTS_SUFFIX = ".events.jsonl";

// ファイルの末尾を追跡する。作り直されたら（縮んだら）先頭から読み直す
export async function runWatch(eventsFile: string): Promise<void> {
    if (!eventsFile.endsWith(EVENTS_SUFFIX)) throw new Error(`not an events file: ${eventsFile}`);
    const ownerFile = eventsFile.slice(0, -EVENTS_SUFFIX.length) + ".owner";
    const print = (s: string) => process.stdout.write(s + "\n");
    print(c.dim(`watching ${eventsFile}`));

    const buf = Buffer.alloc(64 * 1024);
    let formatter = new EventFormatter();
    let decoder = new StringDecoder("utf8");
    let offset = 0;
    let rest = "";
    let stoppedAt = 0;
    for (;;) {
        let fd: number | undefined;
        try {
            fd = openSync(eventsFile, "r");
        } catch {
            // まだ作られていない
        }
        if (fd !== undefined) {
            try {
                if (fstatSync(fd).size < offset) {
                    [formatter, decoder, offset, rest] = [new EventFormatter(), new StringDecoder("utf8"), 0, ""];
                    print(c.dim("── log restarted ──"));
                }
                for (let n; (n = readSync(fd, buf, 0, buf.length, offset)) > 0; ) {
                    offset += n;
                    const lines = (rest + decoder.write(buf.subarray(0, n))).split("\n");
                    rest = lines.pop() ?? "";
                    for (const line of lines) {
                        try {
                            formatter.format(JSON.parse(line)).forEach(print);
                        } catch {
                            // 壊れた行は飛ばす
                        }
                    }
                }
            } finally {
                closeSync(fd);
            }
        }
        // セッションが止まったら少し待ってから終わる（ペインがたまらないように）
        if (ownerAlive(ownerFile)) stoppedAt = 0;
        else if (stoppedAt === 0) stoppedAt = Date.now();
        else if (Date.now() - stoppedAt > 3000) {
            print(c.dim("── sub agent stopped ──"));
            return;
        }
        await new Promise((r) => setTimeout(r, 300));
    }
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// tmux のペインを分割して watch を表示する。分割元は、MCP クライアントのペイン（TMUX_PANE）を既定にする
export function openWatchPane(eventsFile: string, splitArgs: string[], target: string | undefined): Promise<string> {
    const pane = target ?? process.env.TMUX_PANE;
    if (!process.env.TMUX && !target) return Promise.reject(new Error("not running inside tmux; pass tmux_target to choose a pane"));
    // 今動いている入口（src/main.ts か、バンドルした 1 ファイル）を watch のサブコマンドで起動する
    const command = [process.execPath, process.argv[1], "watch", eventsFile].map(shellQuote).join(" ");
    const args = ["split-window", ...splitArgs, "-P", "-F", "#{pane_id}", ...(pane ? ["-t", pane] : []), command];
    return new Promise((resolve, reject) => {
        execFile("tmux", args, { timeout: 10_000 }, (err, stdout, stderr) => {
            if (err) reject(new Error(`tmux split-window failed: ${String(stderr || err.message).trim()}`));
            else resolve(stdout.trim());
        });
    });
}
