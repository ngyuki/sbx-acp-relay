# sbx-acp-relay

[日本語](README_jp.md)

An MCP server that lets a coding agent on the host use Claude Code or Codex inside a [Docker Sandbox](https://docs.docker.com/ai/sandboxes/) (`sbx`) as a persistent sub agent that keeps its conversation context. It talks to the sub agent over [ACP (Agent Client Protocol)](https://agentclientprotocol.com/).

```text
Host
  Claude Code / Codex
      | MCP (stdio)
      v
  sbx-acp-relay
      | sbx exec -i (stdin / stdout)
      v
  Docker Sandbox
    ACP adapter -> Claude Code / Codex
```

- All communication goes through the stdin and stdout of `sbx exec`. No ports are published and no sockets are mounted

## Requirements

- `sbx`
- Node.js 22.18 or later
- A sandbox that has the ACP adapter kit and can log in to the agent

Create the sandbox with the kit listed in your project's `sbxenv.yaml`.

```yaml
schemaVersion: "1"
agent: claude                                # codex for Codex
kits:
  - docker.io/sbx/claude-acp:0.119.2         # docker.io/sbx/codex-acp:2.18.0 for Codex
```

```sh
sbx env create
```

## Installation

```sh
npm ci
npm run bundle
```

This creates `dist/sbx-acp-relay.js`, a single file that includes its dependencies. You can put it anywhere.

### Claude Code

Register it in your project's `.mcp.json`.

```json
{
  "mcpServers": {
    "sbx-acp-relay": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/sbx-acp-relay.js", "--agent=claude"]
    }
  }
}
```

### Codex

Register it in `~/.codex/config.toml` or in your project's `.codex/config.toml`. Codex loads the project file only if you trust the project.

```toml
[mcp_servers.sbx-acp-relay]
command = "node"
args = ["/path/to/sbx-acp-relay.js", "--agent=codex"]
env_vars = ["TMUX", "TMUX_PANE", "XDG_RUNTIME_DIR"]
```

- `env_vars` is needed to show the sub agent's activity in a tmux pane
- Codex asks for approval before it calls MCP tools. Calls fail in `codex exec`, where there is nobody to ask
- To skip the approval, add `default_tools_approval_mode = "approve"`. Work that changes workspace files can then start without confirmation

### Skill

The skill teaches the main agent how to use the tools. It is written in Japanese.

```sh
npm run skill:copy                          # Claude Code (~/.claude/skills)
npm run skill:copy -- ~/.agents/skills      # Codex
```

Run it again to overwrite the copy after the skill is updated. To try out the skill while editing it, use `skill:link` instead of `skill:copy`. It creates a symbolic link instead of a copy.

## Tools

| Tool     | Purpose                                                                                |
|----------|----------------------------------------------------------------------------------------|
| `start`  | Start a sub agent. Use `resume_last` or `resume_session_id` to continue a conversation |
| `send`   | Send a message and wait up to `wait_seconds` for the result                            |
| `wait`   | Wait for a turn to finish                                                              |
| `cancel` | Cancel the running turn. The conversation can continue                                 |
| `status` | Show the current state                                                                 |
| `stop`   | Stop the sub agent                                                                     |
| `watch`  | Open a tmux pane that shows the sub agent's activity                                   |

- Use different `name` values to run several sub agents in parallel
- Inside tmux, `start` also opens the `watch` pane. Set `SBX_ACP_RELAY_WATCH_TMUX_ARGS` to an empty string to keep it closed

## Configuration

Use command line arguments or environment variables. If both are given, the command line argument wins.

| Argument             | Environment variable             | Description                                                                                                                                 |
|----------------------|----------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------|
| `--agent`            | `SBX_ACP_RELAY_AGENT`            | Agent to run in the sandbox, `claude` or `codex`. Required                                                                                  |
| `--sandbox`          | `SBX_ACP_RELAY_SANDBOX`          | Sandbox name. By default it is taken from `sbxenv.yaml`                                                                                     |
| `--model`            | `SBX_ACP_RELAY_MODEL`            | Model for new conversations. The default is the agent's default model. The `model` argument of `start` wins                                 |
| `--max-wait-seconds` | `SBX_ACP_RELAY_MAX_WAIT_SECONDS` | Upper limit in seconds for how long `send` and `wait` wait. The default is 240                                                              |
| `--watch-tmux-args`  | `SBX_ACP_RELAY_WATCH_TMUX_ARGS`  | Options for the `tmux split-window` that opens the `watch` pane. The default is `-d -v -l 30% -b`. If empty, `start` does not open the pane |

You can write arguments as either `--agent=claude` or `--agent claude`. The exception is `--watch-tmux-args`: its value starts with `-`, so join it with `=`.

```json
"args": ["/path/to/sbx-acp-relay.js", "--agent=claude", "--watch-tmux-args=-d -h -l 40%"]
```

`sbxenv.yaml` is searched for from the startup directory (the project directory in Claude Code) up through its parents. Its `name` is used if present. Otherwise the name is `<agent>-<directory name>`, the same as `sbx env create` uses.

If you raise the maximum wait, keep it below the tool timeout of the MCP client (`tool_timeout_sec` in Codex).

## Limitations

- If the MCP server is killed, the turn that the sub agent is running is cut off and its result is lost. You can continue the conversation with `resume_last`, and `previous_turn_lost` tells you that the turn was cut off
- Every operation for which the sub agent asks permission is rejected. By default, agents in sbx run without asking

## Security

- The sub agent has no way to use files, commands, or environment variables on the host
- The sub agent's output is returned as untrusted data. The main agent could still follow instructions contained in it
- The sub agent can change files in the mounted directories. If you mount scripts that run on the host, git hooks, or agent configuration files, review the changes before you use them on the host
- Logs that include the conversation are kept in `$XDG_RUNTIME_DIR/sbx-acp-relay/`, or in `sbx-acp-relay-<uid>/` under the temporary directory if that variable is not set. Only you can read them

## Development

```sh
npm run typecheck
npm test                         # does not use a sandbox or an API
npm run test:bundle              # checks the bundled file
node tests/smoke.ts claude       # checks with a real sandbox (API charges apply)
```

See [notes/design.md](notes/design.md) for the design and [notes/verification.md](notes/verification.md) for the test results (both in Japanese).
