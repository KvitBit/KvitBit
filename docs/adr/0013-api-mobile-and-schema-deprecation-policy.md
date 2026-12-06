# ADR 0013. API, mobile, and schema deprecation policy

Status: Accepted

Date: 2026-12-06

## HTTP API versions

A breaking change to any published `/api/v{N}` contract ships under
`/api/v{N+1}`. The existing version stays compatible with clients already
using it. CI compares the published OpenAPI contracts across all versions.

During pre-GA, a breaking change within a published version requires an
explicit override annotation and a corresponding increase in the minimum
supported mobile version. At GA, a single configuration switch disables
in-place overrides. Raising a mobile floor cannot waive API versioning
after that switch.

## Mobile updates

The Android app uses one banner for both over-the-air (OTA) JavaScript
updates and native updates. The banner says "Update available" and offers
an "Update" action. On unmetered Wi-Fi, the app
downloads an APK in the background and verifies its SHA-256 digest.
On cellular, the app shows the banner
immediately and waits for the user to tap Update before downloading.
The app verifies the digest before handing the APK to Android.

The sideloaded Android build uses `PackageInstaller` and declares
`REQUEST_INSTALL_PACKAGES` for user-initiated package installation.
Google Play restricts that permission and prohibits its use for ordinary
self-updates. Any future Play Store flavor must remove the permission and
disable in-app APK self-update.
[Google Play install-package permission policy](https://support.google.com/googleplay/android-developer/answer/12085295)

Mobile API requests send
`X-Kvitbit-App-Version: <versionCode>/<jsApiVersion>`. The server compares
both values with the corresponding minimums, `minSupportedVersionCode`
and `minSupportedJsApiVersion`. The JavaScript API version increases
monotonically and can advance independently of the native build. A client
below either minimum receives `426 Upgrade Required`.

A mandatory update opens a non-dismissible blocking screen. A native
version below the floor requires a native update. A manually installed
build opens PackageInstaller. A build managed by an updater opens
Obtainium or its store, with a direct APK fallback in sideload-capable
builds. If only the JavaScript version is too old, the app applies the
OTA update and reloads.

## Database schema changes

The release system takes a snapshot before migration for disaster
recovery. Routine app rollback leaves the running database and its data
in place.

1. **Additive.** Apply backward-compatible changes while the previous
   app release is still serving.
2. **Reshape.** Expand the schema, then dual-write and backfill data.
   Cut reads over to the new shape while continuing to write both shapes.
   After the read cutover, stop writing the old shape in a separate
   release. Contract only after that release passes the production soak.
3. **Irreversible contraction.** Remove or rename a table or column only
   after the serving code and eligible rollback releases can run without
   it. Allow 24 hours to elapse after the compatibility release is promoted in production.

Annotate the destructive SQL statement with
`-- kvitbit:contract-after=<sha> reason=...`. The SHA identifies the
production release that has stopped using the old schema. CI checks for
zero remaining references in `packages/db/src` and `packages/core/src`
and runs the old code against the migrated schema.

Deploy preflight checks that the annotated commit is recorded as active
or historical in the production release ledger and that at least 24
hours have elapsed since its successful rollout. A newer healthy
promotion preserves that evidence. A rollback invalidates the promotion
timestamps of the displaced and restored releases. Recovery clears the
timestamps after an interrupted rollout because the ledger phase alone
cannot always tell whether traffic shifted.
The release claim advances the
rollback horizon before running the migration. The floor stays recorded even if the
migration fails before executing SQL. This prevents a
migration failure or crash after commit from making pre-horizon code
eligible for recovery. Default and explicit rollback both honor the
horizon. Keep the existing ledger when reconciling production so it
retains the rollback horizon.

The emergency flag `--force-contract` is available on the release CLI.
Serialize that invocation with the production workflow. The flag
bypasses the promotion and soak check while the serving and candidate
releases still have to meet the rollback horizon. Production CI
records the source commit from the checkout used to build the image
and the release CLI checks the commit against its migration checkout.
The ledger relies on CI for the link between the image digest and the
source commit.
