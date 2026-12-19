# Runner mechanics: phases and isolation

## On the NAS

```mermaid
flowchart TB
  subgraph NAS["NAS, dedicated unprivileged user"]
    O["forge container<br/>orchestrator, broker, publisher, SQLite"]
    S[("podman socket,<br/>that user's only")]
    O --> S
    S --> P[prepare] --> A[agent] --> V[verify]
    E[egress proxy]
    P --> E
    A --> E
  end
  E -->|prepare| R[Package registries]
  E -->|agent| C[Claude API]
```

- The Forge has its own user, with no access to the NAS's shares or to other services' containers.
- The orchestrator holds that user's podman socket. This is powerful: whoever controls the orchestrator controls every container of that user. So it runs no model output and no repository code, and has no public port. Run containers never see the socket.
- Nested containers were considered and rejected. They put runs inside the container that holds the App keys.

## Each container

Rootless, read-only root filesystem, all capabilities dropped, no privilege gain, limits on memory, processor and process count, and a size-limited work volume that is deleted after the run. Memory limits stop a run from starving the NAS's other services.

## Networks

Prepare and agent each get their own podman network, created with `--internal --disable-dns`. The only other container on it is that phase's proxy, at a fixed address given with `--add-host`. `--internal` alone still forwards DNS, which a run could use to send data out ([spike S2](../../../source/spike-s2.md)). Verify gets no network.

## Prepare

`bun install --frozen-lockfile --ignore-scripts`, from a clean checkout. Install scripts are off because the registries are reachable here. A repository that needs one lists the package by name in its Forge configuration.

If a coder changes dependencies, the new lockfile can't be made in the agent phase. The run reports what it needs, prepare runs again with that change, and the pull request says a dependency changed.

## Agent

```sh
claude -p --output-format stream-json --verbose \
  --model "$MODEL" --effort "$EFFORT" --max-turns "$TURNS" \
  --session-id "$RUN_ID" --json-schema "$SCHEMA" \
  --permission-prompts none --strict-mcp-config
```

| Setting | Why |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | The subscription. `--bare` can't be used, because it ignores this token |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` | Leaves `api.anthropic.com` as the only host needed |
| `--allowedTools` with `Bash` as a whole | Allowing single commands failed in [S2](../../../source/spike-s2.md). The container is the boundary |
| `CLAUDE_CONFIG_DIR`, one per run | Keeps the session for resuming that run. Never shared, so the reviewer can't load the coder's session |

Repository settings, hooks and `CLAUDE.md` are untrusted on a public repository when they come from a pull request. They are always read from the base branch, never from the proposed change.

`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` stays off: it needs a nested sandbox that a locked-down container refuses.

## What a fooled run can still do

| Attempt | What stops it |
|---|---|
| Push, merge or post as another role | No git credential |
| Reach the NAS or local network | Network rules |
| Send the Claude token out through DNS | DNS is off; the proxy looks names up, and only allowed ones |
| Send the Claude token out through a registry | No registry access while the token is present |
| Put the token in a patch or comment | The publisher searches for it. Splitting or encoding it another way could get past |
| Send data out through the Claude API | **Not stopped.** Little to lose on public code; to be decided before private repositories |
| Write bad code | Review, QA and the owner |

If the token is suspected lost, the owner revokes it and makes a new one.

## Verify

The same checkout with the patch applied, no network and no token. The exit code is the result. Repositories whose tests need a network can't join yet.
