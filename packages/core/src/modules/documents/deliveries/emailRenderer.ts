import type { Money } from "@kvitbit/domain/contract";
import type { OutboundEmail } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { daysBetween, pragueDate } from "../../../engines/calendar";
import type { DeliveryRecord } from "./record";

interface ResolvedCopy {
  readonly subject: string;
  readonly body: string | null;
  readonly shareUrl?: string | undefined;
}

export interface DeliveryEmailInput {
  readonly row: DeliveryRecord;
  readonly copy: ResolvedCopy;
  readonly amount: Money;
  readonly attachmentSize: number;
  readonly daysOverdue: number;
}

type RenderedEmail = Pick<OutboundEmail, "subject" | "html" | "text">;

type RenderDeliveryEmail = (input: DeliveryEmailInput) => Effect.Effect<RenderedEmail>;

export const DeliveryEmailRenderer = Context.Reference<RenderDeliveryEmail>(
  "@kvitbit/core/deliveries/DeliveryEmailRenderer",
  {
    defaultValue:
      () =>
      ({ copy }) =>
        Effect.succeed(plainDeliveryEmail(copy)),
  },
);

const ESCAPE_HTML = new Map([
  ["&", "&#38;"],
  ["<", "&#60;"],
  [">", "&#62;"],
  ['"', "&#34;"],
  ["'", "&#39;"],
]);

const escapeHtml = (s: string) =>
  EffectArray.join(
    EffectArray.map(
      EffectArray.fromIterable(s),
      (character) => ESCAPE_HTML.get(character) ?? character,
    ),
    "",
  );

const PARAGRAPH_BREAK = /\n(?:[^\S\n]*\n)+/;

const emailBodyHtml = (text: string): string => {
  const multiline = Str.replace(/\r\n?/g, "\n")(escapeHtml(text));
  const paragraphs = Str.split(PARAGRAPH_BREAK)(multiline);
  return EffectArray.join(
    EffectArray.map(paragraphs, (paragraph) => `<p>${Str.replace(/\n/g, "<br>")(paragraph)}</p>`),
    "",
  );
};

export const plainDeliveryEmail = ({ subject, body }: ResolvedCopy): RenderedEmail => {
  const text = body ?? subject;
  return { subject, html: emailBodyHtml(text), text };
};

export const renderDeliveryEmail =
  (render: RenderDeliveryEmail) =>
  (row: DeliveryRecord, copy: ResolvedCopy, attachmentSize: number) => {
    const version = row.formatVersion ?? (row.emailAmount === undefined ? 1 : 2);
    if (version === 1 || row.emailAmount === undefined) {
      return Effect.succeed(plainDeliveryEmail(copy));
    }
    return render({
      row,
      copy,
      amount: row.emailAmount,
      attachmentSize,
      daysOverdue: Math.max(0, daysBetween(row.dueOn, pragueDate(Date.parse(row.createdAt)))),
    });
  };
