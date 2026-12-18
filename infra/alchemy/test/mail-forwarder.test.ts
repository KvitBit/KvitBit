import { describe, expect, test } from "bun:test";
import net from "node:net";
import tls from "node:tls";
import { gunzipSync } from "node:zlib";
import {
  DnsLookupError,
  type DnsResolverService,
  type MxRecord,
  verifyDkim,
  verifySpf,
} from "@kvitbit/mail-forwarder/auth";
import { boundUtf8Body, signBankWebhookBody } from "@kvitbit/mail-forwarder/bankWebhook";
import { loadMailForwarderConfig } from "@kvitbit/mail-forwarder/config";
import {
  decodeQuotedPrintable,
  decodeRfc2047,
  extractAddress,
  parseEmail,
} from "@kvitbit/mail-forwarder/mime";
import {
  buildAlertArchivePrefix,
  buildArchiveObjectName,
  buildArchivePrefix,
  buildResendFallbackPayload,
  buildResendForwardPayload,
  computeDeliveryFingerprint,
  type InboundMessage,
  layerMailRelay,
  MailRelay,
} from "@kvitbit/mail-forwarder/relay";
import { MailForwarderLive } from "@kvitbit/mail-forwarder/server";
import {
  parseBankMailToken,
  parseEnvelopePath,
  startSmtpServer,
} from "@kvitbit/mail-forwarder/smtp";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { formatCloudDnsTxt, normalizeMxRrdata } from "../src/resources/dns";
import {
  buildMailForwarderStartupScript,
  bundleMailForwarderScript,
  MAIL_FORWARDER_BUN_IMAGE_DIGEST,
  MAIL_FORWARDER_BUN_IMAGE_REF,
  serializeMailForwarderConfig,
  sha256Prefixed,
} from "../src/resources/mail";
import { fixtureFileSystem, fixturePath, runCommand, systemPath } from "./process-fixture";

const { join } = fixturePath;

const decodeParsedReq = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      text: Schema.optionalKey(Schema.String),
      headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);
const decodeBigPayload = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      html: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
  ),
);

const encodeJsonValue = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Fn.flow(encodeJsonValue, Result.getOrThrow);

const inboundByHashPattern = /^inbound\/by-hash\/[a-f0-9]{32}\/\d+-abcdef123456\.eml$/;
const attachPattern = /^\d{3} /;
const matchPattern = /^sha256:[a-f0-9]{64}$/;
const catReconcileVarPattern =
  /cat <<'RECONCILE' > \/var\/lib\/kvitbit-mail\/reconcile-mail\.sh\n([\s\S]*?)\nRECONCILE/;

const mockHttpClientLayer = (
  handler: (request: HttpClientRequest.HttpClientRequest) => Response,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => HttpClientResponse.fromWeb(request, handler(request))),
    ),
  );

describe("Effect MailForwarderConfig", () => {
  test("loads normalized aliases, Redacted Resend key, and validates resend requirements", async () => {
    const ok = await Effect.runPromise(
      loadMailForwarderConfig.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                KVITBIT_MAIL_DOMAIN: "Kvitbit.com.",
                KVITBIT_MAIL_FORWARD_TO: "Filkalny@Gmail.com",
                KVITBIT_MAIL_ALIASES: "founder, ops, OPS",
                KVITBIT_MAIL_ARCHIVE_BUCKET: "kvitbit-prod-mail-archive-prod",
                KVITBIT_MAIL_RELAY_MODE: "resend",
                RESEND_API_KEY: "re_secret_value",
              },
            }),
          ),
        ),
      ),
    );
    expect(ok.domain).toBe("kvitbit.com");
    expect(ok.mxHost).toBe("mx.kvitbit.com");
    expect(ok.forwardTo).toBe("filkalny@gmail.com");
    expect(ok.forwardFrom).toBe("forwarder@kvitbit.com");
    expect(ok.aliases).toEqual(["founder", "ops"]);
    expect([...ok.allowedRecipients].sort(Order.String)).toEqual([
      "founder@kvitbit.com",
      "ops@kvitbit.com",
    ]);
    expect(Option.isSome(ok.resendApiKey)).toBe(true);
    if (Option.isSome(ok.resendApiKey)) {
      ok.resendApiKey.value.pipe(Redacted.value, expect).toBe("re_secret_value");
    }

    const missingKey = await Fn.pipe(
      Effect.flip(
        loadMailForwarderConfig.pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  KVITBIT_MAIL_DOMAIN: "kvitbit.com",
                  KVITBIT_MAIL_FORWARD_TO: "filkalny@gmail.com",
                  KVITBIT_MAIL_ALIASES: "ops",
                  KVITBIT_MAIL_ARCHIVE_BUCKET: "kvitbit-prod-mail-archive-prod",
                  KVITBIT_MAIL_RELAY_MODE: "resend",
                },
              }),
            ),
          ),
        ),
      ),
      Effect.runPromise,
    );
    expect(missingKey).toMatchObject({
      _tag: "InvalidMailForwarderConfig",
      field: "RESEND_API_KEY",
    });
  });
});

