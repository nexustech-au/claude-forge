#!/bin/bash
# Builds and starts the Forge on a host, as that host's unprivileged forge user: deploy.sh forge@host
# The App keys and the Claude token must already be podman secrets there. See README.md.
set -euo pipefail
host=${1:?Use: deploy.sh user@host}
cd "$(dirname "$0")/.."
tar -cf - package.json bun.lock src roles image deploy Containerfile .containerignore | ssh -o BatchMode=yes "$host" '
  set -euo pipefail
  rm -rf ~/forge-build && mkdir -p ~/forge-build ~/.config/forge ~/.config/containers/systemd && cd ~/forge-build && tar -xf -
  if [ ! -f ~/.config/forge/config.json ]; then
    cp deploy/config.example.json ~/.config/forge/config.json
    rm -rf ~/forge-build
    echo "Nothing started yet. Fill in ~/.config/forge/config.json on the host, then run this again."
    exit 0
  fi
  for s in forge-coder-key forge-reviewer-key claude-oauth forge-ntfy; do podman secret inspect "$s" >/dev/null 2>&1 || { echo "Missing podman secret: $s"; exit 1; }; done
  podman build -q -t localhost/forge-run:latest image
  podman build -q -t localhost/forge:latest .
  cp deploy/forge.container ~/.config/containers/systemd/
  # The release App is optional.
  if podman secret inspect forge-release-key >/dev/null 2>&1; then
    f=~/.config/containers/systemd/forge.container
    awk "{ print } /^Secret=forge-ntfy\$/ { print \"Secret=forge-release-key\" }" "$f" > "$f.new" && mv "$f.new" "$f"
  fi
  systemctl --user daemon-reload
  systemctl --user enable --now podman.socket
  podman rm -f -t 1 forge-prepare-proxy forge-agent-proxy >/dev/null 2>&1 || true
  systemctl --user restart forge
  sleep 5; systemctl --user is-active forge
  rm -rf ~/forge-build; podman image prune -f >/dev/null
'
