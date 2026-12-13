# Kvitbit issue pool

`issue-pool.config.ts` defines the pool, and `issue-pool-dispatcher` runs it as
three T3 Code workflows: `kvitbit-issue-pool-intake`, `-approval` and
`-worker`. The intake runs every five minutes. Open issues with
`visual-feedback`, `alert`, `dependency-upgrade`, or `planned` can get an
implementation worker, `dependency-security` issues first. `approval-needed`
takes precedence and starts a decision agent. The pool marks issues it has
picked up with `pool:claimed`.

The decision agent submits a typed verdict. Design and product choices that
agents can settle go to the T3 Council. The pool records a Council consensus on
the issue, adds `planned`, and removes `approval-needed`. Anything else becomes
a T3 question for Filip (approve, reject or defer) on the Workflows page or in
`t3 workflow questions --kind approval`. The implementation worker follows the
recorded decision. To ask again after a decision, remove and re-add
`approval-needed`.

Workers and decision agents share two agent places. Each admission also needs
8192 MiB of `MemAvailable`, a one-minute load below 75% of the available CPUs,
and 30720 MiB free on the T3 volume, which leaves room for interactive work
and worker dev servers on the 12-CPU, 27-GiB host.

## Install

From the checkout T3 Code should run the pool from:

```sh
bunx issue-pool workflow install
```

It loads the generated workflow under plain Node before it writes
`~/.t3/workflows/kvitbit-issue-pool.ts`. That file imports this checkout's
`issue-pool.config.ts` and `node_modules/issue-pool-dispatcher/dist/index.js`,
and T3 does not reload imported modules: restart the T3 Code server after
changing the config or upgrading the package. Before an upgrade that changes
the workflow version, answer or cancel the pool's waiting and paused runs
(`t3 workflow list`, `t3 workflow cancel <run>`).

`gh` reads the GitHub App credentials from
`/home/dev/.config/issue-pool/issue-pool.env`.

## Production dependency incidents

The scheduled Dependency Incidents workflow reads Cloud Monitoring directly.
It runs independently of the email triage agent, which cannot publish email
content. The server logs each user-facing `Unavailable` with a bounded dependency
label. Three failures of one dependency in twenty minutes open an incident
across server revisions, even for MCP calls that return HTTP 200.

The workflow checks open incidents and the previous day of openings so it can
catch brief outages between runs. It files the newest incident per dependency,
reuses open work, and recognizes a closed ticket by its hashed incident marker.
Preserve the marker and `alert` label when editing a ticket. Keep the allowlist
in `incidents.mjs` aligned with `UnavailableDependency`. The reserved `simulation`
label exercises the route without asking a worker to change production.

GitHub can delay scheduled workflows for hours. The IPD host runs a fallback
timer that reads the newest matching incident every five minutes. It dispatches
the same workflow if no successful main run started at least two minutes after
the incident opened. The overlap allows for Monitoring ingestion delay, so an
extra dispatch can occur. The workflow serializes runs and deduplicates tickets.
The timer needs the host's existing kvitbit gcloud configuration and gh login.
It never receives notification content or creates tickets itself.

Check the dispatch boundaries, then install or refresh the fallback from the repository root on the IPD host.

```sh
bash scripts/issue-pool/dependency-incidents.test.sh
install -Dm755 scripts/issue-pool/dependency-incidents.sh ~/.local/libexec/kvitbit/dependency-incidents.sh
install -Dm644 -t ~/.config/systemd/user scripts/issue-pool/kvitbit-dependency-incidents.{service,timer}
systemctl --user daemon-reload
systemctl --user enable --now kvitbit-dependency-incidents.timer
```
