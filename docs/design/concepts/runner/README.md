# Runner

**Level:** 🔧 Plumbing · **Complexity:** 🟥 Critical · **Status:** 🟠 Evolving · **Design:** 🟡 Partial

## Problem

An agent needs to run builds and tests without a person approving each command. That means running untrusted code on a NAS that holds other things worth taking.

## Design

The orchestrator runs in one long-lived container on the NAS. For each run it starts separate short-lived containers beside its own, in three phases. No phase has both a credential and open network access.

| Phase | Does | Network | Claude token |
|---|---|---|---|
| Prepare | Installs dependencies from the lockfile | Package registries | No |
| Agent | `claude -p` | Claude API only | Yes |
| Verify | Build, lint, tests | None | No |

- **In:** a clean checkout at a fixed commit, the task file and the role file.
- **Out:** a patch if the role writes code, and a JSON result checked against a schema. Anything else is discarded.
- **Never mounted:** the NAS's data, home directories, SSH keys, the container socket, or a git credential.
- **The agent interface is small**, `run(role, input)`, so another provider can be added.

Details: [mechanics/phases.md](mechanics/phases.md).

## Changed since Round 1

The proxy that would have added the model credential is dropped. It isn't a documented way to use a subscription token, and Anthropic's terms restrict handling subscription credentials on others' behalf. The token is in the agent container instead, and the phases limit what that exposes.

## Acceptance criteria

1. A hostile test SHALL NOT be able to read the NAS's files, reach the local network, or reach any host outside its phase's list.
2. The Claude token SHALL NOT be present in the prepare or verify phase.
3. WHEN any output contains the Claude token, plain or base64, the run SHALL fail and nothing SHALL be published.
4. WHEN a run passes its time limit, it SHALL be stopped, recorded and removed.
5. WHEN the result doesn't match the schema, or `is_error` is true, the run SHALL count as failed, whatever its exit code.

## Validation

Spike S2, on the NAS, with a repository containing hostile tests.

## Open questions

- Is a rootless container enough, or should runs use a small virtual machine (`podman` with `krun`)? A container shares the NAS's kernel. S2 checks whether the NAS supports it.
