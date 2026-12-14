# Android storage release gate

Use a disposable Linux checkout, Android SDK 37 with NDK 27.1.12297006, JDK 17 and a clean Android 15 x86_64 emulator. Run from the repository root. The script parks its generated Android project and APKs in `apps/mobile/.expo/storage-benchmark/` on exit. If killed before cleanup, discard the checkout. Never publish from this tree. It uses the template debug key for a release-mode build, an isolated application ID per size and disabled Expo Updates. The regular entry point has no benchmark switch.

```sh
bun install --frozen-lockfile
for size in 100 1000 10000; do
  bash apps/mobile/benchmark/build.sh "$size"
done
bash apps/mobile/benchmark/build.sh 10000 fresh
```

For each size install `apps/mobile/.expo/storage-benchmark/storage-<size>-1.apk` on the same emulator. Launch `com.kvitbit.appstorage<size>` offline. Wait for `seeded` and `done` in the StorageBench log. Force-stop and relaunch for each legacy sample. Install `storage-<size>-2.apk` in place with `adb install -r`, without clearing data. Launch offline, then force-stop and relaunch for steady-state samples. For a separate fresh install, install `storage-10000-2fresh.apk` and launch `com.kvitbit.appstorage10000fresh`. It has its own sandbox. Collect logs continuously to avoid ring-buffer truncation. Discard any line predating the launch. Save each profile and phase in its own file, with whole runs from `boot` through `done`. Keep seeding, the migration launch and steady-state samples separate. Repeat on a clean profile for independent migration samples.

```sh
adb -s "$ANDROID_SERIAL" logcat -T 1 -v raw StorageBench:I '*:S' > /tmp/storage.log
python3 apps/mobile/benchmark/summary.py < /tmp/storage.log
```

The version code encodes size and adapter. Each warm run measures twenty iterations. Detail reads rotate through contacts, items, expenses and documents. Lists include membership and bodies. An edit advances the feed checkpoint and invalidates its collection. Drain measures local claim and acknowledgement, excluding transport. Full comparison of records, lists, lookup snapshot, cursor and pending edits runs outside the samples. A failed comparison stops the run. Do not use partial runs for timing budgets. A process killed between a commit and the benchmark progress write can invalidate the oracle. Preserve the profile for investigation.

Process-to-detail includes fixture construction and the first detail read. Open includes schema validation, import and receipt recovery. Report nearest-rank p95 and median in milliseconds. VmHWM is process peak RSS. File lengths under the databases directory include WAL and SHM, sampled at operation boundaries, not allocated blocks or an instantaneous high-water mark. The pressure probe uses a separate database after timing. It checks refusal of a newer schema and constrains SQLite pages without exhausting device storage.

## Release decision

Stop on a missing pending intent or receipt, replay with a different key, partial commit, incompatible schema, a writer bypassing the fence, or a failed restart. Keep the original data. Free unrelated disk space for quota failures, retry the same compatible open and verify the queue before reconnecting. Never reset storage or fall back to the array writer after freezing. Once SQLite has accepted writes, use a compatible fix-forward binary. An OTA rollback or embedded fallback must understand the same database and marker.

Record only stage, bounded failure category, attempt count, elapsed time and storage pressure. Never attach raw exceptions, payloads, identifiers, file paths or request keys. Record failures separately from successful timings. Require reproducible baselines and agreed regression limits before switching the default. The release workflow compares native fingerprints. If the driver is already present, a JavaScript-only switch can select OTA-only. Require a new binary runtime for the cutover and verify its embedded fingerprint and compatible fallback before publishing.

## Android observations, 2026-12-14

**Stop activation.** On the Android 15 API 35 x86_64 emulator (T3_API_35), the 10,000-record legacy seed completed. Each of three cold launches failed to read the cache. Installing the SQLite revision over that same sandbox also failed during open on three consecutive launches. Android reported `Row too big to fit into CursorWindow` once per failure. The queued edit and receipt could not be verified on this profile. No recovery by deletion was attempted.

The importer freezes the old writer before reading through AsyncStorage. Key enumeration can succeed while the value cannot fit through the Android cursor. Retrying that same read cannot make the value smaller. A safe repair needs a compatible public reader for large values before enabling this migration. Do not edit the private AsyncStorage database, treat read failures as empty, or clear the marker. The Bun regression test simulates the failed read, checks the frozen writer and unchanged outbox on retry, then restores a working reader and verifies the recovered state. This last recovery has **not** been demonstrated on the affected APK.