describe("MIME parser", () => {
  test("decodes RFC 2047 and raw RFC 6532 UTF-8 headers without corruption", () => {
    const encodedCzech = `=?UTF-8?B?${Buffer.from("Ověření áúčtu", "utf8").toString("base64")}?=`;
    expect(decodeRfc2047(encodedCzech)).toBe("Ověření áúčtu");
    expect(decodeRfc2047("=?UTF-8?Q?Verify_your_=E2=9C=85_account?=")).toBe(
      "Verify your ✅ account",
    );
    expect(extractAddress('"Resend Team" <no-reply@resend.com>')).toEqual({
      address: "no-reply@resend.com",
      displayName: "Resend Team",
    });
    expect(extractAddress("plain@example.org")).toEqual({
      address: "plain@example.org",
      displayName: undefined,
    });

    const utf8Raw = Arr.join(
      [
        "From: Jan Novák <jan@example.cz>",
        "To: ops@kvitbit.com",
        "Subject: Příliš žlutý kůň",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Úpěl ďábelské ódy.",
      ],
      "\r\n",
    );
    const parsedUtf8 = parseEmail(Buffer.from(utf8Raw, "utf8"));
    expect(parsedUtf8.subject).toBe("Příliš žlutý kůň");
    expect(parsedUtf8.fromDisplayName).toBe("Jan Novák");
    expect(parsedUtf8.fromAddress).toBe("jan@example.cz");
  });

  test("preserves independent interleaved plain and HTML sibling parts in multipart/mixed per RFC 2046 §5.1.3", () => {
    const raw = Arr.join(
      [
        "From: notes@example.com",
        "To: ops@kvitbit.com",
        "Subject: Multi-part notes",
        'Content-Type: multipart/mixed; boundary="mix-b"',
        "",
        "--mix-b",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "FIRST",
        "--mix-b",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p><b>SECOND</b></p>",
        "--mix-b",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "THIRD",
        "--mix-b--",
        "",
      ],
      "\r\n",
    );

    const parsed = parseEmail(Buffer.from(raw, "utf8"));
    expect(parsed.text).toBe("FIRST\n\nSECOND\n\nTHIRD");
    expect(parsed.html).toBeDefined();
    const html = parsed.html ?? "";
    expect(Option.getOrElse(Str.indexOf("FIRST")(html), () => -1)).toBeGreaterThanOrEqual(0);
    expect(Option.getOrElse(Str.indexOf("<b>SECOND</b>")(html), () => -1)).toBeGreaterThan(
      Option.getOrElse(Str.indexOf("FIRST")(html), () => -1),
    );
    expect(Option.getOrElse(Str.indexOf("THIRD")(html), () => -1)).toBeGreaterThan(
      Option.getOrElse(Str.indexOf("<b>SECOND</b>")(html), () => -1),
    );
  });

  test("preserves all children of multipart/mixed nested inside multipart/alternative per RFC 2046 §5.1.4", () => {
    const raw = Arr.join(
      [
        "From: notes@example.com",
        "To: ops@kvitbit.com",
        "Subject: Nested mixed in alternative",
        'Content-Type: multipart/alternative; boundary="alt-b"',
        "",
        "--alt-b",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Plain summary",
        "--alt-b",
        'Content-Type: multipart/mixed; boundary="mix-inner"',
        "",
        "--mix-inner",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>FIRST</p>",
        "--mix-inner",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>SECOND</p>",
        "--mix-inner--",
        "--alt-b--",
        "",
      ],
      "\r\n",
    );

    const parsed = parseEmail(Buffer.from(raw, "utf8"));
    expect(parsed.text).toBe("Plain summary");
    expect(parsed.html).toBe("<p>FIRST</p><hr><p>SECOND</p>");

    // Nested multipart/alternative inside multipart/alternative: later HTML sibling must
    // replace HTML without discarding the explicit plain-text body from the inner alternative.
    const nestedAltRaw = Arr.join(
      [
        "From: notes@example.com",
        "To: ops@kvitbit.com",
        "Subject: Nested alternative",
        'Content-Type: multipart/alternative; boundary="outer-alt"',
        "",
        "--outer-alt",
        'Content-Type: multipart/alternative; boundary="inner-alt"',
        "",
        "--inner-alt",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Plain version with reference 123",
        "--inner-alt",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>Inner HTML</p>",
        "--inner-alt--",
        "--outer-alt",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>Rich version</p>",
        "--outer-alt--",
        "",
      ],
      "\r\n",
    );
    const nestedAltParsed = parseEmail(Buffer.from(nestedAltRaw, "utf8"));
    expect(nestedAltParsed.text).toBe("Plain version with reference 123");
    expect(nestedAltParsed.html).toBe("<p>Rich version</p>");

    // Reverse nesting: outer plain text followed by nested HTML-only multipart/alternative
    // must keep the outer authored plain text instead of overwriting with stripped HTML.
    const reverseNestedAltRaw = Arr.join(
      [
        "From: notes@example.com",
        "To: ops@kvitbit.com",
        "Subject: Outer plain + inner HTML-only alternative",
        'Content-Type: multipart/alternative; boundary="outer-rev"',
        "",
        "--outer-rev",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Authored 123",
        "--outer-rev",
        'Content-Type: multipart/alternative; boundary="inner-html-only"',
        "",
        "--inner-html-only",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>Latest HTML</p>",
        "--inner-html-only--",
        "--outer-rev--",
        "",
      ],
      "\r\n",
    );
    const reverseNestedAltParsed = parseEmail(Buffer.from(reverseNestedAltRaw, "utf8"));
    expect(reverseNestedAltParsed.text).toBe("Authored 123");
    expect(reverseNestedAltParsed.html).toBe("<p>Latest HTML</p>");

    // Mixed child with HTML + plain footer must NOT overwrite an outer authored plain sibling.
    const mixedHtmlPlainChildRaw = Arr.join(
      [
        "From: orders@example.com",
        "To: ops@kvitbit.com",
        "Subject: Order ref",
        'Content-Type: multipart/alternative; boundary="outer-mix"',
        "",
        "--outer-mix",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Order reference 123",
        "--outer-mix",
        'Content-Type: multipart/mixed; boundary="inner-mix"',
        "",
        "--inner-mix",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>Order details</p>",
        "--inner-mix",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Footer",
        "--inner-mix--",
        "--outer-mix--",
        "",
      ],
      "\r\n",
    );
    const mixedHtmlPlainParsed = parseEmail(Buffer.from(mixedHtmlPlainChildRaw, "utf8"));
    expect(mixedHtmlPlainParsed.text).toBe("Order reference 123");
    expect(mixedHtmlPlainParsed.html).toContain("<p>Order details</p>");
    expect(mixedHtmlPlainParsed.html).toContain("Footer");

    // Alternative containing only a mixed child of two HTML parts must keep `\n\n` part boundary in text.
    const htmlOnlyMixedChildRaw = Arr.join(
      [
        "From: orders@example.com",
        "To: ops@kvitbit.com",
        "Subject: Two HTML parts",
        'Content-Type: multipart/alternative; boundary="outer-two"',
        "",
        "--outer-two",
        'Content-Type: multipart/mixed; boundary="inner-two"',
        "",
        "--inner-two",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>Order</p>",
        "--inner-two",
        'Content-Type: text/html; charset="utf-8"',
        "",
        "<p>123</p>",
        "--inner-two--",
        "--outer-two--",
        "",
      ],
      "\r\n",
    );
    const htmlOnlyMixedParsed = parseEmail(Buffer.from(htmlOnlyMixedChildRaw, "utf8"));
    expect(htmlOnlyMixedParsed.text).toBe("Order\n\n123");
    expect(htmlOnlyMixedParsed.html).toBe("<p>Order</p><hr><p>123</p>");
  });

  test("parses RFC 5322 trailing/inline comments, case-distinct local-part Reply-To, and UTF-8 Reply-To", () => {
    expect(extractAddress("Ana <ana@example.org> (Support)")).toEqual({
      address: "ana@example.org",
      displayName: "Ana",
    });
    expect(extractAddress("Ana <ana@example.org> (Support (EU))")).toEqual({
      address: "ana@example.org",
      displayName: "Ana",
    });
    expect(extractAddress("accounts(team)@example.org")).toEqual({
      address: "accounts@example.org",
      displayName: undefined,
    });

    const commentedRaw = Buffer.from(
      Arr.join(
        [
          "From: billing@example.org (Billing)",
          "Reply-To: accounts(team)@example.org",
          "To: ops@kvitbit.com",
          "Subject: Invoice question",
          'Content-Type: text/plain; charset="utf-8"',
          "",
          "Hello",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const commentedMsg: InboundMessage = {
      remoteIp: "203.0.113.10",
      tls: true,
      helo: "mail.example.org",
      mailFrom: "bounces@example.org",
      rcptTo: ["ops@kvitbit.com"],
      rawBytes: commentedRaw,
    };
    const commentedPayload = buildResendForwardPayload({
      message: commentedMsg,
      parsed: parseEmail(commentedRaw),
      deliveryFingerprint: computeDeliveryFingerprint(commentedMsg),
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(commentedPayload["reply_to"]).toBe("accounts@example.org");

    const caseDistinctRaw = Buffer.from(
      Arr.join(
        [
          "From: billing@example.org",
          "Reply-To: Billing@example.org",
          "To: ops@kvitbit.com",
          "Subject: Case sensitive local-part",
          'Content-Type: text/html; charset="utf-8"',
          "",
          "<p>Hi</p>",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const caseDistinctMsg: InboundMessage = {
      ...commentedMsg,
      rawBytes: caseDistinctRaw,
    };
    const caseDistinctPayload = buildResendForwardPayload({
      message: caseDistinctMsg,
      parsed: parseEmail(caseDistinctRaw),
      deliveryFingerprint: computeDeliveryFingerprint(caseDistinctMsg),
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(caseDistinctPayload["reply_to"]).toBe("Billing@example.org");
    expect(String(caseDistinctPayload["text"])).toContain("Original Reply-To: Billing@example.org");
    expect(String(caseDistinctPayload["html"])).toContain(
      "<strong>Reply-To:</strong> Billing@example.org",
    );

    const utf8ReplyRaw = Buffer.from(
      Arr.join(
        [
          "From: billing@example.org",
          "Reply-To: žan@example.net",
          "To: ops@kvitbit.com",
          "Subject: Dotaz",
          'Content-Type: text/html; charset="utf-8"',
          "",
          "<p>Dobrý den</p>",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const utf8ReplyMsg: InboundMessage = {
      remoteIp: "203.0.113.10",
      tls: true,
      helo: "mail.example.org",
      mailFrom: "billing@example.org",
      rcptTo: ["ops@kvitbit.com"],
      rawBytes: utf8ReplyRaw,
    };
    const utf8ReplyPayload = buildResendForwardPayload({
      message: utf8ReplyMsg,
      parsed: parseEmail(utf8ReplyRaw),
      deliveryFingerprint: computeDeliveryFingerprint(utf8ReplyMsg),
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(utf8ReplyPayload["reply_to"]).toBeUndefined();
    expect(String(utf8ReplyPayload["text"])).toContain("Original Reply-To: žan@example.net");
    expect(String(utf8ReplyPayload["html"])).toContain(
      "<strong>Reply-To:</strong> žan@example.net",
    );

    // Non-ASCII U+00A0 in local-part must not be stripped by ASCII WSP normalization:
    // keep verbatim UTF-8 address in body and omit ASCII-only reply_to.
    const nbspAddr = "billing\u00a0@example.org";
    expect(extractAddress(nbspAddr)).toEqual({
      address: nbspAddr,
      displayName: undefined,
    });
    const nbspRaw = Buffer.from(
      Arr.join(
        [
          `From: ${nbspAddr}`,
          "To: ops@kvitbit.com",
          "Subject: NBSP local part",
          'Content-Type: text/plain; charset="utf-8"',
          "",
          "Body",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const nbspMsg: InboundMessage = {
      ...commentedMsg,
      mailFrom: nbspAddr,
      rawBytes: nbspRaw,
    };
    const nbspPayload = buildResendForwardPayload({
      message: nbspMsg,
      parsed: parseEmail(nbspRaw),
      deliveryFingerprint: computeDeliveryFingerprint(nbspMsg),
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(nbspPayload["reply_to"]).toBeUndefined();
    expect(String(nbspPayload["text"])).toContain(`Original From: ${nbspAddr}`);

    // Leading U+00A0 in bare From, bare Reply-To, and folded Reply-To headers must never
    // be stripped by header parsing or folding: omit reply_to and preserve verbatim in text & HTML.
    const leadingNbspAddr = "\u00a0billing@example.org";
    const leadingNbspFromRaw = Buffer.from(
      Arr.join(
        [
          `From: ${leadingNbspAddr}`,
          "To: ops@kvitbit.com",
          "Subject: Leading NBSP From",
          'Content-Type: text/html; charset="utf-8"',
          "",
          "<p>Body</p>",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const leadingNbspFromMsg: InboundMessage = {
      ...commentedMsg,
      mailFrom: leadingNbspAddr,
      rawBytes: leadingNbspFromRaw,
    };
    const leadingNbspFromPayload = buildResendForwardPayload({
      message: leadingNbspFromMsg,
      parsed: parseEmail(leadingNbspFromRaw),
      deliveryFingerprint: computeDeliveryFingerprint(leadingNbspFromMsg),
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(leadingNbspFromPayload["reply_to"]).toBeUndefined();
    expect(String(leadingNbspFromPayload["text"])).toContain(`Original From: ${leadingNbspAddr}`);
    expect(String(leadingNbspFromPayload["text"])).toContain(
      `Original Reply-To: ${leadingNbspAddr}`,
    );
    expect(String(leadingNbspFromPayload["html"])).toContain(
      `<strong>From:</strong> ${leadingNbspAddr}`,
    );
    expect(String(leadingNbspFromPayload["html"])).toContain(
      `<strong>Reply-To:</strong> ${leadingNbspAddr}`,
    );

    for (const replyToHeaderLine of [
      `Reply-To: ${leadingNbspAddr}`,
      `Reply-To:\r\n ${leadingNbspAddr}`,
    ]) {
      const leadingNbspReplyRaw = Buffer.from(
        Arr.join(
          [
            "From: sender@example.org",
            replyToHeaderLine,
            "To: ops@kvitbit.com",
            "Subject: Leading NBSP Reply-To",
            'Content-Type: text/html; charset="utf-8"',
            "",
            "<p>Body</p>",
          ],
          "\r\n",
        ),
        "utf8",
      );
      const leadingNbspReplyMsg: InboundMessage = {
        ...commentedMsg,
        mailFrom: "sender@example.org",
        rawBytes: leadingNbspReplyRaw,
      };
      const leadingNbspReplyPayload = buildResendForwardPayload({
        message: leadingNbspReplyMsg,
        parsed: parseEmail(leadingNbspReplyRaw),
        deliveryFingerprint: computeDeliveryFingerprint(leadingNbspReplyMsg),
        archiveBucket: "kvitbit-prod-mail-archive-prod",
        forwardTo: "filkalny@gmail.com",
        forwardFrom: "forwarder@kvitbit.com",
        maxAttachmentBytes: 7 * 1024 * 1024,
      });
      expect(leadingNbspReplyPayload["reply_to"]).toBeUndefined();
      expect(String(leadingNbspReplyPayload["text"])).toContain(
        `Original Reply-To: ${leadingNbspAddr}`,
      );
      expect(String(leadingNbspReplyPayload["html"])).toContain(
        `<strong>Reply-To:</strong> ${leadingNbspAddr}`,
      );
    }
  });

  test("extracts full UTF-8 bare mailbox without ASCII substring truncation and omits non-ASCII reply_to", () => {
    expect(extractAddress("žan@example.net")).toEqual({
      address: "žan@example.net",
      displayName: undefined,
    });
    const raw = Buffer.from(
      Arr.join(
        [
          "From: žan@example.net",
          "To: ops@kvitbit.com",
          "Subject: Příliš žlutý",
          'Content-Type: text/plain; charset="utf-8"',
          "",
          "Ahoj",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const msg: InboundMessage = {
      remoteIp: "203.0.113.10",
      tls: true,
      helo: "mail.example.net",
      mailFrom: "žan@example.net",
      rcptTo: ["ops@kvitbit.com"],
      rawBytes: raw,
    };
    const parsed = parseEmail(raw);
    expect(parsed.fromAddress).toBe("žan@example.net");
    const payload = buildResendForwardPayload({
      message: msg,
      parsed,
      deliveryFingerprint: computeDeliveryFingerprint(msg),
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(payload["reply_to"]).toBeUndefined();
    expect(String(payload["text"])).toContain("Original From: žan@example.net");
  });

  test("decodes quoted-printable soft line breaks and parses multipart mixed + alternative + attachments", () => {
    const qp = decodeQuotedPrintable(Buffer.from("Hello =\r\nworld=21=0A", "latin1"));
    expect(Buffer.from(qp).toString("utf8")).toBe("Hello world!\n");

    const pdfBytes = Buffer.from("%PDF-1.4 sample invoice");
    const raw = Arr.join(
      [
        "From: =?UTF-8?B?RmFrdHVyYWNl?= <billing@vendor.cz>",
        "To: billing@kvitbit.com",
        "Reply-To: support@vendor.cz",
        "Subject: =?UTF-8?Q?Faktura_2026-001?=",
        "Date: Fri, 27 Nov 2026 12:00:00 +0000",
        "Message-ID: <msg-1@vendor.cz>",
        'Content-Type: multipart/mixed; boundary="outer-b"',
        "",
        "--outer-b",
        'Content-Type: multipart/alternative; boundary="inner-b"',
        "",
        "--inner-b",
        'Content-Type: text/plain; charset="utf-8"',
        "Content-Transfer-Encoding: quoted-printable",
        "",
        "Dobr=C3=BD den, zas=C3=ADl=C3=A1me fakturu.",
        "--inner-b",
        'Content-Type: text/html; charset="utf-8"',
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from("<p>Dobrý den, <b>faktura</b> v příloze.</p>", "utf8").toString("base64"),
        "--inner-b--",
        "--outer-b",
        'Content-Type: application/pdf; name="faktura.pdf"',
        'Content-Disposition: attachment; filename="faktura.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        pdfBytes.toString("base64"),
        "--outer-b--",
        "",
      ],
      "\r\n",
    );

    const parsed = parseEmail(Buffer.from(raw, "utf8"));
    expect(parsed.subject).toBe("Faktura 2026-001");
    expect(parsed.fromDisplayName).toBe("Fakturace");
    expect(parsed.fromAddress).toBe("billing@vendor.cz");
    expect(parsed.replyToAddress).toBe("support@vendor.cz");
    expect(Str.trim(parsed.text ?? "")).toBe("Dobrý den, zasíláme fakturu.");
    expect(parsed.html).toContain("<b>faktura</b>");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]).toMatchObject({
      filename: "faktura.pdf",
      contentType: "application/pdf",
      sizeBytes: pdfBytes.byteLength,
      contentBase64: pdfBytes.toString("base64"),
    });
  });
});

describe("Effect MailRelay (GCS archive + Resend HTTPS)", () => {
  const sampleMessage: InboundMessage = {
    remoteIp: "203.0.113.10",
    tls: true,
    helo: "mail.resend.com",
    mailFrom: "bounces@resend.com",
    rcptTo: ["ops@kvitbit.com"],
    rawBytes: Buffer.from(
      Arr.join(
        [
          `From: =?UTF-8?B?${Buffer.from("Resend\r\nBcc: evil@attacker.tld", "utf8").toString("base64")}?= <verify@resend.com>`,
          "To: ops@kvitbit.com",
          "Subject: Verify your Resend account",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "Click https://resend.com/verify?token=abc",
        ],
        "\r\n",
      ),
      "utf8",
    ),
  };

  test("builds hash-prefixed searchable GCS archive paths and sanitizes RFC 2047 CRLF injection", () => {
    const fp = computeDeliveryFingerprint(sampleMessage);
    const prefix = buildArchivePrefix(fp);
    const objectName = DateTime.makeUnsafe("2026-11-27T12:34:56.789Z").pipe(
      DateTime.toDateUtc,
      buildArchiveObjectName(fp, "abcdef123456"),
    );
    expect(objectName).toStartWith(prefix);
    expect(objectName).toMatch(inboundByHashPattern);

    const parsed = parseEmail(sampleMessage.rawBytes);
    const payload = buildResendForwardPayload({
      message: sampleMessage,
      parsed,
      deliveryFingerprint: fp,
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      maxAttachmentBytes: 7 * 1024 * 1024,
    });
    expect(payload["from"]).not.toContain("\r");
    expect(payload["from"]).not.toContain("\n");
    expect(payload["from"]).toContain("<forwarder@kvitbit.com>");
    expect(payload["to"]).toEqual(["filkalny@gmail.com"]);
    expect(payload["reply_to"]).toBe("verify@resend.com");
    expect(payload["subject"]).toBe("[ops] Verify your Resend account");
    expect(String(payload["text"])).toContain(`gs://kvitbit-prod-mail-archive-prod/${prefix}`);

    const fallback = buildResendFallbackPayload({
      message: sampleMessage,
      parsed,
      deliveryFingerprint: fp,
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      rejectionStatus: 422,
    });
    expect(String(fallback["text"])).toContain(`gs://kvitbit-prod-mail-archive-prod/${prefix}`);
  });

  test("reuses identical Idempotency-Key, archive prefix, and JSON payload across retries even when recipients are reordered", async () => {
    const resendRequests: Array<{ key: string | undefined; body: string }> = [];
    const uploadedNames: Array<string> = [];
    let attempt = 0;
    const msgOrderA: InboundMessage = {
      ...sampleMessage,
      rcptTo: ["ops@kvitbit.com", "founder@kvitbit.com"],
    };
    const msgOrderB: InboundMessage = {
      ...sampleMessage,
      rcptTo: ["founder@kvitbit.com", "ops@kvitbit.com"],
    };
    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (Str.includes("storage.googleapis.com")(request.url)) {
            const nameParam = new URL(request.url).searchParams.get("name");
            if (nameParam !== null && nameParam !== "") uploadedNames.push(nameParam);
            return new Response(encodeJson({ name: "ok" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          attempt += 1;
          const bodyStr =
            request.body._tag === "Uint8Array"
              ? Buffer.from(request.body.body).toString("utf8")
              : "";
          resendRequests.push({
            key: request.headers["idempotency-key"],
            body: bodyStr,
          });
          if (attempt === 1) {
            return new Response("upstream timeout", { status: 504 });
          }
          return new Response(encodeJson({ id: "email_deduped" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      ),
    );

    const { first, second } = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        const firstRes = yield* relay.handleMessage(msgOrderA);
        const secondRes = yield* relay.handleMessage(msgOrderB);
        return { first: firstRes, second: secondRes };
      }).pipe(Effect.provide(layer)),
    );

    expect(first.smtpCode).toBe(451);
    expect(second.smtpCode).toBe(250);
    expect(resendRequests).toHaveLength(2);
    expect(resendRequests[0]?.key).toBeDefined();
    expect(resendRequests[0]?.key).toBe(resendRequests[1]?.key);
    expect(resendRequests[0]?.body).toBe(resendRequests[1]?.body);
    // Both uniquely named GCS objects live under the exact searchable hash prefix referenced in the payload.
    const expectedPrefix = buildArchivePrefix(computeDeliveryFingerprint(msgOrderA));
    const expectedArchiveUri = `gs://kvitbit-prod-mail-archive-prod/${expectedPrefix}`;
    expect(uploadedNames).toHaveLength(2);
    expect(uploadedNames[0]).toStartWith(expectedPrefix);
    expect(uploadedNames[1]).toStartWith(expectedPrefix);
    expect(uploadedNames[0]).not.toBe(uploadedNames[1]);
    const parsedReq = decodeParsedReq(resendRequests[0]?.body ?? "{}").pipe(Result.getOrThrow);
    expect(parsedReq.headers?.["X-Kvitbit-Archive-Prefix"]).toBe(expectedArchiveUri);
    expect(parsedReq.text).toContain(expectedArchiveUri);

    // Also send the oversized-attachment HTML fixture through the mocked relay and verify the
    // captured Resend HTML banner, text, and header all match that upload's exact directory prefix.
    const htmlWithBigAttachment = Buffer.from(
      Arr.join(
        [
          "From: vendor@example.org",
          "To: ops@kvitbit.com",
          "Subject: Huge PDF",
          'Content-Type: multipart/mixed; boundary="big-b"',
          "",
          "--big-b",
          'Content-Type: text/html; charset="utf-8"',
          "",
          "<p>See attachment</p>",
          "--big-b",
          'Content-Type: application/pdf; name="huge.pdf"',
          'Content-Disposition: attachment; filename="huge.pdf"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.alloc(256, 65).toString("base64"),
          "--big-b--",
          "",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const bigMsg: InboundMessage = {
      ...sampleMessage,
      rawBytes: htmlWithBigAttachment,
    };
    let capturedBigUploadName = "";
    let capturedBigResendBody = "";
    const bigLayer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
      maxForwardedAttachmentBytes: 100,
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (Str.includes("storage.googleapis.com")(request.url)) {
            capturedBigUploadName = new URL(request.url).searchParams.get("name") ?? "";
            return new Response(encodeJson({ name: capturedBigUploadName }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          capturedBigResendBody =
            request.body._tag === "Uint8Array"
              ? Buffer.from(request.body.body).toString("utf8")
              : "";
          return new Response(encodeJson({ id: "email_big" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      ),
    );
    const bigRes = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        return yield* relay.handleMessage(bigMsg);
      }).pipe(Effect.provide(bigLayer)),
    );
    expect(bigRes.smtpCode).toBe(250);
    const uploadedDir = Str.slice(
      0,
      Option.getOrElse(Str.lastIndexOf("/")(capturedBigUploadName), () => -1) + 1,
    )(capturedBigUploadName);
    const bigExpectedUri = `gs://kvitbit-prod-mail-archive-prod/${uploadedDir}`;
    const bigPayload = decodeBigPayload(capturedBigResendBody).pipe(Result.getOrThrow);
    expect(bigPayload.html).toContain(bigExpectedUri);
    expect(bigPayload.text).toContain(
      `Omitted large attachment(s): huge.pdf (256 bytes) (see ${bigExpectedUri})`,
    );
    expect(bigPayload.headers?.["X-Kvitbit-Archive-Prefix"]).toBe(bigExpectedUri);
  });

  test("archives to GCS and returns 250 without calling Resend in archive-only mode", async () => {
    const urls: Array<string> = [];
    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "archive-only",
      resendApiKey: Option.none(),
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          urls.push(request.url);
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(encodeJson({ name: "inbound/test.eml" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      ),
    );

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        return yield* relay.handleMessage(sampleMessage);
      }).pipe(Effect.provide(layer)),
    );
    expect(result.smtpCode).toBe(250);
    expect(result.archivePath).toStartWith("gs://kvitbit-prod-mail-archive-prod/inbound/");
    expect(Arr.some(urls, (u) => Str.includes("api.resend.com")(u))).toBe(false);
    expect(
      Arr.some(urls, (u) => Str.includes("storage.googleapis.com/upload/storage/v1/b/")(u)),
    ).toBe(true);
  });

  test("returns 451 when GCS archival fails (never acknowledges unarchived mail)", async () => {
    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response("boom", { status: 503 });
        }),
      ),
    );

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        return yield* relay.handleMessage(sampleMessage);
      }).pipe(Effect.provide(layer)),
    );
    expect(result.smtpCode).toBe(451);
  });

  test("forwards via Resend HTTPS API, retries via 451 on 429, and sends fallback notice on 422", async () => {
    let resendStatus = 200;
    let resendCalls = 0;
    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (Str.includes("storage.googleapis.com")(request.url)) {
            return new Response(encodeJson({ name: "ok" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          resendCalls += 1;
          if (resendStatus === 422 && resendCalls === 1) {
            return new Response(encodeJson({ message: "invalid attachment" }), { status: 422 });
          }
          if (resendStatus === 429) {
            return new Response("rate limited", { status: 429 });
          }
          return new Response(encodeJson({ id: "email_123" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      ),
    );

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        const ok = yield* relay.handleMessage(sampleMessage);
        resendStatus = 429;
        const throttled = yield* relay.handleMessage(sampleMessage);
        resendStatus = 422;
        resendCalls = 0;
        const fallback = yield* relay.handleMessage(sampleMessage);
        return { ok, throttled, fallback, fallbackCalls: resendCalls };
      }).pipe(Effect.provide(layer)),
    );

    expect(outcome.ok.smtpCode).toBe(250);
    expect(outcome.ok.resendId).toBe("email_123");
    expect(outcome.throttled.smtpCode).toBe(451);
    expect(outcome.fallback.smtpCode).toBe(250);
    expect(outcome.fallbackCalls).toBe(2);
  });

  test("mirrors raw .eml under inbound/alerts/by-hash/ only for alerts@<domain> and fails with 451 if alert archival fails", async () => {
    const alertMsg: InboundMessage = {
      ...sampleMessage,
      rcptTo: ["alerts@kvitbit.com"],
    };
    const uploadedNames: Array<string> = [];
    const rejectedUploads = new Set<string>();
    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (Str.includes("storage.googleapis.com")(request.url)) {
            const name = new URL(request.url).searchParams.get("name") ?? "";
            if (rejectedUploads.has("alerts") && Str.startsWith("inbound/alerts/")(name)) {
              return new Response("alert upload failed", { status: 503 });
            }
            uploadedNames.push(name);
            return new Response(encodeJson({ name }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(encodeJson({ id: "email_alert" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      ),
    );

    const ok = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        return yield* relay.handleMessage(alertMsg);
      }).pipe(Effect.provide(layer)),
    );
    expect(ok.smtpCode).toBe(250);
    const expectedHashPrefix = buildArchivePrefix(computeDeliveryFingerprint(alertMsg));
    const expectedAlertPrefix = buildAlertArchivePrefix(computeDeliveryFingerprint(alertMsg));
    expect(uploadedNames).toHaveLength(2);
    expect(uploadedNames[0]).toStartWith(expectedHashPrefix);
    expect(uploadedNames[1]).toStartWith(expectedAlertPrefix);

    rejectedUploads.add("alerts");
    const failed = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        return yield* relay.handleMessage(alertMsg);
      }).pipe(Effect.provide(layer)),
    );
    expect(failed.smtpCode).toBe(451);
  });
});

describe("Effect SMTP server (RFC 5321 + RFC 6531 SMTPUTF8 + STARTTLS)", () => {
  test("parses envelope paths including empty bounce, SMTPUTF8 international sender, SIZE, and bare Postmaster", () => {
    expect(parseEnvelopePath("<>", true)).toEqual({ address: "" });
    expect(parseEnvelopePath("<>", false)).toBeUndefined();
    expect(parseEnvelopePath("<OPS@Kvitbit.com> SIZE=4096 BODY=8BITMIME", false)).toEqual({
      address: "ops@kvitbit.com",
      sizeParam: 4096,
    });
    expect(parseEnvelopePath("<žan@example.net> SMTPUTF8", true)).toEqual({
      address: "žan@example.net",
    });
    expect(parseEnvelopePath("<\u00a0billing@example.org> SMTPUTF8", true)).toEqual({
      address: "\u00a0billing@example.org",
    });
    expect(parseEnvelopePath("<user@bücher.de>", true)).toEqual({
      address: "user@bücher.de",
    });
    expect(parseEnvelopePath("<Postmaster>", false, "kvitbit.com")).toEqual({
      address: "postmaster@kvitbit.com",
    });
    expect(parseEnvelopePath("<bad addr@example.net>", true)).toBeUndefined();
    expect(parseEnvelopePath("<test@example_.com>", true)).toBeUndefined();
    expect(parseEnvelopePath("<test@exam,ple.com>", true)).toBeUndefined();
    expect(parseEnvelopePath("<test@%65xample.org>", true)).toBeUndefined();
    expect(parseEnvelopePath("<test@example.org/path>", true)).toBeUndefined();
    expect(parseEnvelopePath("<test@192.0.2.1>", true)).toBeUndefined();
    // 60 'é' characters encode to a 66-octet punycode A-label (> 63-octet DNS limit per RFC 5890).
    expect(parseEnvelopePath(`<test@${Str.repeat(60)("é")}.com>`, true)).toBeUndefined();
  });

  const runSmtpSession = (
    port: number,
    steps: ReadonlyArray<{ readonly send?: string; readonly upgradeTls?: boolean }>,
  ): Effect.Effect<Array<string>, Error> =>
    Effect.callback((resume) => {
      const replies: Array<string> = [];
      let sock: net.Socket | tls.TLSSocket = net.connect(port, "127.0.0.1");
      let stepIdx = 0;
      let buf = "";

      const advance = () => {
        if (stepIdx >= steps.length) {
          sock.end();
          resume(Effect.succeed(replies));
          return;
        }
        const step = steps[stepIdx];
        stepIdx += 1;
        if (!(step !== undefined)) {
          sock.end();
          resume(Effect.succeed(replies));
          return;
        }
        if (step.upgradeTls === true) {
          const prev = sock;
          prev.removeAllListeners("data");
          const secure = tls.connect({ socket: prev, rejectUnauthorized: false }, () => {
            sock = secure;
            attach(secure);
            advance();
          });
          secure.on("error", (err: Error) => resume(Effect.fail(err)));
          return;
        }
        if (step.send !== undefined) {
          sock.write(step.send);
        }
      };

      const attach = (target: net.Socket | tls.TLSSocket) => {
        target.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = Str.split(buf, "\r\n");
          buf = lines.pop() ?? "";
          let completeReply = false;
          for (const line of lines) {
            if (!(line !== "")) continue;
            replies.push(line);
            if (attachPattern.test(line)) {
              completeReply = true;
            }
          }
          if (completeReply) {
            advance();
          }
        });
        target.on("error", (err: Error) => resume(Effect.fail(err)));
      };

      attach(sock);
    });

  test("returns a temporary SMTP failure when the relay callback throws synchronously", async () => {
    const replies = await Effect.gen(function* () {
      const { port } = yield* startSmtpServer({
        host: "127.0.0.1",
        port: 0,
        domain: "kvitbit.com",
        mxHost: "mx.kvitbit.com",
        allowedRecipients: new Set(["ops@kvitbit.com"]),
        onMessage: () => {
          throw new Error("Synchronous relay failure");
        },
      });
      return yield* runSmtpSession(port, [
        { send: "EHLO sender.example.com\r\n" },
        { send: "MAIL FROM:<sender@example.com>\r\n" },
        { send: "RCPT TO:<ops@kvitbit.com>\r\n" },
        { send: "DATA\r\n" },
        { send: "Subject: Relay failure\r\n\r\nBody\r\n.\r\n" },
        { send: "QUIT\r\n" },
      ]);
    }).pipe(Effect.scoped, Effect.runPromise);
    expect(replies).toContain("451 4.3.0 Temporary local error");
  });

  test("enforces allowlist, bare Postmaster, SMTPUTF8, strict both-sides CRLF DATA termination, size cap, and STARTTLS", async () => {
    const certDir = await Effect.runPromise(
      fixtureFileSystem.makeTempDirectory({ prefix: "kvitbit-smtp-tls-" }),
    );
    try {
      const certificate = await runCommand({
        command: [
          "openssl",
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-keyout",
          `${certDir}/key.pem`,
          "-out",
          `${certDir}/cert.pem`,
          "-days",
          "1",
          "-nodes",
          "-subj",
          "/CN=mx.kvitbit.com",
        ],
      });
      if (certificate.exitCode !== 0) throw new Error(certificate.stderr);
      const tlsCert = Buffer.from(
        await Effect.runPromise(fixtureFileSystem.readFile(`${certDir}/cert.pem`)),
      );
      const tlsKey = Buffer.from(
        await Effect.runPromise(fixtureFileSystem.readFile(`${certDir}/key.pem`)),
      );

      const received: Array<InboundMessage> = [];
      const replies = await Fn.pipe(
        Effect.scoped(
          Effect.gen(function* () {
            const bound = yield* startSmtpServer({
              host: "127.0.0.1",
              port: 0,
              domain: "kvitbit.com",
              mxHost: "mx.kvitbit.com",
              allowedRecipients: new Set([
                "ops@kvitbit.com",
                "founder@kvitbit.com",
                "postmaster@kvitbit.com",
              ]),
              tlsCert,
              tlsKey,
              maxMessageBytes: 2048,
              onMessage: (msg) =>
                Effect.sync(() => {
                  received.push(msg);
                  return { smtpCode: 250 as const, smtpMessage: "2.0.0 OK" };
                }),
            });

            return yield* runSmtpSession(bound.port, [
              { send: "EHLO sender.example.com\r\n" },
              { send: "STARTTLS\r\n" },
              { upgradeTls: true },
              { send: "EHLO sender.example.com\r\n" },
              { send: "MAIL FROM:<žan@example.net> SIZE=99999\r\n" },
              { send: "MAIL FROM:<žan@example.net> SIZE=200 SMTPUTF8\r\n" },
              { send: "RCPT TO:<unknown@kvitbit.com>\r\n" },
              { send: "RCPT TO:<OPS@kvitbit.com>\r\n" },
              { send: "RCPT TO:<Postmaster>\r\n" },
              { send: "DATA\r\n" },
              {
                // Verify BOTH smuggling variants fail to terminate DATA:
                // 1) bare LF after dot (`\r\n.\n`)
                // 2) bare LF before dot (`\n.\r\n`)
                send: "Subject: Příliš žlutý\r\n\r\n..leading dot\r\nsmuggle1\r\n.\nsmuggle2\n.\r\nstill body\r\n.\r\n",
              },
              { send: "QUIT\r\n" },
            ]);
          }),
        ),
        Effect.runPromise,
      );

      expect(replies[0]).toBe("220 mx.kvitbit.com ESMTP Kvitbit");
      expect(replies).toContain("250 STARTTLS");
      expect(replies).toContain("220 2.0.0 Ready to start TLS");
      expect(replies).toContain("552 5.3.4 Message size exceeds fixed maximum message size");
      expect(replies).toContain("550 5.1.1 User unknown");
      expect(replies).toContain("250 2.1.5 OK");
      expect(replies).toContain("250 2.0.0 OK");

      expect(received).toHaveLength(1);
      const firstMsg = received[0];
      if (!(firstMsg !== undefined)) throw new Error("expected received message");
      expect(firstMsg.tls).toBe(true);
      expect(firstMsg.mailFrom).toBe("žan@example.net");
      expect(firstMsg.rcptTo).toEqual(["ops@kvitbit.com", "postmaster@kvitbit.com"]);
      const parsed = parseEmail(firstMsg.rawBytes);
      expect(parsed.subject).toBe("Příliš žlutý");
      expect(parsed.text).toContain(".leading dot");
      expect(parsed.text).toContain("smuggle1");
      expect(parsed.text).toContain("smuggle2");
      expect(parsed.text).toContain("still body");
    } finally {
      await Effect.runPromise(fixtureFileSystem.remove(certDir, { recursive: true, force: true }));
    }
  });
});

describe("Effect mail forwarder bundling, cold-pull reconciler, & Cloud DNS helpers", () => {
  test("bundles and compresses mail-forwarder deterministically within GCE 256 KB metadata limit", async () => {
    const first = await Effect.runPromise(bundleMailForwarderScript);
    const second = await Effect.runPromise(bundleMailForwarderScript);
    expect(first.sha).toBe(second.sha);
    expect(first.scriptB64Gz).toBe(second.scriptB64Gz);
    expect(first.sha).toMatch(matchPattern);
    expect(first.scriptB64Gz.length).toBeLessThan(200 * 1024);
    const decompressed = gunzipSync(Buffer.from(first.scriptB64Gz, "base64")).toString("utf8");
    expect(sha256Prefixed(decompressed)).toBe(first.sha);
    expect(MAIL_FORWARDER_BUN_IMAGE_REF).toBe(`oven/bun@${MAIL_FORWARDER_BUN_IMAGE_DIGEST}`);
  });

  test("generated reconcile-mail.sh cold-pulls image with Docker 29 RepoDigests normalization, decompresses script, and publishes active target", async () => {
    const bundle = await Effect.runPromise(bundleMailForwarderScript);
    const startup = buildMailForwarderStartupScript();
    const match = Option.getOrNull(Str.match(catReconcileVarPattern)(startup));
    if (!(match?.[1] !== undefined && match?.[1] !== ""))
      throw new Error("Failed to extract reconcile-mail.sh from startup script");
    const reconcileScript = match[1];

    const runtimeCfg = serializeMailForwarderConfig({
      version: 1,
      projectId: "kvitbit-prod",
      mxHost: "mx.kvitbit.com",
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      aliases: ["founder", "ops"],
      archiveBucket: "kvitbit-prod-mail-archive-prod",
      relayMode: "archive-only",
      smtpPort: 2525,
      healthPort: 8081,
      resendSecretId: undefined,
    });
    const runtimeCfgSha = sha256Prefixed(runtimeCfg);
    const imageId = `sha256:${Str.repeat(64)("c")}`;

    const sandbox = await Effect.runPromise(
      fixtureFileSystem.makeTempDirectory({ prefix: "kvitbit-mail-reconcile-" }),
    );
    try {
      const binDir = join(sandbox, "bin");
      const metaDir = join(sandbox, "meta");
      const stateDir = join(sandbox, "state");
      const runDir = join(sandbox, "run");
      const guestAttrPath = join(sandbox, "guest-attr.txt");
      const pulledMarker = join(sandbox, "pulled");
      const runningMarker = join(sandbox, "running");

      for (const dir of [binDir, metaDir, stateDir, runDir]) {
        await Effect.runPromise(fixtureFileSystem.makeDirectory(dir, { recursive: true }));
      }
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(join(sandbox, "reconcile-mail.sh"), reconcileScript, {
          mode: 0o700,
        }),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(
          join(metaDir, "kvitbit-mail-image-digest"),
          MAIL_FORWARDER_BUN_IMAGE_DIGEST,
        ),
      );
      // Test with docker.io/ prefix in metadata while Docker 29 RepoDigests returns short `oven/bun@sha256:...`
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(
          join(metaDir, "kvitbit-mail-image-ref"),
          `docker.io/oven/bun@${MAIL_FORWARDER_BUN_IMAGE_DIGEST}`,
        ),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(join(metaDir, "kvitbit-mail-config"), runtimeCfg),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(join(metaDir, "kvitbit-mail-config-sha"), runtimeCfgSha),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(
          join(metaDir, "kvitbit-mail-script-b64gz"),
          bundle.scriptB64Gz,
        ),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(join(metaDir, "kvitbit-mail-script-sha"), bundle.sha),
      );

      // Stub curl for GCE metadata, guest-attributes, and localhost /healthz
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(
          join(binDir, "curl"),
          `#!/bin/bash
set -euo pipefail
url=""
method="GET"
data=""
dump_header=""
for arg in "$@"; do
  case "$arg" in
    http://*|https://*) url="$arg" ;;
  esac
done
prev=""
for arg in "$@"; do
  if [ "$prev" = "-X" ]; then method="$arg"; fi
  if [ "$prev" = "--data" ]; then data="$arg"; fi
  if [ "$prev" = "--dump-header" ]; then dump_header="$arg"; fi
  prev="$arg"
done
if [[ "$url" == *"/instance/attributes/?recursive=true" ]]; then
  printf 'HTTP/1.1 200 OK\\r\\nETag: etag-1\\r\\n\\r\\n'
  exit 0
fi
if [[ "$url" == *"/instance/attributes/"* ]]; then
  key="\${url##*/}"
  cat "${metaDir}/$key"
  exit 0
fi
if [[ "$url" == *"/instance/guest-attributes/kvitbit/mail-active-target" ]] && [ "$method" = "PUT" ]; then
  printf '%s' "$data" > "${guestAttrPath}"
  exit 0
fi
if [[ "$url" == "http://127.0.0.1:8081/healthz" ]]; then
  [ -f "${runningMarker}" ] || exit 7
  printf '{"status":"ok"}'
  exit 0
fi
exit 1
`,
          { mode: 0o755 },
        ),
      );

      // Stub docker simulating Docker 29 returning short `oven/bun@sha256:...` in RepoDigests
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(
          join(binDir, "docker"),
          `#!/bin/bash
set -euo pipefail
if [ "$1" = "pull" ]; then
  touch "${pulledMarker}"
  exit 0
fi
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  [ -f "${pulledMarker}" ] || exit 1
  printf '%s\\n%s\\n' "${imageId}" "oven/bun@${MAIL_FORWARDER_BUN_IMAGE_DIGEST}"
  exit 0
fi
if [ "$1" = "inspect" ]; then
  [ -f "${runningMarker}" ] || exit 1
  printf 'true|%s|%s|%s|%s\\n' "${imageId}" "${MAIL_FORWARDER_BUN_IMAGE_DIGEST}" "${runtimeCfgSha}" "${bundle.sha}"
  exit 0
fi
exit 1
`,
          { mode: 0o755 },
        ),
      );

      await Effect.runPromise(
        fixtureFileSystem.writeFileString(
          join(binDir, "systemctl"),
          `#!/bin/bash
if [ "$1" = "start" ]; then touch "${runningMarker}"; fi
if [ "$1" = "stop" ]; then rm -f "${runningMarker}"; fi
exit 0
`,
          { mode: 0o755 },
        ),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(join(binDir, "iptables"), "#!/bin/bash\nexit 0\n", {
          mode: 0o755,
        }),
      );
      await Effect.runPromise(
        fixtureFileSystem.writeFileString(join(binDir, "chown"), "#!/bin/bash\nexit 0\n", {
          mode: 0o755,
        }),
      );

      const result = await runCommand({
        command: ["bash", join(sandbox, "reconcile-mail.sh")],
        env: {
          PATH: `${binDir}:${systemPath}`,
          KVITBIT_MAIL_STATE_DIR: stateDir,
          KVITBIT_MAIL_RUN_DIR: runDir,
        },
      });

      if (result.exitCode !== 0) {
        throw new Error(
          `reconcile-mail.sh failed (${result.exitCode}): ${result.stderr.toString()}`,
        );
      }
      expect(await Effect.runPromise(fixtureFileSystem.readFileString(guestAttrPath))).toBe(
        `${MAIL_FORWARDER_BUN_IMAGE_DIGEST}|${runtimeCfgSha}|${bundle.sha}`,
      );
      const installedScript = await Effect.runPromise(
        fixtureFileSystem.readFileString(join(stateDir, "mail-forwarder.mjs")),
      );
      expect(sha256Prefixed(installedScript)).toBe(bundle.sha);
      const envContent = await Effect.runPromise(
        fixtureFileSystem.readFileString(join(runDir, "mail.env")),
      );
      expect(envContent).toContain("KVITBIT_MAIL_DOMAIN=kvitbit.com");
      expect(envContent).toContain("KVITBIT_MAIL_ALIASES=founder,ops");
      expect(envContent).toContain("KVITBIT_MAIL_RELAY_MODE=archive-only");
    } finally {
      await Effect.runPromise(fixtureFileSystem.remove(sandbox, { recursive: true, force: true }));
    }
  });

  test("formats long Cloud DNS TXT records (>255 bytes DKIM) and normalizes MX records", () => {
    expect(formatCloudDnsTxt("v=DMARC1; p=quarantine")).toBe('"v=DMARC1; p=quarantine"');
    const longDkim = `v=DKIM1; k=rsa; p=${Str.repeat(380)("A")}`;
    const formatted = formatCloudDnsTxt(longDkim);
    const chunks = Option.getOrNull(Str.match(/"[^"]*"/g)(formatted)) ?? [];
    expect(chunks.length).toBe(2);
    expect((chunks[0]?.length ?? 0) - 2).toBeLessThanOrEqual(255);
    expect((chunks[1]?.length ?? 0) - 2).toBeLessThanOrEqual(255);
    expect(
      Arr.join(
        Arr.map(chunks, (c) => Str.slice(1, -1)(c)),
        "",
      ),
    ).toBe(longDkim);

    expect(normalizeMxRrdata("10 feedback-smtp.eu-west-1.amazonses.com")).toBe(
      "10 feedback-smtp.eu-west-1.amazonses.com.",
    );
    expect(normalizeMxRrdata("10 feedback-smtp.eu-west-1.amazonses.com.")).toBe(
      "10 feedback-smtp.eu-west-1.amazonses.com.",
    );
  });
});

interface MockDnsZone {
  readonly txt?: Record<string, ReadonlyArray<ReadonlyArray<string>> | "temperror">;
  readonly a?: Record<string, ReadonlyArray<string> | "temperror">;
  readonly aaaa?: Record<string, ReadonlyArray<string> | "temperror">;
  readonly mx?: Record<string, ReadonlyArray<MxRecord> | "temperror">;
}

const makeMockDns = (zone: MockDnsZone): DnsResolverService => {
  const lookup = <A>(
    table: Record<string, A | "temperror"> | undefined,
    domain: string,
  ): Effect.Effect<A, DnsLookupError> => {
    const key = Str.toLowerCase(domain);
    const val = table?.[key];
    if (val === undefined) {
      return Effect.fail(DnsLookupError.make({ kind: "notfound", reason: `NXDOMAIN ${key}` }));
    }
    if (val === "temperror") {
      return Effect.fail(DnsLookupError.make({ kind: "temperror", reason: `SERVFAIL ${key}` }));
    }
    return Effect.succeed(val);
  };
  return {
    resolveTxt: (domain) => lookup(zone.txt, domain),
    resolve4: (domain) => lookup(zone.a, domain),
    resolve6: (domain) => lookup(zone.aaaa, domain),
    resolveMx: (domain) => lookup(zone.mx, domain),
  };
};

const canonHeaderRelaxedForTest = (rawHeader: string): string => {
  const colonIdx = Option.getOrElse(Str.indexOf(":")(rawHeader), () => -1);
  const name = Str.toLowerCase(Str.replace(/[ \t]+$/g, "")(Str.slice(0, colonIdx)(rawHeader)));
  const rawVal = Str.slice(colonIdx + 1)(rawHeader);
  const unfolded = Str.replace(/\r\n([ \t])/g, "$1")(rawVal);
  const collapsed = Str.replace(/[ \t]+/g, " ")(unfolded);
  const trimmed = Str.replace(/^[ \t]+|[ \t]+$/g, "")(collapsed);
  return `${name}:${trimmed}`;
};

const canonBodyForTest = (body: string, mode: "simple" | "relaxed"): Uint8Array<ArrayBuffer> => {
  if (mode === "simple") {
    let trimmed = body;
    while (Str.endsWith("\r\n")(trimmed)) {
      trimmed = Str.slice(0, -2)(trimmed);
    }
    return new Uint8Array(Buffer.from(`${trimmed}\r\n`, "latin1"));
  }
  const lines = Arr.map(Str.split(body, "\r\n"), (line) =>
    Str.replace(/[ \t]+/g, " ")(Str.replace(/[ \t]+$/g, "")(line)),
  );
  while (lines.length > 0 && lines.at(-1) === "") {
    lines.pop();
  }
  const joined = lines.length === 0 ? "" : `${Arr.join(lines, "\r\n")}\r\n`;
  return new Uint8Array(Buffer.from(joined, "latin1"));
};

const signDkimMessage = async (params: {
  readonly headers: ReadonlyArray<string>;
  readonly body: string;
  readonly domain: string;
  readonly selector: string;
  readonly algorithm: "rsa-sha256" | "ed25519-sha256";
  readonly privateKey: CryptoKey;
  readonly headerCanon: "simple" | "relaxed";
  readonly bodyCanon: "simple" | "relaxed";
  readonly signedHeaders: ReadonlyArray<string>;
  readonly extraTags?: string;
}): Promise<Uint8Array> => {
  const canonBody = canonBodyForTest(params.body, params.bodyCanon);
  const bhBytes = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", canonBody));
  const bh = Buffer.from(bhBytes).toString("base64");
  const extra = params.extraTags !== undefined ? ` ${params.extraTags}` : "";
  const dkimHeaderPrefix =
    `DKIM-Signature: v=1; a=${params.algorithm}; c=${params.headerCanon}/${params.bodyCanon}; ` +
    `d=${params.domain}; s=${params.selector}; h=${Arr.join(params.signedHeaders, ":")};` +
    `${extra} bh=${bh}; b=`;

  const byName = new Map<string, Array<string>>();
  for (const h of params.headers) {
    const colon = Option.getOrElse(Str.indexOf(":")(h), () => -1);
    const key = Str.toLowerCase(Str.trim(Str.slice(0, colon)(h)));
    const list = byName.get(key) ?? [];
    list.push(h);
    byName.set(key, list);
  }
  const canonHeader = (h: string) =>
    params.headerCanon === "relaxed" ? canonHeaderRelaxedForTest(h) : h;
  const inputParts: Array<string> = [];
  for (const field of params.signedHeaders) {
    const picked = byName.get(Str.toLowerCase(field))?.pop();
    if (picked !== undefined) {
      inputParts.push(`${canonHeader(picked)}\r\n`);
    }
  }
  inputParts.push(canonHeader(dkimHeaderPrefix));
  const signingInput = new Uint8Array(Buffer.from(Arr.join(inputParts, ""), "latin1"));

  const sigBuf =
    params.algorithm === "rsa-sha256"
      ? await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", params.privateKey, signingInput)
      : await globalThis.crypto.subtle.sign(
          "Ed25519",
          params.privateKey,
          await globalThis.crypto.subtle.digest("SHA-256", signingInput),
        );
  const bVal = Buffer.from(sigBuf).toString("base64");
  const fullMessage = `${dkimHeaderPrefix}${bVal}\r\n${Arr.join(params.headers, "\r\n")}\r\n\r\n${params.body}`;
  return Buffer.from(fullMessage, "latin1");
};

const VALID_BANK_TOKEN = "0123456789abcdef0123456789abcdef";
const unixSecondsPattern = /^\d+$/;
const hmacV1SigPattern = /^v1=[a-f0-9]{64}$/;

const decodeWebhookBody = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      token: Schema.String,
      receivedAt: Schema.String,
      remoteIp: Schema.String,
      heloDomain: Schema.NullOr(Schema.String),
      mailFrom: Schema.String,
      messageId: Schema.NullOr(Schema.String),
      fromAddress: Schema.String,
      subject: Schema.String,
      date: Schema.NullOr(Schema.String),
      textBody: Schema.NullOr(Schema.String),
      htmlBody: Schema.NullOr(Schema.String),
      auth: Schema.Struct({
        spf: Schema.Struct({ status: Schema.String, domain: Schema.String }),
        dkim: Schema.Array(
          Schema.Struct({
            domain: Schema.String,
            selector: Schema.String,
            status: Schema.String,
            reason: Schema.optionalKey(Schema.String),
          }),
        ),
        headerFromDomain: Schema.NullOr(Schema.String),
      }),
    }),
  ),
);

describe("Bank Mail Feed config & recipient routing", () => {
  const baseEnv = {
    KVITBIT_MAIL_DOMAIN: "kvitbit.com",
    KVITBIT_MAIL_FORWARD_TO: "filkalny@gmail.com",
    KVITBIT_MAIL_ALIASES: "ops",
    KVITBIT_MAIL_ARCHIVE_BUCKET: "kvitbit-prod-mail-archive",
    KVITBIT_MAIL_RELAY_MODE: "archive-only",
  };

  test("loads optional bankMail config and requires all three env vars when any is set", async () => {
    const withoutBank = await Effect.runPromise(
      loadMailForwarderConfig.pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: baseEnv }))),
      ),
    );
    expect(withoutBank.bankMail).toBeUndefined();

    const withBank = await Effect.runPromise(
      loadMailForwarderConfig.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                ...baseEnv,
                KVITBIT_BANK_MAIL_DOMAIN: "Kvitbit.COM.",
                KVITBIT_BANK_MAIL_WEBHOOK_URL:
                  "https://app.kvitbit.com/api/internal/bank-mail/ingest",
                KVITBIT_BANK_MAIL_WEBHOOK_SECRET: "super-secret-hmac-key",
              },
            }),
          ),
        ),
      ),
    );
    expect(withBank.bankMail).toEqual({
      domain: "kvitbit.com",
      webhookUrl: "https://app.kvitbit.com/api/internal/bank-mail/ingest",
      webhookSecret: "super-secret-hmac-key",
    });

    for (const [partialEnv, expectedField] of [
      [{ KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.com" }, "KVITBIT_BANK_MAIL_WEBHOOK_URL"],
      [
        {
          KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.com",
          KVITBIT_BANK_MAIL_WEBHOOK_URL: "https://app.kvitbit.com/api/internal/bank-mail/ingest",
        },
        "KVITBIT_BANK_MAIL_WEBHOOK_SECRET",
      ],
      [
        {
          KVITBIT_BANK_MAIL_WEBHOOK_URL: "https://app.kvitbit.com/api/internal/bank-mail/ingest",
          KVITBIT_BANK_MAIL_WEBHOOK_SECRET: "sec",
        },
        "KVITBIT_BANK_MAIL_DOMAIN",
      ],
      [
        {
          KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.com",
          KVITBIT_BANK_MAIL_WEBHOOK_URL: "ftp://bad.example.com/hook",
          KVITBIT_BANK_MAIL_WEBHOOK_SECRET: "sec",
        },
        "KVITBIT_BANK_MAIL_WEBHOOK_URL",
      ],
    ] as const) {
      const err = await Effect.runPromise(
        loadMailForwarderConfig.pipe(
          Effect.flip,
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...baseEnv, ...partialEnv } })),
          ),
        ),
      );
      expect(err).toMatchObject({
        _tag: "InvalidMailForwarderConfig",
        field: expectedField,
      });
    }
  });

  test("parseBankMailToken and SMTP server strictly accept bank.<32-alnum>@<domain> and reject open relay", async () => {
    expect(parseBankMailToken(`bank.${VALID_BANK_TOKEN}@kvitbit.com`, "kvitbit.com")).toBe(
      VALID_BANK_TOKEN,
    );
    expect(
      parseBankMailToken(`BANK.${Str.toUpperCase(VALID_BANK_TOKEN)}@KVITBIT.COM`, "kvitbit.com."),
    ).toBe(VALID_BANK_TOKEN);
    // Invalid tokens & domains rejected
    expect(
      parseBankMailToken(`bank.${Str.slice(0, 31)(VALID_BANK_TOKEN)}@kvitbit.com`, "kvitbit.com"),
    ).toBeNull();
    expect(parseBankMailToken(`bank.${VALID_BANK_TOKEN}a@kvitbit.com`, "kvitbit.com")).toBeNull();
    expect(
      parseBankMailToken(`bank.${Str.slice(0, 31)(VALID_BANK_TOKEN)}-@kvitbit.com`, "kvitbit.com"),
    ).toBeNull();
    expect(parseBankMailToken(`bank+${VALID_BANK_TOKEN}@kvitbit.com`, "kvitbit.com")).toBeNull();
    expect(parseBankMailToken(`bank.${VALID_BANK_TOKEN}@evil.com`, "kvitbit.com")).toBeNull();
    expect(
      parseBankMailToken(`bank.${VALID_BANK_TOKEN}@sub.kvitbit.com`, "kvitbit.com"),
    ).toBeNull();

    const received: Array<InboundMessage> = [];
    const replies = await Fn.pipe(
      Effect.scoped(
        Effect.gen(function* () {
          const bound = yield* startSmtpServer({
            host: "127.0.0.1",
            port: 0,
            domain: "kvitbit.com",
            mxHost: "mx.kvitbit.com",
            allowedRecipients: new Set(["ops@kvitbit.com"]),
            bankMailDomain: "kvitbit.com",
            onMessage: (msg) =>
              Effect.sync(() => {
                received.push(msg);
                return { smtpCode: 250 as const, smtpMessage: "2.0.0 OK" };
              }),
          });
          return yield* Effect.callback<Array<string>, Error>((resume) => {
            const linesOut: Array<string> = [];
            const sock = net.connect(bound.port, "127.0.0.1");
            const steps = [
              "EHLO bank.fio.cz\r\n",
              "MAIL FROM:<automat@fio.cz>\r\n",
              `RCPT TO:<BANK.${Str.toUpperCase(VALID_BANK_TOKEN)}@KVITBIT.COM>\r\n`,
              "RCPT TO:<ops@kvitbit.com>\r\n",
              "RCPT TO:<bank.short@kvitbit.com>\r\n",
              `RCPT TO:<bank.${VALID_BANK_TOKEN}@other.com>\r\n`,
              "RCPT TO:<random@kvitbit.com>\r\n",
              "DATA\r\n",
              "From: automat@fio.cz\r\nSubject: Test\r\n\r\nHello\r\n.\r\n",
              "MAIL FROM:<sender@example.com>\r\n",
              "RCPT TO:<ops@kvitbit.com>\r\n",
              `RCPT TO:<bank.${VALID_BANK_TOKEN}@kvitbit.com>\r\n`,
              "RSET\r\n",
              "QUIT\r\n",
            ];
            let stepIdx = 0;
            let buf = "";
            sock.on("data", (chunk: Buffer) => {
              buf += chunk.toString("utf8");
              const parts = Str.split(buf, "\r\n");
              buf = parts.pop() ?? "";
              let ready = false;
              for (const line of parts) {
                if (line.length === 0) continue;
                linesOut.push(line);
                if (attachPattern.test(line)) ready = true;
              }
              if (ready) {
                const next = steps[stepIdx];
                stepIdx += 1;
                if (next !== undefined) sock.write(next);
                else {
                  sock.end();
                  resume(Effect.succeed(linesOut));
                }
              }
            });
            sock.on("error", (err: Error) => resume(Effect.fail(err)));
          });
        }),
      ),
      Effect.runPromise,
    );

    expect(Arr.filter(replies, (r) => r === "250 2.1.5 OK")).toHaveLength(2);
    expect(
      Arr.filter(
        replies,
        (r) => r === "452 4.5.3 Split delivery required for bank-feed recipients",
      ),
    ).toHaveLength(2);
    expect(Arr.filter(replies, (r) => r === "550 5.1.1 User unknown")).toHaveLength(3);
    expect(received).toHaveLength(1);
    expect(received[0]?.rcptTo).toEqual([`bank.${VALID_BANK_TOKEN}@kvitbit.com`]);
  });
});

describe("Zero-dependency SPF (RFC 7208)", () => {
  test("evaluates IPv4/IPv6 CIDR, multi-chunk TXT, include, a, mx, redirect, HELO fallback, and RFC 7208 limits", async () => {
    const dns = makeMockDns({
      txt: {
        "fio.cz": [["v=spf1 ", "include:_spf.fio.cz ", "-all"]],
        "_spf.fio.cz": [["v=spf1 ip4:92.38.6.16/29 ip6:2a02:598::/32 -all"]],
        "mxbank.cz": [["v=spf1 mx ~all"]],
        "abank.cz": [["v=spf1 a/24 ?all"]],
        "redir.cz": [["v=spf1 redirect=fio.cz"]],
        "dup.cz": [["v=spf1 -all"], ["v=spf1 +all"]],
        "helo.example.cz": [["v=spf1 ip4:198.51.100.7 -all"]],
        // 11 includes to exceed the 10-lookup limit
        "toomany.cz": [
          [
            "v=spf1 include:s1.t.cz include:s2.t.cz include:s3.t.cz include:s4.t.cz include:s5.t.cz include:s6.t.cz include:s7.t.cz include:s8.t.cz include:s9.t.cz include:s10.t.cz include:s11.t.cz -all",
          ],
        ],
        "s1.t.cz": [["v=spf1 ip4:10.0.0.1 -all"]],
        "s2.t.cz": [["v=spf1 ip4:10.0.0.2 -all"]],
        "s3.t.cz": [["v=spf1 ip4:10.0.0.3 -all"]],
        "s4.t.cz": [["v=spf1 ip4:10.0.0.4 -all"]],
        "s5.t.cz": [["v=spf1 ip4:10.0.0.5 -all"]],
        "s6.t.cz": [["v=spf1 ip4:10.0.0.6 -all"]],
        "s7.t.cz": [["v=spf1 ip4:10.0.0.7 -all"]],
        "s8.t.cz": [["v=spf1 ip4:10.0.0.8 -all"]],
        "s9.t.cz": [["v=spf1 ip4:10.0.0.9 -all"]],
        "s10.t.cz": [["v=spf1 ip4:10.0.0.10 -all"]],
        "s11.t.cz": [["v=spf1 ip4:10.0.0.11 -all"]],
        // 3 void A lookups to exceed the 2-void-lookup limit
        "voids.cz": [["v=spf1 a:missing1.cz a:missing2.cz a:missing3.cz -all"]],
        "temp.cz": "temperror",
      },
      a: {
        "mail.mxbank.cz": ["203.0.113.55"],
        "abank.cz": ["192.0.2.10"],
      },
      mx: {
        "mxbank.cz": [{ exchange: "mail.mxbank.cz", priority: 10 }],
      },
    });

    const check = (remoteIp: string, mailFrom: string, heloDomain = "mail.sender.cz") =>
      Effect.runPromise(verifySpf({ remoteIp, mailFrom, heloDomain }, dns));

    expect(await check("92.38.6.18", "automat@fio.cz")).toEqual({
      status: "pass",
      domain: "fio.cz",
    });
    expect(await check("::ffff:92.38.6.18", "automat@fio.cz")).toEqual({
      status: "pass",
      domain: "fio.cz",
    });
    expect(await check("2a02:598:a::1", "automat@fio.cz")).toEqual({
      status: "pass",
      domain: "fio.cz",
    });
    expect(await check("198.51.100.99", "automat@fio.cz")).toEqual({
      status: "fail",
      domain: "fio.cz",
    });
    expect(await check("203.0.113.55", "info@mxbank.cz")).toEqual({
      status: "pass",
      domain: "mxbank.cz",
    });
    expect(await check("203.0.113.99", "info@mxbank.cz")).toEqual({
      status: "softfail",
      domain: "mxbank.cz",
    });
    expect(await check("192.0.2.99", "info@abank.cz")).toEqual({
      status: "pass",
      domain: "abank.cz",
    });
    expect(await check("198.51.100.1", "info@abank.cz")).toEqual({
      status: "neutral",
      domain: "abank.cz",
    });
    expect(await check("92.38.6.19", "info@redir.cz")).toEqual({
      status: "pass",
      domain: "redir.cz",
    });
    expect(await check("198.51.100.7", "", "helo.example.cz")).toEqual({
      status: "pass",
      domain: "helo.example.cz",
    });
    expect(await check("92.38.6.18", "x@none.cz")).toEqual({
      status: "none",
      domain: "none.cz",
    });
    expect(await check("92.38.6.18", "x@dup.cz")).toEqual({
      status: "permerror",
      domain: "dup.cz",
    });
    expect(await check("198.51.100.1", "x@toomany.cz")).toEqual({
      status: "permerror",
      domain: "toomany.cz",
    });
    expect(await check("198.51.100.1", "x@voids.cz")).toEqual({
      status: "permerror",
      domain: "voids.cz",
    });
    expect(await check("198.51.100.1", "x@temp.cz")).toEqual({
      status: "temperror",
      domain: "temp.cz",
    });
  });

  test("expands RFC 7208 SPF macros across exists: checks for IPv4, IPv6, and empty mailFrom", async () => {
    const dns = makeMockDns({
      txt: {
        "macro4.cz": [["v=spf1 exists:%{i}.%{v}.%{l}.%{o}.%{d}.%{h}.a%{x}.check.cz -all"]],
        "macro6.cz": [["v=spf1 exists:%{v}.%{l}.%{o}.%{h}.v6.cz -all"]],
        "macrosender.cz": [["v=spf1 exists:%{s}.%%.%_.%-.invalid.cz -all"]],
      },
      a: {
        "198.51.100.5.in-addr.billing.macro4.cz.macro4.cz.mx.macro4.cz.a.check.cz": ["127.0.0.2"],
        "ip6.postmaster.macro6.cz.macro6.cz.v6.cz": ["127.0.0.2"],
      },
    });

    const v4 = await Effect.runPromise(
      verifySpf(
        {
          remoteIp: "198.51.100.5",
          mailFrom: "billing@macro4.cz",
          heloDomain: "mx.macro4.cz",
        },
        dns,
      ),
    );
    expect(v4).toEqual({ status: "pass", domain: "macro4.cz" });

    const v4Miss = await Effect.runPromise(
      verifySpf(
        {
          remoteIp: "198.51.100.9",
          mailFrom: "billing@macro4.cz",
          heloDomain: "mx.macro4.cz",
        },
        dns,
      ),
    );
    expect(v4Miss).toEqual({ status: "fail", domain: "macro4.cz" });

    const v6 = await Effect.runPromise(
      verifySpf(
        {
          remoteIp: "2001:db8::1",
          mailFrom: "",
          heloDomain: "macro6.cz",
        },
        dns,
      ),
    );
    expect(v6).toEqual({ status: "pass", domain: "macro6.cz" });

    const invalidExpanded = await Effect.runPromise(
      verifySpf(
        {
          remoteIp: "198.51.100.5",
          mailFrom: "billing@macrosender.cz",
          heloDomain: "mx.macrosender.cz",
        },
        dns,
      ),
    );
    expect(invalidExpanded).toEqual({ status: "permerror", domain: "macrosender.cz" });
  });
});

describe("Zero-dependency DKIM (RFC 6376 / RFC 8301 / RFC 8463)", () => {
  test("verifies real RSA-1024, RSA-2048, and Ed25519 signatures (relaxed & simple, multi-chunk TXT) and enforces security checks", async () => {
    const rsa1024 = await globalThis.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 1024,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const rsa2048 = await globalThis.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const ed25519 = await globalThis.crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
    if (!("publicKey" in ed25519 && "privateKey" in ed25519)) {
      throw new Error("expected Ed25519 CryptoKeyPair");
    }

    const rsa1024B64 = Buffer.from(
      await globalThis.crypto.subtle.exportKey("spki", rsa1024.publicKey),
    ).toString("base64");
    const rsa2048B64 = Buffer.from(
      await globalThis.crypto.subtle.exportKey("spki", rsa2048.publicKey),
    ).toString("base64");
    const ed25519B64 = Buffer.from(
      await globalThis.crypto.subtle.exportKey("raw", ed25519.publicKey),
    ).toString("base64");

    const dns = makeMockDns({
      txt: {
        // Multi-chunk RSA-1024 TXT record (like Air Bank / KB+ / ČSOB)
        "ab._domainkey.airbank.cz": [
          ["v=DKIM1; k=rsa; ", `p=${Str.slice(0, 100)(rsa1024B64)}`, Str.slice(100)(rsa1024B64)],
        ],
        // Multi-chunk RSA-2048 TXT record (like Fio banka)
        "20160512._domainkey.fio.cz": [
          [
            "v=DKIM1; k=rsa; h=sha256; ",
            `p=${Str.slice(0, 150)(rsa2048B64)}`,
            Str.slice(150)(rsa2048B64),
          ],
        ],
        "ed1._domainkey.edbank.cz": [[`v=DKIM1; k=ed25519; p=${ed25519B64}`]],
      },
    });

    // 1. RSA-1024 relaxed/relaxed (with trailing WSP & folded headers)
    const msg1024 = await signDkimMessage({
      headers: [
        "Authentication-Results: mx.kvitbit.com; dkim=fail; spf=fail",
        "From:   Air Bank <info@airbank.cz>",
        "Subject: Zvyseni\r\n   zustatku",
        "Date: Fri, 18 Dec 2026 10:00:00 +0100",
      ],
      body: "Castka:   1,00 CZK   \r\n\r\n",
      domain: "airbank.cz",
      selector: "ab",
      algorithm: "rsa-sha256",
      privateKey: rsa1024.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["Date", "From", "Subject"],
    });
    expect(
      await Effect.runPromise(verifyDkim(msg1024, { dns, nowSeconds: 1_800_000_000 })),
    ).toEqual([{ domain: "airbank.cz", selector: "ab", status: "pass" }]);

    // 2. RSA-2048 simple/simple
    const msg2048 = await signDkimMessage({
      headers: [
        "From: automat@fio.cz",
        "Subject: Fio banka - prijem na uctu",
        "Date: Fri, 18 Dec 2026 10:00:00 +0100",
      ],
      body: "ID pokynu: 10000000002\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa2048.privateKey,
      headerCanon: "simple",
      bodyCanon: "simple",
      signedHeaders: ["From", "Subject", "Date"],
    });
    expect(
      await Effect.runPromise(verifyDkim(msg2048, { dns, nowSeconds: 1_800_000_000 })),
    ).toEqual([{ domain: "fio.cz", selector: "20160512", status: "pass" }]);

    // 3. Ed25519-SHA256 (RFC 8463)
    const msgEd = await signDkimMessage({
      headers: ["From: info@edbank.cz", "Subject: Transfer"],
      body: "Amount: 500 CZK\r\n",
      domain: "edbank.cz",
      selector: "ed1",
      algorithm: "ed25519-sha256",
      privateKey: ed25519.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["From", "Subject"],
    });
    expect(await Effect.runPromise(verifyDkim(msgEd, { dns, nowSeconds: 1_800_000_000 }))).toEqual([
      { domain: "edbank.cz", selector: "ed1", status: "pass" },
    ]);

    // 4. Reject rsa-sha1
    const sha1Msg = Buffer.from(
      Arr.join(
        [
          "DKIM-Signature: v=1; a=rsa-sha1; d=fio.cz; s=20160512; h=from:subject; bh=AAAA; b=BBBB",
          "From: automat@fio.cz",
          "Subject: Test",
          "",
          "Body\r\n",
        ],
        "\r\n",
      ),
      "latin1",
    );
    expect(await Effect.runPromise(verifyDkim(sha1Msg, { dns }))).toEqual([
      { domain: "fio.cz", selector: "20160512", status: "fail", reason: "rsa_sha1_rejected" },
    ]);

    // 5. Reject l= (body-length tag)
    const lengthTagMsg = await signDkimMessage({
      headers: ["From: automat@fio.cz", "Subject: Test"],
      body: "Body\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa2048.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["From", "Subject"],
      extraTags: "l=6;",
    });
    expect(await Effect.runPromise(verifyDkim(lengthTagMsg, { dns }))).toEqual([
      {
        domain: "fio.cz",
        selector: "20160512",
        status: "fail",
        reason: "body_length_tag_rejected",
      },
    ]);

    // 6. Reject expired x=
    const expiredMsg = await signDkimMessage({
      headers: ["From: automat@fio.cz", "Subject: Test"],
      body: "Body\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa2048.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["From", "Subject"],
      extraTags: "x=1700000000;",
    });
    expect(
      await Effect.runPromise(verifyDkim(expiredMsg, { dns, nowSeconds: 1_800_000_000 })),
    ).toEqual([
      { domain: "fio.cz", selector: "20160512", status: "fail", reason: "signature_expired" },
    ]);

    // 7. Reject duplicate un-oversigned From header, accept when oversigned
    const dupUnoversigned = await signDkimMessage({
      headers: ["From: attacker@evil.com", "From: automat@fio.cz", "Subject: Payment"],
      body: "Body\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa2048.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["From", "Subject"],
    });
    expect(await Effect.runPromise(verifyDkim(dupUnoversigned, { dns }))).toEqual([
      {
        domain: "fio.cz",
        selector: "20160512",
        status: "fail",
        reason: "duplicate_critical_header",
      },
    ]);

    const dupOversigned = await signDkimMessage({
      headers: ["From: automat@fio.cz", "From: automat@fio.cz", "Subject: Payment"],
      body: "Body\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa2048.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["From", "From", "From", "Subject"],
    });
    expect(await Effect.runPromise(verifyDkim(dupOversigned, { dns }))).toEqual([
      { domain: "fio.cz", selector: "20160512", status: "pass" },
    ]);

    // 8. Reject missing `from` in h= and tampered body
    const missingFromMsg = await signDkimMessage({
      headers: ["From: automat@fio.cz", "Subject: Payment"],
      body: "Body\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa2048.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["Subject"],
    });
    expect(await Effect.runPromise(verifyDkim(missingFromMsg, { dns }))).toEqual([
      { domain: "fio.cz", selector: "20160512", status: "fail", reason: "missing_from_in_h" },
    ]);

    const tamperedBody = Buffer.from(
      Str.replace(
        "ID pokynu: 10000000002",
        "ID pokynu: 99999999999",
      )(Buffer.from(msg2048).toString("latin1")),
      "latin1",
    );
    expect(await Effect.runPromise(verifyDkim(tamperedBody, { dns }))).toEqual([
      { domain: "fio.cz", selector: "20160512", status: "fail", reason: "body_hash_mismatch" },
    ]);

    // 9. Ignore inbound spoofed Authentication-Results when no DKIM-Signature exists
    const spoofedOnly = Buffer.from(
      Arr.join(
        [
          "Authentication-Results: mx.kvitbit.com; dkim=pass header.d=fio.cz; spf=pass",
          "From: automat@fio.cz",
          "Subject: Forged",
          "",
          "Fake payment",
        ],
        "\r\n",
      ),
      "utf8",
    );
    expect(await Effect.runPromise(verifyDkim(spoofedOnly, { dns }))).toEqual([]);
  });
});

describe("MIME windows-1250 / iso-8859-2 charset & single-pass QP decoding", () => {
  test("decodes ČSOB Moje info windows-1250 and iso-8859-2 diacritics and avoids double QP decoding", () => {
    // "Částka: -10 000,00 CZK — Avízo" in windows-1250:
    // Č=0xC8, á=0xE1, í=0xED, ř=0xF8, ž=0x9E, ť=0x9D
    const win1250BodyBytes = Uint8Array.from([
      0xc8,
      0xe1,
      0x73,
      0x74,
      0x6b,
      0x61,
      0x3a,
      0x20, // "Částka: "
      0x41,
      0x76,
      0xed,
      0x7a,
      0x6f,
      0x20, // "Avízo "
      0x9e,
      0x6c,
      0x75,
      0x9d,
      0x20,
      0xf8, // "žluť ř"
    ]);
    const win1250Raw = Buffer.concat([
      Buffer.from(
        Arr.join(
          [
            "From: noreply@csob.cz",
            "Subject: =?windows-1250?Q?Moje_info_-_Av=EDzo?=",
            "Content-Type: text/plain; charset=windows-1250",
            "Content-Transfer-Encoding: 8bit",
            "",
            "",
          ],
          "\r\n",
        ),
        "ascii",
      ),
      win1250BodyBytes,
    ]);
    const parsedWin = parseEmail(win1250Raw);
    expect(parsedWin.subject).toBe("Moje info - Avízo");
    expect(parsedWin.text).toBe("Částka: Avízo žluť ř");

    // ISO-8859-2: Č=0xC8, á=0xE1, ř=0xF8, ž=0xBE
    const iso2Raw = Buffer.concat([
      Buffer.from(
        Arr.join(
          [
            "From: noreply@csob.cz",
            "Subject: Test ISO2",
            "Content-Type: text/plain; charset=ISO-8859-2",
            "",
            "",
          ],
          "\r\n",
        ),
        "ascii",
      ),
      Uint8Array.from([0xc8, 0xe1, 0x73, 0x74, 0x6b, 0x61, 0x20, 0xbe, 0xf8]),
    ]);
    expect(parseEmail(iso2Raw).text).toBe("Částka žř");

    // Single-pass QP decode: `=3Daauesx` -> `=aauesx` (never double-decoded to byte 0xAA!)
    const qpUrlRaw = Buffer.from(
      Arr.join(
        [
          "From: ceskasporitelna@csas.cz",
          "Subject: Prisla platba",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: quoted-printable",
          "",
          "https://csas.cz/?web-api-key=3D142c&source-id=3Daauesx",
        ],
        "\r\n",
      ),
      "ascii",
    );
    expect(parseEmail(qpUrlRaw).text).toBe("https://csas.cz/?web-api-key=142c&source-id=aauesx");

    // Non-QP 8bit part containing `=aa` in a URL stays verbatim
    const plainUrlRaw = Buffer.from(
      Arr.join(
        [
          "From: ceskasporitelna@csas.cz",
          "Subject: Prisla platba",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: 8bit",
          "",
          "https://csas.cz/?source-id=aauesx",
        ],
        "\r\n",
      ),
      "ascii",
    );
    expect(parseEmail(plainUrlRaw).text).toBe("https://csas.cz/?source-id=aauesx");

    // UTF-8 safe body bounding (does not split multi-byte Czech diacritics)
    expect(boundUtf8Body("Částka", 3)).toBe("Č");
    expect(boundUtf8Body("Částka", 100)).toBe("Částka");
    expect(boundUtf8Body(undefined, 100)).toBeNull();
  });
});

describe("Bank Mail Feed privacy isolation & signed webhook delivery", () => {
  const bankWebhookUrl = "https://app.kvitbit.com/api/internal/bank-mail/ingest";
  const bankWebhookSecret = "test-bank-mail-hmac-secret-32bytes!";

  test("never archives to GCS or forwards via Resend for bank-only mail, signs HMAC-SHA256, and maps status codes", async () => {
    const rsa1024 = await globalThis.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 1024,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const rsa1024B64 = Buffer.from(
      await globalThis.crypto.subtle.exportKey("spki", rsa1024.publicKey),
    ).toString("base64");

    const signedRaw = await signDkimMessage({
      headers: [
        "From: Fio banka <automat@fio.cz>",
        `To: bank.${VALID_BANK_TOKEN}@kvitbit.com`,
        "Subject: Fio banka - prijem na uctu",
        "Date: Fri, 18 Dec 2026 10:49:00 +0100",
        "Message-ID: <tx-42@fio.cz>",
        "Content-Type: text/plain; charset=utf-8",
      ],
      body: "Castka: 42 000,00 CZK\r\n",
      domain: "fio.cz",
      selector: "20160512",
      algorithm: "rsa-sha256",
      privateKey: rsa1024.privateKey,
      headerCanon: "relaxed",
      bodyCanon: "relaxed",
      signedHeaders: ["Date", "From", "To", "Subject"],
    });

    const dns = makeMockDns({
      txt: {
        "fio.cz": [["v=spf1 ip4:92.38.6.18 -all"]],
        "20160512._domainkey.fio.cz": [[`v=DKIM1; k=rsa; p=${rsa1024B64}`]],
      },
    });

    let webhookStatus = 200;
    const requestedUrls: Array<string> = [];
    const capturedWebhooks: Array<{
      readonly timestamp: string;
      readonly signature: string;
      readonly rawBody: string;
    }> = [];

    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
      bankMail: {
        domain: "kvitbit.com",
        webhookUrl: bankWebhookUrl,
        webhookSecret: bankWebhookSecret,
      },
      dnsResolver: dns,
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          requestedUrls.push(request.url);
          if (request.url === bankWebhookUrl) {
            const rawBody =
              request.body._tag === "Uint8Array"
                ? Buffer.from(request.body.body).toString("utf8")
                : "";
            capturedWebhooks.push({
              timestamp: request.headers["x-kvitbit-timestamp"] ?? "",
              signature: request.headers["x-kvitbit-signature"] ?? "",
              rawBody,
            });
            return new Response(encodeJson({ ok: webhookStatus < 400 }), {
              status: webhookStatus,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response("unexpected call", { status: 500 });
        }),
      ),
    );

    const bankMessage: InboundMessage = {
      remoteIp: "92.38.6.18",
      tls: true,
      helo: "mail.fio.cz",
      mailFrom: "automat@fio.cz",
      rcptTo: [`bank.${VALID_BANK_TOKEN}@kvitbit.com`],
      rawBytes: signedRaw,
    };

    const outcomes = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        const ok200 = yield* relay.handleMessage(bankMessage);
        webhookStatus = 404;
        const permanent404 = yield* relay.handleMessage(bankMessage);
        webhookStatus = 500;
        const transient500 = yield* relay.handleMessage(bankMessage);
        return { ok200, permanent404, transient500 };
      }).pipe(Effect.provide(layer)),
    );

    expect(outcomes.ok200.smtpCode).toBe(250);
    expect(outcomes.permanent404.smtpCode).toBe(250);
    expect(outcomes.transient500.smtpCode).toBe(451);

    // Privacy isolation: zero GCS, zero GCE metadata, zero Resend calls!
    expect(Arr.every(requestedUrls, (u) => u === bankWebhookUrl)).toBe(true);
    expect(capturedWebhooks).toHaveLength(3);

    const first = capturedWebhooks[0];
    if (first === undefined) throw new Error("expected captured webhook");
    expect(first.timestamp).toMatch(unixSecondsPattern);
    const expectedSig = await Effect.runPromise(
      signBankWebhookBody({
        webhookSecret: bankWebhookSecret,
        timestampSec: first.timestamp,
        rawBody: first.rawBody,
      }),
    );
    expect(first.signature).toBe(expectedSig);
    expect(first.signature).toMatch(hmacV1SigPattern);

    const decoded = decodeWebhookBody(first.rawBody).pipe(Result.getOrThrow);
    expect(decoded.version).toBe(1);
    expect(decoded.token).toBe(VALID_BANK_TOKEN);
    expect(decoded.remoteIp).toBe("92.38.6.18");
    expect(decoded.heloDomain).toBe("mail.fio.cz");
    expect(decoded.mailFrom).toBe("automat@fio.cz");
    expect(decoded.messageId).toBe("<tx-42@fio.cz>");
    expect(decoded.fromAddress).toBe("automat@fio.cz");
    expect(decoded.subject).toBe("Fio banka - prijem na uctu");
    expect(decoded.date).toBe("Fri, 18 Dec 2026 10:49:00 +0100");
    expect(decoded.textBody).toContain("42 000,00 CZK");
    expect(decoded.htmlBody).toBeNull();
    expect(decoded.auth).toEqual({
      spf: { status: "pass", domain: "fio.cz" },
      dkim: [{ domain: "fio.cz", selector: "20160512", status: "pass" }],
      headerFromDomain: "fio.cz",
    });
  });

  test("never archives or forwards mixed alias + bank deliveries to GCS/Resend, and returns 451 on DNS temperror", async () => {
    const dns = makeMockDns({
      txt: {
        "fio.cz": [["v=spf1 ip4:92.38.6.18 -all"]],
        "temp.cz": "temperror",
      },
    });

    const gcsUploads: Array<string> = [];
    const resendBodies: Array<string> = [];
    const webhookBodies: Array<string> = [];

    const layer = layerMailRelay({
      domain: "kvitbit.com",
      forwardTo: "filkalny@gmail.com",
      forwardFrom: "forwarder@kvitbit.com",
      archiveBucket: "kvitbit-prod-mail-archive",
      relayMode: "resend",
      resendApiKey: Option.some(Redacted.make("re_test_key")),
      bankMail: {
        domain: "kvitbit.com",
        webhookUrl: bankWebhookUrl,
        webhookSecret: bankWebhookSecret,
      },
      dnsResolver: dns,
    }).pipe(
      Layer.provide(
        mockHttpClientLayer((request) => {
          if (Str.includes("metadata.google.internal")(request.url)) {
            return new Response(encodeJson({ access_token: "tok-1", expires_in: 600 }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (Str.includes("storage.googleapis.com")(request.url)) {
            gcsUploads.push(request.url);
            return new Response(encodeJson({ name: "ok" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          const rawBody =
            request.body._tag === "Uint8Array"
              ? Buffer.from(request.body.body).toString("utf8")
              : "";
          if (request.url === bankWebhookUrl) {
            webhookBodies.push(rawBody);
            return new Response(encodeJson({ ok: true }), { status: 200 });
          }
          resendBodies.push(rawBody);
          return new Response(encodeJson({ id: "email_mixed" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      ),
    );

    const mixedRaw = Buffer.from(
      Arr.join(
        [
          "From: automat@fio.cz",
          `To: ops@kvitbit.com, bank.${VALID_BANK_TOKEN}@kvitbit.com`,
          "Subject: Fio banka - prijem na uctu",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "zustatek uctu 2000000001 se 18.12.2026 zvysil o 42 000,00 CZK.",
        ],
        "\r\n",
      ),
      "utf8",
    );

    const mixedMsg: InboundMessage = {
      remoteIp: "92.38.6.18",
      tls: true,
      helo: "mail.fio.cz",
      mailFrom: "automat@fio.cz",
      rcptTo: ["ops@kvitbit.com", `bank.${VALID_BANK_TOKEN}@kvitbit.com`],
      rawBytes: mixedRaw,
    };

    const tempErrMsg: InboundMessage = {
      remoteIp: "92.38.6.18",
      tls: true,
      helo: "mail.temp.cz",
      mailFrom: "automat@temp.cz",
      rcptTo: [`bank.${VALID_BANK_TOKEN}@kvitbit.com`],
      rawBytes: mixedRaw,
    };

    const { mixedRes, tempRes } = await Effect.runPromise(
      Effect.gen(function* () {
        const relay = yield* MailRelay;
        const m = yield* relay.handleMessage(mixedMsg);
        const t = yield* relay.handleMessage(tempErrMsg);
        return { mixedRes: m, tempRes: t };
      }).pipe(Effect.provide(layer)),
    );

    expect(mixedRes.smtpCode).toBe(250);
    // Bank delivery succeeds; GCS and Resend are never called so financial PII and the
    // bank token in To/Cc/body never reach operator buckets or forwarding inboxes.
    expect(gcsUploads).toHaveLength(0);
    expect(resendBodies).toHaveLength(0);
    expect(webhookBodies).toHaveLength(1);
    expect(webhookBodies[0]).toContain(VALID_BANK_TOKEN);
    expect(webhookBodies[0]).toContain("42 000,00 CZK");

    // DNS temperror on all auth checks returns SMTP 451 without calling webhook!
    expect(tempRes.smtpCode).toBe(451);
    expect(webhookBodies).toHaveLength(1);
  });

  test("MailForwarderLive boots and shuts down cleanly on ephemeral ports with bank mail enabled", async () => {
    const provider = ConfigProvider.fromEnv({
      env: {
        KVITBIT_MAIL_DOMAIN: "kvitbit.com",
        KVITBIT_MAIL_MX_HOST: "mx.kvitbit.com",
        KVITBIT_MAIL_ALIASES: "ops",
        KVITBIT_MAIL_FORWARD_TO: "filkalny@gmail.com",
        KVITBIT_MAIL_FORWARD_FROM: "forwarder@kvitbit.com",
        KVITBIT_MAIL_ARCHIVE_BUCKET: "kvitbit-test-archive",
        KVITBIT_MAIL_RELAY_MODE: "archive-only",
        KVITBIT_MAIL_PORT: "0",
        KVITBIT_MAIL_HEALTH_PORT: "0",
        KVITBIT_BANK_MAIL_DOMAIN: "kvitbit.com",
        KVITBIT_BANK_MAIL_WEBHOOK_URL: bankWebhookUrl,
        KVITBIT_BANK_MAIL_WEBHOOK_SECRET: bankWebhookSecret,
      },
    });
    const built = await Fn.pipe(
      Layer.build(MailForwarderLive),
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.scoped,
      Effect.runPromise,
    );
    expect(built).toBeDefined();
  });
});
