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