The benchmark used the storage code at `24b591220`, app version 0.1.11, with the isolated entry point above. Both revisions include the native driver. Each completed upgrade used an in-place replacement. These runs made no server requests. The emulator's network was not disabled. Warm values are median / p95 in milliseconds over 60 operations across three process restarts. Cold values are process-to-detail across those three starts. First open is one migration observation, excluded from steady state. RSS is KiB and disk values are bytes. Disk totals include both stores, benchmark progress and the pressure probe when present.

| Records | Adapter | Cold | Detail | List | Lookup | Feed edit | Enqueue | Local drain | First open | RSS | DB incl. WAL | WAL |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: |
| 100 | Legacy | 982 / 1184 | 1.30 / 9.81 | 1.30 / 6.89 | 1.28 / 4.75 | 8.04 / 36.59 | 3.71 / 30.37 | 5.81 / 42.89 | — | 208548 | 551536 | 453232 |
| 100 | SQLite | 791 / 832 | 1.65 / 6.91 | 1.51 / 10.59 | 1.47 / 4.58 | 3.41 / 20.96 | 3.11 / 18.50 | 6.46 / 29.74 | 272.73 | 211972 | 4638448 | 4507376 |
| 1,000 | Legacy | 894 / 902 | 0.90 / 1.30 | 0.90 / 1.38 | 0.87 / 1.60 | 33.70 / 52.61 | 2.66 / 4.41 | 4.44 / 7.61 | — | 263624 | 1019008 | 543872 |
| 1,000 | SQLite | 865 / 896 | 1.40 / 2.02 | 1.55 / 2.91 | 1.37 / 2.69 | 3.24 / 6.25 | 2.89 / 4.92 | 5.83 / 9.98 | 1498.60 | 211532 | 5791880 | 4755592 |
| 10,000 | Legacy | Failed | — | — | — | — | — | — | — | — | — | — |
| 10,000 | Upgrade | Failed | — | — | — | — | — | — | Failed | — | — | — |
| 10,000 | Fresh SQLite | 695 / 723 | 1.31 / 2.22 | 1.51 / 2.35 | 1.51 / 2.73 | 2.97 / 4.98 | 2.40 / 4.13 | 4.65 / 8.30 | — | 221980 | 12720816 | 4672176 |

The separate 10,000-record install passed full readback on every restart. At 1,000 records the median edit improved from 33.70 to 3.24 ms, but warm detail, list, lookup, enqueue and drain regressed and database files grew. Treat the results as diagnostic. One migration sample per successful size, a busy emulator, different queued edits across runs and the failed large upgrade preclude release budgets. No timing threshold or default change is approved.

### Coverage and limits

- Android loaded OP-SQLite with SQLite 3.53.4. The open checks confirmed WAL, FULL synchronization, foreign keys and a 250 ms busy timeout. The detail plan was `SEARCH cache_record USING PRIMARY KEY (scope_key=? AND collection=? AND id=?)`. The smaller upgrades verified the exact synthetic outbox and lookup row, and reopened a receipt job and its bytes. The separate page-limit probe returned `StorageQuota` without a partial row. The schema probe rejected version 6 inside a transaction. The packaged backup and transfer XML included only shared preferences and excluded SecureStore. No backup restore was performed.
- Run `cd apps/mobile && bun run test:core` for the deterministic checks. Bun SQLite exercised row counts, query plans, interrupted imports, account isolation and session cleanup. The reverse membership index limits tombstone drops to affected pages. Feed invalidation also marks fresh pages stale immediately before dropping them. The filtered query path can read the first canonical list page twice. Web/PWA storage tests and `bun run build:pwa` passed.
- The APK harness exercises storage adapters directly. It does not validate production sign-in, draft rendering, SSE convergence, conflict resolution, interrupted network acknowledgements, process death during import, full device storage exhaustion, sign-out, shared devices, account changes, signed OTA rollback or embedded fallback. These remain release gates on the real candidate after a compatible importer is available. The release routing and backup tests ran with `bun test release/mobile-auto-release.test.ts release/android-backup.test.js` from the mobile workspace. No OTA or binary was published.
