# Product analytics

Count an action when the server accepts it. An offline save counts when it syncs. A queued document or reminder counts as a send request, even if delivery later fails. A file request measures the successful response, since the server cannot tell whether the visitor saved the file. Repeated successful operations can include no-op updates. Idempotency replays do not count as new actions.

For a new write, choose one owner in the [analytics policy test](../../apps/server/test/runtime/productActions.test.ts). The [operation map](../../apps/server/src/runtime/productActions.ts) covers authenticated actions with a fixed meaning. Use a handler when the result or a validated choice determines the event, as with draft edits and OAuth decisions. Exclude automatic previews, polls and technical handshakes. Browser pageviews already measure navigation. Avoid counting client clicks and the resulting write separately.

Signed-in activity uses the internal user ID and may include a workspace ID, channel and allowlisted categories. An API key acts on behalf of its creator. Filter by channel when measuring interactive activity where available. Keep public share events anonymous and exclude issuer views from recipient opens. Never forward a request, document, filename, recipient, amount or free text to analytics.

Push registration and removal count only when a client marks a user action with `x-kvitbit-push-intent: user`. Omit the header during startup, token rotation and sign-out. Older clients without the header are excluded from these metrics.
