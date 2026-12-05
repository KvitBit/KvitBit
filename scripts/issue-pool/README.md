# Kvitbit issue pool

The user timer runs a dispatcher pass every five minutes. Open issues with
`visual-feedback`, `alert`, `dependency-upgrade`, or `planned` can get an
implementation worker. `approval-needed` takes precedence and starts a decision worker. It records
the classification and reason on the issue. Design and product choices that
agents can settle go to the T3 Council. The dispatcher checks the Council
speaker's T3 lineage, completed member tasks, and final reply for the current
approval event. It records the verdict and task ID on the issue before it adds
`planned` and removes `approval-needed`. The implementation worker follows
the recorded decision.
The dispatcher uses `pool:claimed` to mark issues it has picked up.

For work that needs Filip, the decision worker leaves a brief in T3 and the
dispatcher adds `awaiting-approval`. Filip answers in that thread. When he
approves, the worker ends its reply with `ISSUE_POOL_HUMAN_APPROVED` and the
decision. The dispatcher accepts it only after a message Filip typed
(`createdBy: "user"`) that follows the brief. Briefs and retries arrive as
`agent`. It then posts the decision on the issue, adds `planned`, and removes
both approval labels. If a finished worker leaves no usable handoff, the
dispatcher retries in the same T3 thread up to twice. It then parks the
issue and points Filip at the thread.

Every worker brief ends by asking the worker to schedule a pool pass 60
seconds out with `systemd-run`. The dispatcher skips threads with an active
run, so a pass started inside the turn would see nothing. The five-minute
timer remains the fallback.

`bunx issue-pool approve EVENT_ID --apply --state ...` remains for operators. It authorizes a parked
event without a thread reply and uses the service's state file and lock.
Configuration lives in `issue-pool.config.ts` and runs via `issue-pool-dispatcher`.
If someone removes the approval label before a verified handoff, re-add
`approval-needed` to queue a fresh decision.

T3 records the actual provider, the prompt and the task lineage. It does
not attest to the original role selector. Workers also share the host's
GitHub identity. The dispatcher can reject label-only release and a verdict
copied into a worker reply. A worker with access to the underlying host state
or role inputs shares the dispatcher's trust boundary.

The service serializes passes with its state-directory lock. Use the same
lock for manual apply passes. The dispatcher counts earlier runs, including
queued Council delegates and their members, before each admission. A launch
reservation with no matching T3 worker appears in the pass output and journal.
After ten minutes the pool sends Filip a T3 notice. It can reclaim one
reserved slot if the local branch is absent and the notice was delivered. It keeps the reservation so it can adopt a late worker without
starting the same issue twice. A late start can temporarily occupy the
reclaimed slot as well as a slot granted to another issue.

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
