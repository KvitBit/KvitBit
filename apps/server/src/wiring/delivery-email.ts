import { renderEmail } from "@kvitbit/adapters/templates/email";
import { type DeliveryEmailInput, DeliveryEmailRenderer, DocumentsModule } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { readDeliverySnapshot } from "../projections/documents";

const readIssuer = Schema.decodeUnknownEffect(DocumentsModule.DocumentRecord.fields.issuer);

const renderDocumentEmail = Effect.fn("renderDocumentEmail")(function* ({
  row,
  copy,
  amount,
  attachmentSize,
  daysOverdue,
}: DeliveryEmailInput) {
  const { view } = row;
  const snapshot = readDeliverySnapshot(view);
  const variableSymbol = snapshot?.variableSymbol ?? view.variableSymbol;
  const paymentQr = view.paymentQr?.format;
  const issuer = yield* readIssuer(view.issuer).pipe(Effect.orDie);
  const common = {
    workspace: { name: issuer.name },
    documentNumber: view.number ?? "",
    dueDate: row.dueOn,
    subject: copy.subject,
    shareUrl: copy.shareUrl,
    message: copy.body ?? undefined,
    variableSymbol,
    paymentQr,
    footer: row.replyTo === null ? {} : { replyTo: row.replyTo },
  };
  if (row.purpose === "reminder" && (view.kind === "invoice" || view.kind === "proforma")) {
    return renderEmail(
      {
        ...common,
        id: "E06",
        documentKind: view.kind,
        amountDue: amount,
        daysOverdue,
      },
      row.language,
    );
  }
  return renderEmail(
    {
      ...common,
      id: "E05",
      documentKind: view.kind,
      amount,
      attachment: { filename: row.attachment.filename, sizeBytes: attachmentSize },
    },
    row.language,
  );
});

export const DeliveryEmailRendererLive = Layer.succeed(DeliveryEmailRenderer, renderDocumentEmail);
