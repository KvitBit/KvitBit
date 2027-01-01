/** Runners outside a Workspace: the account, invitations, the CLI, notifications, share links. */

import { InvitationToken } from "@kvitbit/domain/contract";
import type { ViewModels } from "@kvitbit/ui-port";
import { Api } from "@kvitbit/ui-port";
import type { CommandId } from "@kvitbit/ui-port/commands";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { type Failure, sendAuthRequest } from "../../api";
import { downloadFile } from "../../browser";
import { href } from "../../routing";
import { performPasskeyRegistration } from "../../webauthn";
import { cancelled, done, failed, type Runner, type RunRequest } from "./contract";
import { toast } from "./copy";
import { ico, param, runner, text, tokenFrom } from "./support";

/** The PDF of the share link the palette was opened on. */
const sharePdf = runner(
  Effect.fn("palette.share.downloadPdf")(function* (request: RunRequest) {
    const route = request.route;
    if (route._tag !== "Share") return yield* Effect.fail(Api.UiError.unexpected(null));
    yield* downloadFile({ path: `/api/v1/share/${encodeURIComponent(route.token)}/pdf` });
    return done({ toast: toast(request.locale, "pdfSaved") });
  }),
);

const revokeOtherSessions = runner(
  Effect.fn("palette.account.revokeOtherSessions")(function* (request: RunRequest) {
    yield* sendAuthRequest({ path: "/revoke-other-sessions", method: "POST", body: {} });
    return done({ toast: toast(request.locale, "sessionsRevoked"), refresh: true });
  }),
);

const passkeyUnsupported: Failure = {
  tag: "Invalid",
  surface: "inline",
  text: { key: "auth.passkey.unsupported" },
  issues: [],
  retryable: false,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
};

/** The WebAuthn ceremony runs from the palette's confirming key press, like the settings button. */
const passkeyAdd = runner(
  Effect.fn("palette.passkey.add")(function* (request: RunRequest) {
    return yield* performPasskeyRegistration("").pipe(
      Effect.map((result) =>
        result.supported
          ? done({ toast: toast(request.locale, "passkeyAdded"), refresh: true })
          : failed(passkeyUnsupported),
      ),
      Effect.catchTag("PasskeyCancelled", () => Effect.succeed(cancelled())),
    );
  }),
);

const invitationIn = (route: ViewModels.Route) =>
  route._tag === "Invitation" ? route.token : null;

const decodeInvitation = Schema.decodeUnknownEffect(InvitationToken);

/**
 * Checks a token or a pasted invitation link, then opens the invitation page: the user sees the
 * Workspace, inviter and role there before joining.
 */
const invitationAccept = runner(
  Effect.fn("palette.invitation.accept")(function* (request: RunRequest) {
    const raw = yield* param("invitation", text)(request);
    const token = yield* decodeInvitation(tokenFrom(invitationIn)(raw));
    const store = yield* LocalStore;
    yield* store.online((c) => c.invitations.peek({ params: { token } }));
    return done({ navigate: href({ _tag: "Invitation", token }) });
  }),
);

/** Shows the registry record for the IČO as a toast (name, address). */
const registryLookup = runner(
  Effect.fn("palette.registry.lookup")(function* (request: RunRequest) {
    const value = yield* param("ico", ico)(request);
    const store = yield* LocalStore;
    const company = yield* store.online((c) =>
      c.registry.lookupCompany({ params: { ico: value } }),
    );
    const { street, postalCode, city } = company.address;
    return done({
      toast: `${company.name}, IČO ${company.ico}, ${street}, ${postalCode} ${city}`,
    });
  }),
);

const cliTokenIn = (route: ViewModels.Route) =>
  route._tag === "CliAuthorize" ? (route.token ?? null) : null;

/**
 * Checks the code, then opens the authorize page: approving picks a Workspace and the scopes to
 * grant, a security choice that stays on that page.
 */
const cliAuthorize = runner(
  Effect.fn("palette.cliAuth.authorize")(function* (request: RunRequest) {
    const code = yield* param("code", text)(request);
    const token = tokenFrom(cliTokenIn)(code);
    const store = yield* LocalStore;
    yield* store.online((c) => c.cliAuth.getSession({ params: { token } }));
    return done({ navigate: href({ _tag: "CliAuthorize", token }) });
  }),
);

const markAllRead = runner(
  Effect.fn("palette.notifications.markAllRead")(function* (request: RunRequest) {
    const store = yield* LocalStore;
    yield* store.online((c) => c.notifications.markAllRead());
    return done({ toast: toast(request.locale, "allRead"), refresh: true });
  }),
);

/**
 * Sends a test to every registered device (the palette has no device picker); one device's
 * failure does not hide another's delivery. With none registered it opens the notification
 * settings, where a device is added. The server may revoke a dead token, hence the refresh.
 */
const pushSendTest = runner(
  Effect.fn("palette.pushDevice.sendTest")(function* (request: RunRequest) {
    const store = yield* LocalStore;
    const { devices } = yield* store.online((c) => c.notifications.listPushDevices());
    if (Arr.isReadonlyArrayEmpty(devices)) {
      return done({
        toast: toast(request.locale, "noPushDevices"),
        navigate: href({ _tag: "Account", tab: "notifications" }),
      });
    }
    const results = yield* Effect.forEach(
      devices,
      (device) =>
        store
          .online((c) => c.notifications.testPushDevice({ params: { id: device.id } }))
          .pipe(
            Effect.matchEffect({
              onSuccess: (result) => Effect.succeed(result.sent),
              onFailure: (error) =>
                Effect.logWarning("Test push delivery failed", error).pipe(Effect.as(false)),
            }),
          ),
      { concurrency: 4 },
    );
    const sent = Arr.some(results, Fn.identity);
    return done({
      toast: toast(request.locale, sent ? "pushSent" : "pushNotDelivered"),
      refresh: true,
    });
  }),
);

export const ACCOUNT_RUNNERS = {
  "share.downloadPdf": sharePdf,
  "account.revokeOtherSessions": revokeOtherSessions,
  "passkey.add": passkeyAdd,
  "invitation.accept": invitationAccept,
  "registry.lookup": registryLookup,
  "cliAuth.authorize": cliAuthorize,
  "notifications.markAllRead": markAllRead,
  "pushDevice.sendTest": pushSendTest,
} satisfies Partial<Record<CommandId, Runner>>;
