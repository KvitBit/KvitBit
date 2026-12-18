/** Workspace-scoped runners without a record subject: team, reports, registry contacts. */

import { ContactId, IsoDate, type UserId, type WorkspaceId } from "@kvitbit/domain/contract";
import { Api, Format } from "@kvitbit/ui-port";
import { type CommandId, copyLocale } from "@kvitbit/ui-port/commands";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import { startReportExport } from "../../report-export";
import { href } from "../../routing";
import { done, type Runner, type RunRequest } from "./contract";
import { toast } from "./copy";
import {
  currency,
  date,
  email,
  ico,
  idempotent,
  optional,
  param,
  requireWorkspace,
  role,
  runner,
} from "./support";

const decodeContactRef = Schema.decodeUnknownEffect(Schema.Struct({ id: ContactId }));

/** Creates (or refreshes) the contact from the registry and opens it. */
const contactFromIco = runner(
  Effect.fn("palette.contact.fromIco")(function* (request: RunRequest) {
    const value = yield* param("ico", ico)(request);
    const ws = yield* requireWorkspace(request);
    const store = yield* LocalStore;
    const contact = yield* store.online((c) =>
      c.contacts.fromIco({ params: { workspaceId: ws.id }, payload: { ico: value } }),
    );
    const { id } = yield* decodeContactRef(contact);
    return done({
      toast: toast(request.locale, "contactSaved"),
      navigate: href({ _tag: "Contact", ws: ws.slug, id, mode: "view" }),
      refresh: true,
    });
  }),
);

const memberInvite = runner(
  Effect.fn("palette.member.invite")(function* (request: RunRequest) {
    const address = yield* param("email", email)(request);
    const invitedAs = yield* param("role", role)(request);
    const ws = yield* requireWorkspace(request);
    const store = yield* LocalStore;
    yield* store.online((c) =>
      c.team.invite({
        params: { workspaceId: ws.id },
        headers: idempotent(request),
        payload: { email: address, role: invitedAs },
      }),
    );
    return done({ toast: toast(request.locale, "invited"), refresh: true });
  }),
);

/**
 * The Reports page finds a running export under `reportExportKey` (app/report-export.ts); this
 * builds the same key from the user id the palette has instead of the whole session.
 */
export const exportKey = ({
  userId,
  workspaceId,
}: {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}) => `kvitbit:report-export:${userId}:${workspaceId}`;

const dataExport = runner(
  Effect.fn("palette.report.dataExport")(function* (request: RunRequest) {
    const ws = yield* requireWorkspace(request);
    if (request.userId === null) return yield* Effect.fail(Api.UiError.unexpected(null));
    yield* startReportExport({
      workspaceId: ws.id,
      key: exportKey({ userId: request.userId, workspaceId: ws.id }),
    });
    return done({ toast: toast(request.locale, "exportStarted"), refresh: true });
  }),
);

const decimalText = (request: RunRequest, value: BigDecimal.BigDecimal) => {
  const text = BigDecimal.format(value);
  return copyLocale(request.locale) === "cs" ? Str.replace(".", ",")(text) : text;
};

/** Shows the CNB rate for the date (today when blank) as a toast. */
const fxRate = runner(
  Effect.fn("palette.report.fxRate")(function* (request: RunRequest) {
    const code = yield* param("currency", currency)(request);
    const picked = yield* param("date", optional(date))(request);
    const on = picked ?? (yield* Schema.decodeEffect(IsoDate)(request.today));
    const ws = yield* requireWorkspace(request);
    const store = yield* LocalStore;
    const rate = yield* store.online((c) =>
      c.reports.fxRate({ params: { workspaceId: ws.id, currency: code }, query: { on } }),
    );
    const fixing = Format.formatDate({ locale: request.locale, date: rate.fixingDate });
    const line = `${rate.quantity} ${rate.currency} = ${decimalText(request, rate.rate)} CZK`;
    return done({ toast: `${toast(request.locale, "fxRate")} ${fixing}: ${line}` });
  }),
);

/** Membership changed: the session reloads and the user lands on their home page. */
const workspaceLeave = runner(
  Effect.fn("palette.workspace.leave")(function* (request: RunRequest) {
    const ws = yield* requireWorkspace(request);
    const store = yield* LocalStore;
    yield* store.online((c) => c.team.leave({ params: { workspaceId: ws.id } }));
    return done({
      toast: toast(request.locale, "left"),
      navigate: href({ _tag: "Landing" }),
      session: true,
    });
  }),
);

export const WORKSPACE_RUNNERS = {
  "contact.fromIco": contactFromIco,
  "member.invite": memberInvite,
  "report.dataExport": dataExport,
  "report.fxRate": fxRate,
  "workspace.leave": workspaceLeave,
} satisfies Partial<Record<CommandId, Runner>>;
