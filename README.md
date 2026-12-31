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

## Differences from sbx-claude-relay

[sbx-claude-relay](https://github.com/ngyuki/sbx-claude-relay) is an MCP server that does the same thing in a different way. If you only use Claude Code, the two can do almost the same things.

|                               | sbx-acp-relay                                   | sbx-claude-relay                                                         |
|-------------------------------|-------------------------------------------------|--------------------------------------------------------------------------|
| Agent inside the sandbox      | Claude Code, Codex                              | Claude Code                                                              |
| Built on                      | ACP                                             | Claude Agent SDK                                                         |
| Required in the sandbox       | ACP adapter kit                                 | Nothing extra                                                            |
| When the MCP server is killed | The running turn is cut off and its result lost | The turn runs to its end, and the result may be available after resuming |
| Restricting sub agent tools   | Not supported                                   | `SBX_RELAY_DENY_TOOLS`                                                   |

- To use Codex, choose sbx-acp-relay
- If you only use Claude Code and do not want to add a kit, or want work to go on when the host side goes down, sbx-claude-relay is a better fit

## Installation

Node.js 22.18 or later is required. With [mise](https://mise.jdx.dev/), you can install it from the GitHub release.

```sh
mise use -g github:ngyuki/sbx-acp-relay
```

To install it manually, download `sbx-acp-relay-<tag>.tar.gz` from the [releases page](https://github.com/ngyuki/sbx-acp-relay/releases), extract it, and put the `sbx-acp-relay` inside it in a directory on your `PATH`.

```sh
tar -xzf sbx-acp-relay-v0.0.1.tar.gz -C ~/.local/bin sbx-acp-relay
```

Either way installs the `sbx-acp-relay` command, a single JavaScript file that runs with the `node` on `PATH`. The file bundles the dependencies. The bundled third-party code is subject to its own licenses, which are included in `THIRD_PARTY_LICENSES` in the archive.

## Creating the sandbox

Put an `sbxenv.yaml` in the repository where you want to run the sub agent, and run the following command at the root of that repository.

```sh
sbx env create
```

An example `sbxenv.yaml`:

```yaml
schemaVersion: "1"
agent: claude                                # codex for Codex
kits:
  - docker.io/sbx/claude-acp:0.119.2         # docker.io/sbx/codex-acp:2.18.0 for Codex
workspace: ${{ env.projectDir }}
additionalWorkspaces:
  # Mount what the host runs on top of the workspace as read-only
  - path: ${{ env.projectDir }}/.mcp.json
    readOnly: true
  - path: ${{ env.projectDir }}/.claude
    readOnly: true
  - path: ${{ env.projectDir }}/.git/hooks
    readOnly: true
```

- `kits` lists the kit of the ACP adapter used to talk to the sub agent
- Log in to the agent inside the sandbox once beforehand
- The paths listed under `additionalWorkspaces` must exist on the host. Remove the ones your repository does not have, and add `.codex` for Codex
- Always keep `sbx-acp-relay` itself outside the mounts. The host runs it directly, so it must not be in a place the sub agent can modify. When installed with mise, it is placed in mise's install directory

### Clone mode

With the following `workspace` (or `sbx env create --clone`), the sub agent works on a private clone inside the sandbox instead of the files on the host.

```yaml
workspace:
  path: ${{ env.projectDir }}
  clone: true
```

- The clone is placed at the same path as on the host, so you can pass a host path as `cwd` of `start`
- The clone contains only what was committed when the sandbox was created. Uncommitted changes and worktrees created on the host later are not in it
- Changes made by the sub agent do not appear in the working tree on the host. Have it commit them, then run `git fetch sandbox-<sandbox name>` on the host to receive them. Review the changes before merging them
- The host repository is mounted read-only at `/run/sandbox/source`. The sub agent can also read untracked files and files listed in `.gitignore` (such as `.env`)
- Paths inside the clone cannot be listed under `additionalWorkspaces`
- Using a `path` other than the repository root has not been tested

## Registration

### Claude Code

Register it in `.mcp.json` of the repository where you want to use the sub agent.

```json
{
  "mcpServers": {
    "sbx-acp-relay": {
      "type": "stdio",
      "command": "sbx-acp-relay",
      "args": ["--agent=claude"]
    }
  }
}
```

### Codex

Register it in `~/.codex/config.toml` or in `.codex/config.toml` of the repository. Codex loads the repository file only if you trust the project.

```toml
[mcp_servers.sbx-acp-relay]
command = "sbx-acp-relay"
args = ["--agent=codex"]
env_vars = ["TMUX", "TMUX_PANE", "XDG_RUNTIME_DIR"]
```

- `env_vars` is needed to show the sub agent's activity in a tmux pane
- Codex asks for approval before it calls MCP tools. Calls fail in `codex exec`, where there is nobody to ask
- To skip the approval, add `default_tools_approval_mode = "approve"`. Work that changes workspace files can then start without confirmation

In both cases, the agent must find the `sbx-acp-relay` command on its `PATH`. When installed with mise, start the agent from a shell where mise is activated, or add mise's shims directory to `PATH`.

## Configuration

Use command line arguments or environment variables. If both are given, the command line argument wins.

| Argument             | Environment variable             | Description                                                                                                                                 |
|----------------------|----------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------|
| `--agent`            | `SBX_ACP_RELAY_AGENT`            | Agent to run in the sandbox, `claude` or `codex`. Required                                                                                  |
| `--sandbox`          | `SBX_ACP_RELAY_SANDBOX`          | Sandbox name. By default it is taken from `sbxenv.yaml`                                                                                     |
| `--model`            | `SBX_ACP_RELAY_MODEL`            | Model for new conversations. The default is the agent's default model. The `model` argument of `start` wins                                 |
| `--max-wait-seconds` | `SBX_ACP_RELAY_MAX_WAIT_SECONDS` | Upper limit in seconds for how long `send` and `wait` wait. The default is 240                                                              |
| `--watch-tmux-args`  | `SBX_ACP_RELAY_WATCH_TMUX_ARGS`  | Options for the `tmux split-window` that opens the `watch` pane. The default is `-d -v -l 30% -b`. If empty, `start` does not open the pane |

Two more arguments have no environment variable.

- `--no-skills`: do not serve the [skill](#skill) from the MCP server
- `--version`: print the version and exit

You can write arguments as either `--agent=claude` or `--agent claude`. The exception is `--watch-tmux-args`: its value starts with `-`, so join it with `=`.

```json
"args": ["--agent=claude", "--watch-tmux-args=-d -h -l 40%"]
```

`sbxenv.yaml` is searched for from the startup directory (the project directory in Claude Code) up through its parents. Its `name` is used if present. Otherwise the name is `<agent>-<directory name>`, the same as `sbx env create` uses.

If you raise the maximum wait, keep it below the tool timeout of the MCP client (`tool_timeout_sec` in Codex).

## Skill

A skill (`skills/sbx-acp-relay/SKILL.md`, in Japanese) is provided so that the main agent uses the MCP tools correctly. It covers how to wait, how to handle results, what to do on errors, and so on.

The MCP server serves this skill itself, so there is nothing to install. In Claude Code it appears as `/sbx-acp-relay:sbx-acp-relay` (the part before the colon is the server name in the registration).

- It needs Claude Code v2.1.331 or later
- It is not available in `claude -p`, the Agent SDK, or when `ANTHROPIC_BASE_URL` points elsewhere. On Team and Enterprise plans it is off by default
- Depending on the permission mode, Claude Code asks for confirmation when Claude loads the skill
- To turn it off, add `--no-skills` to the arguments (`"args": ["--agent=claude", "--no-skills"]`)

Where the skill cannot be served over MCP, such as in Codex, whose support has not been confirmed, install it with `npx skills` or `gh skill`. If you install it this way in Claude Code as well, the same skill shows up twice, so add `--no-skills`.

```sh
npx skills add ngyuki/sbx-acp-relay -g
# or
gh skill install ngyuki/sbx-acp-relay --all --scope user --agent claude-code   # --agent codex for Codex
```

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

## Limitations

- If the MCP server is killed, the turn that the sub agent is running is cut off and its result is lost. You can continue the conversation with `resume_last`, and `previous_turn_lost` tells you that the turn was cut off
- Every operation for which the sub agent asks permission is rejected. By default, agents in sbx run without asking

## Security

- The sub agent has no way to use files, commands, or environment variables on the host
- The sub agent's output is returned as untrusted data. The main agent could still follow instructions contained in it
- The sub agent can change files in the mounted directories. If you mount scripts that run on the host, git hooks, or agent configuration files, review the changes before you use them on the host
- Logs that include the conversation are kept in `$XDG_RUNTIME_DIR/sbx-acp-relay/`, or in `sbx-acp-relay-<uid>/` under the temporary directory if that variable is not set. Only you can read them

## Development

This repository also has sandbox definitions (`sbxenv.claude.yaml` and `sbxenv.codex.yaml`, mounting only `workspace/`) and MCP server registrations (`.mcp.json` and `.codex/config.toml`). Run the following at the repository root, and Claude Code and Codex can use it in this directory.

```sh
npm ci
sbx env create sbxenv.claude.yaml
sbx env create sbxenv.codex.yaml
```

During development, `src/*.ts` runs directly with Node's type stripping. `npm run bundle` bundles everything, dependencies included, into one file (`dist/sbx-acp-relay.js`).

### Tests

```sh
npm run typecheck
npm test                         # does not use a sandbox or an API
npm run test:bundle              # checks the bundled file
```

GitHub Actions also runs the same checks on every push.

`tests/smoke.ts` runs a sub agent in a real sandbox. It incurs API usage costs. It needs sbx, so it cannot run on GitHub Actions; run it locally.

```sh
node tests/smoke.ts claude
node tests/smoke.ts codex
```

### Release

Bump `version` in `package.json`, commit it, and push a tag for the same version (for example `v0.0.2`). GitHub Actions then attaches `sbx-acp-relay-<tag>.tar.gz` to the release. The archive contains the bundled file as the `sbx-acp-relay` command, `LICENSE`, and `THIRD_PARTY_LICENSES`. It fails if the tag and `version` differ.

See [notes/design.md](notes/design.md) for the design and [notes/verification.md](notes/verification.md) for the test results (both in Japanese).
