import * as Schema from "effect/Schema";
import type { E2EEnvironment } from "../env";
import { decodeJson } from "./decode";

const MailpitInfoSchema = Schema.Struct({
  Version: Schema.String,
  Messages: Schema.Number,
});

const MailpitSummarySchema = Schema.Struct({
  ID: Schema.String,
  Subject: Schema.String,
  Created: Schema.String,
  Attachments: Schema.Number,
});

const MailpitSearchResponseSchema = Schema.Struct({
  messages: Schema.optional(Schema.Array(MailpitSummarySchema)),
});

const MailpitAttachmentSchema = Schema.Struct({
  PartID: Schema.String,
  FileName: Schema.String,
  ContentType: Schema.String,
  Size: Schema.Number,
});

const MailpitDetailSchema = Schema.Struct({
  ID: Schema.String,
  Subject: Schema.String,
  Text: Schema.String,
  HTML: Schema.String,
  Attachments: Schema.Array(MailpitAttachmentSchema),
});

export type MailpitMessageSummary = typeof MailpitSummarySchema.Type;
export type MailpitMessageDetail = typeof MailpitDetailSchema.Type;

const urlPattern = /https?:\/\/[^\s"'<>)]+/g;
const ampPattern = /&amp;/g;

const authHeaders = (env: E2EEnvironment): Record<string, string> =>
  env.mailpitAuth === ""
    ? {}
    : { authorization: `Basic ${Buffer.from(env.mailpitAuth).toString("base64")}` };

export class MailpitClient {
  readonly #env: E2EEnvironment;

  constructor(env: E2EEnvironment) {
    this.#env = env;
  }

  async info(): Promise<typeof MailpitInfoSchema.Type> {
    const res = await fetch(`${this.#env.mailpitUrl}/api/v1/info`, {
      headers: authHeaders(this.#env),
    });
    if (!res.ok) throw new Error(`Mailpit /api/v1/info failed (${res.status})`);
    return decodeJson(res, MailpitInfoSchema);
  }

  async search(query: string): Promise<ReadonlyArray<MailpitMessageSummary>> {
    const res = await fetch(
      `${this.#env.mailpitUrl}/api/v1/search?query=${encodeURIComponent(query)}`,
      { headers: authHeaders(this.#env) },
    );
    if (!res.ok) throw new Error(`Mailpit search failed (${res.status})`);
    const body = await decodeJson(res, MailpitSearchResponseSchema);
    return body.messages ?? [];
  }

  async getMessage(id: string): Promise<MailpitMessageDetail> {
    const res = await fetch(`${this.#env.mailpitUrl}/api/v1/message/${encodeURIComponent(id)}`, {
      headers: authHeaders(this.#env),
    });
    if (!res.ok) throw new Error(`Mailpit getMessage(${id}) failed (${res.status})`);
    return decodeJson(res, MailpitDetailSchema);
  }

  async downloadAttachment(messageId: string, partId: string): Promise<Buffer> {
    const res = await fetch(
      `${this.#env.mailpitUrl}/api/v1/message/${encodeURIComponent(messageId)}/part/${encodeURIComponent(partId)}`,
      { headers: authHeaders(this.#env) },
    );
    if (!res.ok) throw new Error(`Mailpit attachment download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }

  waitForMessage(options: {
    readonly to: string;
    readonly subjectIncludes?: string;
    readonly afterMessageIds?: ReadonlySet<string>;
    readonly timeoutMs?: number;
  }): Promise<MailpitMessageDetail> {
    const timeoutMs = options.timeoutMs ?? 45_000;
    const deadline = Date.now() + timeoutMs;
    const seen = options.afterMessageIds ?? new Set<string>();

    const poll = async (): Promise<MailpitMessageDetail> => {
      const results = await this.search(`to:${options.to}`);
      for (const item of results) {
        if (seen.has(item.ID)) continue;
        if (
          options.subjectIncludes !== undefined &&
          !item.Subject.toLowerCase().includes(options.subjectIncludes.toLowerCase())
        ) {
          continue;
        }
        return this.getMessage(item.ID);
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for Mailpit message to ${options.to}` +
            (options.subjectIncludes !== undefined ? ` matching ${options.subjectIncludes}` : ""),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 750));
      return poll();
    };

    return poll();
  }
}

export const extractLinksFromEmail = (message: MailpitMessageDetail): ReadonlyArray<string> => {
  const combined = `${message.HTML}\n${message.Text}`;
  const matches = combined.match(urlPattern) ?? [];
  return [...new Set(matches.map((link) => link.replace(ampPattern, "&")))];
};

export const findEmailLink = (
  message: MailpitMessageDetail,
  predicate: (url: string) => boolean,
): string => {
  const found = extractLinksFromEmail(message).find(predicate);
  if (found === undefined) {
    throw new Error(`No matching link found in email "${message.Subject}"`);
  }
  return found;
};
