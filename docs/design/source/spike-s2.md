# Spike S2: isolation on the NAS

Part 1 run on 19 December 2026 with rootless podman 4.9.3, under a dedicated `forge` user with no `sudo`. No Claude token was involved in part 1, and no git credential in either part.

| Question | Result |
|---|---|
| Can a run reach the internet, the host or the local network directly? | No, in all three phases. The same probe on an ordinary podman network reached all of them |
| Is each phase limited to its own hosts? | Yes. Through the proxy, prepare reached only the npm registry and agent only `api.anthropic.com` |
| Can a run look up outside names? | **Yes at first.** An `--internal` network still forwards DNS, which could carry the Claude token out. Fixed with `--disable-dns`, a fixed proxy address and `--add-host` |
| Do limits hold? | Memory: killed at the limit. Processes: refused past 256. `/tmp`: full at its size limit |
| Is the container locked down? | No capabilities, no privilege gain, read-only root filesystem, unprivileged user |
| Does `utilities` install and pass offline? | Yes. Installed with scripts off through the proxy; then check, build and 824 tests passed with no network |

The fix was tested on the agent network only. Prepare needs it too.

## Part 2: Claude in the agent container

Same day, Claude Code 2.1.353 with the subscription token held as a podman secret, smallest model, agent network with DNS off.

| Question | Result |
|---|---|
| Does `claude -p` work with a read-only root filesystem and no capabilities? | Yes. It read and fixed a file |
| Which hosts does it need? | Only `api.anthropic.com`, with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` |
| Can a new container resume a session? | Yes, with `--resume` and the kept `CLAUDE_CONFIG_DIR` |
| Is the token written to the work or config folder? | No |
| Does `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` work? | Not as set up. It needs `socat` and a nested sandbox, and bubblewrap run on its own can't mount `/proc` in a locked-down container. With it off, the token was still not set in the shell Claude's command ran in |
| Can commands be allowed one by one? | Not reliably. With only `Bash(bun test)` allowed, Claude added a pipe and an exit-code check, and was refused. With `Bash` allowed, a command ran |
| Can the Forge see usage? | Yes. `stream-json` emits `rate_limit_event` with the five-hour and weekly use and reset times, and whether extra paid usage is on |

**Consequences:** allow `Bash` as a whole, because the container is the boundary. Leave the scrub setting off rather than weaken the container for it. Keep assuming that code in the agent container can take the token; what matters is that it has nowhere to send it except the Claude API.

## Not tested

- A size limit on the work folder. The test used an ordinary folder, which has none.
- Whether another process in the container can read the token from Claude's own process. Assumed yes.
- Reaching a usage limit, waiting, and continuing.
- The orchestrator in a container, holding the podman socket.
