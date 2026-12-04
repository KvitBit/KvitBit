# Kvitbit issue pool

The user timer runs a dispatcher pass every five minutes. Open issues with
`visual-feedback`, `alert`, `dependency-upgrade`, or `planned` can get an
implementation worker. `approval-needed` takes precedence and starts a decision worker. It records
the classification and reason on the issue. Design and product choices that
agents can settle go to the T3 Council. On a clear verdict, the worker posts
the decision and reasoning, adds `planned`, and removes `approval-needed`.
The implementation worker follows the verdict on the issue.

If Council cannot settle the decision or a human needs to act, the worker
adds `awaiting-approval` and sends Filip a brief in T3. Production migrations
and irreversible production actions, spending, access grants, legal or
accounting judgments, third-party contact, and manual steps require a
human. The brief states the work, decision, material options and risks,
recommendation, and Council input when available.

To approve implementation, remove both `approval-needed` and
`awaiting-approval`, and keep or add `planned`. The next pass with free
capacity can start a separate implementation thread. To defer the work,
leave `awaiting-approval` in place.

The service serializes passes with its state-directory lock. Use the same
lock for manual apply passes. The dispatcher includes running and queued
T3 runs from earlier passes, including live Council delegates and their
members, when deciding whether to admit another issue. A prior launch
whose acknowledgment and T3 thread are both missing also occupies a slot
until the pool can reconcile it.
Each apply admission logs its outcome to the systemd journal. Deferred
issues remain eligible for a later pass.

The CLI defaults leave room for interactive work and worker dev servers on
the 12-CPU, 27-GiB dispatcher host.

| Flag | Default |
| --- | --- |
| `--max-workers` | 2 workers |
| `--min-memory-mib` | 8192 MiB of Linux `MemAvailable` |
| `--max-load-per-cpu-percent` | One-minute load below 75% of available CPUs |
| `--min-disk-mib` | 30720 MiB free on the T3 worktree volume |
