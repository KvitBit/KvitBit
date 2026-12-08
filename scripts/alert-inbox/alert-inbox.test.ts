import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  canonicalizeBody,
  canonicalizeHeaderField,
  type DkimVerified,
  DnsLookupError,
  DnsTxtResolver,
  parseTagList,
  verifyAlertDkim,
} from "./dkim";
import { formatVerifiedAlert, isSensitiveAccountEmail, redactAlertText } from "./format";
import {
  AlertBucket,
  AlertInboxError,
  AlertPollState,
  checkGitHubLoopGuard,
  checkTransactionalMailGuard,
  DEFAULT_ALLOWED_DOMAINS,
  EMPTY_ALERT_POLL_STATE,
  makeGcloudAlertBucket,
  runAlertPollPass,
} from "./service";

const LegacyExportOutput = Schema.fromJsonString(
  Schema.Struct({
    objectKeys: Schema.Array(Schema.String),
    deliveryHashes: Schema.Array(Schema.String),
    dedupKeys: Schema.Array(Schema.String),
    messageIds: Schema.Array(Schema.String),
  }),
);
const decodeLegacyExport = (stdout: string) =>
  Effect.runPromise(Schema.decodeEffect(LegacyExportOutput)(stdout));

const TEST_BUCKET = "kvitbit-prod-mail-archive-prod";
const TEST_PREFIX = "inbound/alerts/";

type AlertPollResult = Effect.Success<ReturnType<typeof runAlertPollPass>>;

const alertObjectKeys = (result: AlertPollResult): ReadonlyArray<string> =>
  Arr.map(result.alerts, (alert) => alert.objectKey);

/** Mirrors the `kvitbit-alert-inbox` workflow's store merge so multi-pass tests stay stateless. */
const applyPollResult = (state: AlertPollState, result: AlertPollResult): AlertPollState => {
  const terminal = [
    ...alertObjectKeys(result),
    ...Arr.map(result.duplicates, (d) => d.objectKey),
    ...Arr.map(result.rejected, (r) => r.objectKey),
  ];
  const settled = new Set([...terminal, ...Arr.map(result.failures, (f) => f.objectKey)]);
  return {
    lastScheduledQueue: result.nextLastScheduledQueue ?? state.lastScheduledQueue,
    knownObjects: [...state.knownObjects, ...terminal],
    knownDeliveryHashes: [
      ...state.knownDeliveryHashes,
      ...Arr.map(result.alerts, (a) => a.deliveryHash),
      ...Arr.map(result.duplicates, (d) => d.deliveryHash),
    ],
    knownDedupKeys: [...state.knownDedupKeys, ...Arr.map(result.alerts, (a) => a.dedupKey)],
    knownMessageIds: [
      ...state.knownMessageIds,
      ...Arr.filter(
        Arr.map(result.alerts, (a) => a.signedMessageId),
        (id): id is string => id !== null,
      ),
    ],
    pendingRetries: [
      ...Arr.filter(state.pendingRetries, (r) => !settled.has(r.objectKey)),
      ...Arr.map(result.failures, ({ objectKey, attemptCount, nextRetryAt }) => ({
        objectKey,
        attemptCount,
        nextRetryAt,
      })),
    ],
  };
};

const formatAlertForTest = (params: {
  readonly verified: Parameters<typeof formatVerifiedAlert>[0]["verified"];
  readonly archiveUri: string;
  readonly dedupKey: string;
}) =>
  formatVerifiedAlert({
    ...params,
    objectKey: "inbound/alerts/test.eml",
    deliveryHash: params.dedupKey,
  });

const runCli = async (args: ReadonlyArray<string>, stdin?: string) => {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "service.ts"), ...args], {
    stdin: stdin === undefined ? "ignore" : new Response(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
};

interface SignedEmailFixture {
  readonly raw: Uint8Array;
  readonly dnsRecords: Record<string, ReadonlyArray<string>>;
}

const buildDkimSignedMessage = (params: {
  readonly algorithm: "rsa-sha256" | "ed25519-sha256";
  readonly signingDomain: string;
  readonly selector: string;
  readonly fromHeader: string;
  readonly subject?: string;
  readonly messageId?: string;
  readonly contentType?: string;
  readonly contentDisposition?: string;
  readonly contentTransferEncoding?: string;
  readonly body: string;
  readonly canon?: "relaxed/relaxed" | "simple/simple";
  readonly prependHeaders?: ReadonlyArray<string>;
  readonly extraHeaders?: ReadonlyArray<string>;
  readonly signedHeaderNames?: ReadonlyArray<string>;
  readonly extraDkimTags?: string;
  readonly keyFlags?: string;
  readonly keyService?: string;
  readonly keyRevoked?: boolean;
  readonly rsaModulusLength?: number;
  readonly tamperBodyAfterSign?: string;
}): SignedEmailFixture => {
  const canon = params.canon ?? "relaxed/relaxed";
  const headerCanon = canon === "simple/simple" ? "simple" : "relaxed";

  let privateKey: KeyObject;
  let pubKeyBase64: string;
  let keyType: "rsa" | "ed25519";

  if (params.algorithm === "rsa-sha256") {
    const pair = generateKeyPairSync("rsa", { modulusLength: params.rsaModulusLength ?? 2048 });
    privateKey = pair.privateKey;
    pubKeyBase64 = Buffer.from(pair.publicKey.export({ type: "spki", format: "der" })).toString(
      "base64",
    );
    keyType = "rsa";
  } else {
    const pair = generateKeyPairSync("ed25519");
    privateKey = pair.privateKey;
    const spki = Buffer.from(pair.publicKey.export({ type: "spki", format: "der" }));
    // RFC 8463 Ed25519 DNS `p=` holds the raw 32-byte public key.
    pubKeyBase64 = spki.subarray(spki.length - 32).toString("base64");
    keyType = "ed25519";
  }

  const baseHeaders = [
    `From: ${params.fromHeader}`,
    "To: alerts@kvitbit.com",
    ...(params.subject !== undefined ? [`Subject: ${params.subject}`] : []),
    "Date: Fri, 27 Nov 2026 21:00:00 +0000",
    ...(params.messageId !== undefined && params.messageId !== ""
      ? [`Message-ID: ${params.messageId}`]
      : []),
    `Content-Type: ${params.contentType ?? 'text/plain; charset="utf-8"'}`,
    ...(params.contentDisposition !== undefined && params.contentDisposition !== ""
      ? [`Content-Disposition: ${params.contentDisposition}`]
      : []),
    ...(params.contentTransferEncoding !== undefined && params.contentTransferEncoding !== ""
      ? [`Content-Transfer-Encoding: ${params.contentTransferEncoding}`]
      : []),
    ...(params.extraHeaders ?? []),
  ];

  const signedNames = params.signedHeaderNames ?? [
    "from",
    "to",
    ...(params.subject !== undefined ? ["subject"] : []),
    "date",
    ...(params.messageId !== undefined && params.messageId !== "" ? ["message-id"] : []),
    "content-type",
    ...(params.contentDisposition !== undefined && params.contentDisposition !== ""
      ? ["content-disposition"]
      : []),
    ...(params.contentTransferEncoding !== undefined && params.contentTransferEncoding !== ""
      ? ["content-transfer-encoding"]
      : []),
  ];
  const bodyBuf = Buffer.from(params.body, "utf8");
  const bh = createHash("sha256").update(canonicalizeBody(bodyBuf, headerCanon)).digest("base64");

  const dkimHeaderPrefix =
    `DKIM-Signature: v=1; a=${params.algorithm}; c=${canon}; d=${params.signingDomain}; ` +
    `s=${params.selector}; h=${Arr.join(signedNames, ":")}; bh=${bh}; ` +
    `${params.extraDkimTags !== undefined && params.extraDkimTags !== "" ? `${params.extraDkimTags}; ` : ""}b=`;

  const parsedFields = Arr.map(baseHeaders, (raw) => {
    const colon = Option.getOrElse(Str.indexOf(":")(raw), () => -1);
    const name = Str.slice(0, colon)(raw);
    return {
      raw,
      name,
      nameLower: Str.toLowerCase(Str.trim(name)),
      rawValue: Str.slice(colon + 1)(raw),
    };
  });

  const used = new Set<number>();
  const signedLines: Array<string> = [];
  for (const targetName of signedNames) {
    for (let idx = parsedFields.length - 1; idx >= 0; idx -= 1) {
      if (used.has(idx)) continue;
      const f = parsedFields[idx];
      if (f !== undefined && f.nameLower === Str.toLowerCase(targetName)) {
        used.add(idx);
        signedLines.push(`${canonicalizeHeaderField(f, headerCanon)}\r\n`);
        break;
      }
    }
  }

  const dkimColon = Option.getOrElse(Str.indexOf(":")(dkimHeaderPrefix), () => -1);
  const canonicalDkim = canonicalizeHeaderField(
    {
      raw: dkimHeaderPrefix,
      name: Str.slice(0, dkimColon)(dkimHeaderPrefix),
      nameLower: "dkim-signature",
      rawValue: Str.slice(dkimColon + 1)(dkimHeaderPrefix),
    },
    headerCanon,
  );
  const signingInput = Buffer.from(Arr.join(signedLines, "") + canonicalDkim, "latin1");
  // RFC 8463 §3.3: Ed25519-SHA256 signs the SHA-256 digest of the canonicalized signing input.
  const sig =
    params.algorithm === "ed25519-sha256"
      ? sign(null, createHash("sha256").update(signingInput).digest(), privateKey)
      : sign("sha256", signingInput, privateKey);

  const dkimHeader = `${dkimHeaderPrefix}${sig.toString("base64")}`;
  const finalBody = params.tamperBodyAfterSign ?? params.body;
  const allHeaders = [...(params.prependHeaders ?? []), dkimHeader, ...baseHeaders];
  const rawMessage = `${Arr.join(allHeaders, "\r\n")}\r\n\r\n${finalBody}`;

  const dnsTxt =
    `v=DKIM1; k=${keyType}; ` +
    `${params.keyService !== undefined && params.keyService !== "" ? `s=${params.keyService}; ` : ""}` +
    `${params.keyFlags !== undefined && params.keyFlags !== "" ? `t=${params.keyFlags}; ` : ""}` +
    `p=${params.keyRevoked !== undefined ? "" : pubKeyBase64}`;

  return {
    raw: Buffer.from(rawMessage, "utf8"),
    dnsRecords: {
      [`${params.selector}._domainkey.${params.signingDomain}`]: [dnsTxt],
    },
  };
};

const mockDnsLayer = (
  records: Record<string, ReadonlyArray<string> | string>,
): Layer.Layer<DnsTxtResolver> =>
  Layer.succeed(DnsTxtResolver, {
    resolveTxt: (hostname) => {
      const entry = records[hostname];
      if (entry === undefined) {
        return Effect.fail(DnsLookupError.make({ hostname, reason: "ENOTFOUND" }));
      }
      if (Predicate.isString(entry)) {
        return Effect.fail(DnsLookupError.make({ hostname, reason: entry }));
      }
      return Effect.succeed(entry);
    },
  });

// Published RFC 8463 Appendix A test vector (both RSA-SHA256 and Ed25519-SHA256 signatures).
const RFC_8463_APPENDIX_A_MESSAGE = Buffer.from(
  Arr.join(
    [
      "DKIM-Signature: v=1; a=ed25519-sha256; c=relaxed/relaxed;",
      " d=football.example.com; i=@football.example.com;",
      " q=dns/txt; s=brisbane; t=1528637909; h=from : to :",
      " subject : date : message-id : from : subject : date;",
      " bh=2jUSOH9NhtVGCQWNr9BrIAPreKQjO6Sn7XIkfJVOzv8=;",
      " b=/gCrinpcQOoIfuHNQIbq4pgh9kyIK3AQUdt9OdqQehSwhEIug4D11Bus",
      " Fa3bT3FY5OsU7ZbnKELq+eXdp1Q1Dw==",
      "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed;",
      " d=football.example.com; i=@football.example.com;",
      " q=dns/txt; s=test; t=1528637909; h=from : to : subject :",
      " date : message-id : from : subject : date;",
      " bh=2jUSOH9NhtVGCQWNr9BrIAPreKQjO6Sn7XIkfJVOzv8=;",
      " b=F45dVWDfMbQDGHJFlXUNB2HKfbCeLRyhDXgFpEL8GwpsRe0IeIixNTe3",
      " DhCVlUrSjV4BwcVcOF6+FF3Zo9Rpo1tFOeS9mPYQTnGdaSGsgeefOsk2Jz",
      " dA+L10TeYt9BgDfQNZtKdN1WO//KgIqXP7OdEFE4LjFYNcUxZQ4FADY+8=",
      "From: Joe SixPack <joe@football.example.com>",
      "To: Suzie Q <suzie@shopping.example.net>",
      "Subject: Is dinner ready?",
      "Date: Fri, 11 Jul 2003 21:00:37 -0700 (PDT)",
      "Message-ID: <20030712040037.46341.5F8J@football.example.com>",
      "",
      "Hi.",
      "",
      "We lost the game.  Are you hungry yet?",
      "",
      "Joe.",
      "",
    ],
    "\r\n",
  ),
  "utf8",
);

const RFC_8463_ED25519_TXT = "v=DKIM1; k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=";
const RFC_8463_RSA_TXT =
  "v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDkHlOQoBTzWR" +
  "iGs5V6NpP3idY6Wk08a5qhdR6wy5bdOKb2jLQiY/J16JYi0Qvx/byYzCNb3W91y3FutAC" +
  "DfzwQ/BC/e/8uBsCR+yz1Lxj+PL6lHvqMKrM3rG4hstT5QjvHO9PzoxZyVYLzBfO2EeC3" +
  "Ip3G+2kryOTIKT+l/K4w3QIDAQAB";

describe("RFC 6376 / RFC 8301 / RFC 8463 DKIM verifier", () => {
  test("verifies multi-chunk RSA DKIM TXT records even when resolveTxt splits chunks into separate array entries", async () => {
    const splitIndex = Math.floor(RFC_8463_RSA_TXT.length / 2);
    const splitChunks = [
      Str.slice(0, splitIndex)(RFC_8463_RSA_TXT),
      Str.slice(splitIndex)(RFC_8463_RSA_TXT),
    ];
    const verified = await Effect.runPromise(
      verifyAlertDkim(RFC_8463_APPENDIX_A_MESSAGE, ["example.com"]).pipe(
        Effect.provide(
          mockDnsLayer({
            "test._domainkey.football.example.com": splitChunks,
          }),
        ),
      ),
    );
    expect(verified._tag).toBe("DkimVerified");
    if (verified._tag !== "DkimVerified") throw new Error("expected verified");
    expect(verified.algorithm).toBe("rsa-sha256");
    expect(verified.selector).toBe("test");
  });

  test("interoperates independently with BOTH RSA-SHA256 and Ed25519-SHA256 on published RFC 8463 Appendix A vector and allows case-distinct extension tags like V=custom", async () => {
    const edOnly = await Effect.runPromise(
      verifyAlertDkim(RFC_8463_APPENDIX_A_MESSAGE, ["example.com"]).pipe(
        Effect.provide(
          mockDnsLayer({
            "brisbane._domainkey.football.example.com": [RFC_8463_ED25519_TXT],
          }),
        ),
      ),
    );
    expect(edOnly._tag).toBe("DkimVerified");
    if (edOnly._tag !== "DkimVerified") throw new Error("expected verified");
    expect({
      signingDomain: edOnly.signingDomain,
      selector: edOnly.selector,
      algorithm: edOnly.algorithm,
      fromHeader: edOnly.fromHeader,
      fromAddress: edOnly.fromAddress,
      fromDomain: edOnly.fromDomain,
      matchedAllowedDomain: edOnly.matchedAllowedDomain,
      signedSubject: edOnly.signedSubject,
      signedDate: edOnly.signedDate,
      signedMessageId: edOnly.signedMessageId,
    }).toEqual({
      signingDomain: "football.example.com",
      selector: "brisbane",
      algorithm: "ed25519-sha256",
      fromHeader: "Joe SixPack <joe@football.example.com>",
      fromAddress: "joe@football.example.com",
      fromDomain: "football.example.com",
      matchedAllowedDomain: "example.com",
      signedSubject: "Is dinner ready?",
      signedDate: "Fri, 11 Jul 2003 21:00:37 -0700 (PDT)",
      signedMessageId: "<20030712040037.46341.5F8J@football.example.com>",
    });

    // RFC 6376 §3.2 & §3.6.1: tag names are case-sensitive (`V=custom` after `v=DKIM1` is valid),
    // whereas placing `v=DKIM1` after another tag MUST be rejected.
    const rsaWithExtensionAfterV = await Effect.runPromise(
      verifyAlertDkim(RFC_8463_APPENDIX_A_MESSAGE, ["example.com"]).pipe(
        Effect.provide(
          mockDnsLayer({
            "test._domainkey.football.example.com": [
              Str.replace("v=DKIM1;", "v=DKIM1; V=custom;")(RFC_8463_RSA_TXT),
            ],
          }),
        ),
      ),
    );
    expect(rsaWithExtensionAfterV._tag).toBe("DkimVerified");
    if (rsaWithExtensionAfterV._tag !== "DkimVerified") throw new Error("expected verified");
    expect(rsaWithExtensionAfterV.algorithm).toBe("rsa-sha256");
    expect(rsaWithExtensionAfterV.selector).toBe("test");

    const rsaWithVNotFirst = await Effect.runPromise(
      verifyAlertDkim(RFC_8463_APPENDIX_A_MESSAGE, ["example.com"]).pipe(
        Effect.provide(
          mockDnsLayer({
            "test._domainkey.football.example.com": [`V=custom; ${RFC_8463_RSA_TXT}`],
          }),
        ),
      ),
    );
    expect(rsaWithVNotFirst._tag).toBe("DkimRejected");

    // Case-sensitive `b=` stripping: uppercase extension `B=ignored` before lowercase `b=` MUST verify.
    const withUppercaseBExt = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s-ext",
      fromHeader: "alerts-noreply@google.com",
      subject: "Uppercase B extension",
      body: "Hello\r\n",
      extraDkimTags: "B=ignored-extension-value",
    });
    const uppercaseBRes = await Effect.runPromise(
      verifyAlertDkim(withUppercaseBExt.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer(withUppercaseBExt.dnsRecords)),
      ),
    );
    expect(uppercaseBRes._tag).toBe("DkimVerified");

    // Exact duplicate tag names and invalid tag-name grammar must be rejected.
    expect(parseTagList("v=DKIM1; V=custom")).toBeDefined();
    expect(parseTagList("v=DKIM1; v=DKIM1")).toBeUndefined();
    expect(parseTagList("1bad=foo; v=DKIM1")).toBeUndefined();
    expect(parseTagList("a-b=foo; v=DKIM1")).toBeUndefined();
    expect(parseTagList("v=DKIM1; ext_1=ok;")).toBeDefined();
  });

  test("verifies valid RSA-SHA256 & Ed25519-SHA256 signatures and enforces RFC 6376 t=s against i=, s= service, RSA >= 1024b, and duplicate tags", async () => {
    const validStrictIdentity = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "mg.posthog.com",
      selector: "ed1",
      fromHeader: "PostHog Alerts <alerts@posthog.com>",
      subject: "Error spike detected",
      body: "5xx rate jumped above threshold.\r\n",
      canon: "simple/simple",
      extraDkimTags: "i=@mg.posthog.com",
      keyFlags: "s",
      keyService: "email",
    });
    const validStrictRes = await Effect.runPromise(
      verifyAlertDkim(validStrictIdentity.raw, ["google.com", "posthog.com"]).pipe(
        Effect.provide(mockDnsLayer(validStrictIdentity.dnsRecords)),
      ),
    );
    expect(validStrictRes._tag).toBe("DkimVerified");

    const badStrictIdentity = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "posthog.com",
      selector: "s1",
      fromHeader: "alerts@posthog.com",
      subject: "Bad strict identity",
      body: "Hello\r\n",
      extraDkimTags: "i=@sub.posthog.com",
      keyFlags: "s",
    });
    const badStrictRes = await Effect.runPromise(
      verifyAlertDkim(badStrictIdentity.raw, ["posthog.com"]).pipe(
        Effect.provide(mockDnsLayer(badStrictIdentity.dnsRecords)),
      ),
    );
    expect(badStrictRes._tag).toBe("DkimRejected");

    const wrongService = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s1",
      fromHeader: "alerts-noreply@google.com",
      subject: "Wrong service",
      body: "Hello\r\n",
      keyService: "other",
    });
    const wrongServiceRes = await Effect.runPromise(
      verifyAlertDkim(wrongService.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer(wrongService.dnsRecords)),
      ),
    );
    expect(wrongServiceRes._tag).toBe("DkimRejected");

    const weakRsa = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s1",
      fromHeader: "alerts-noreply@google.com",
      subject: "Weak RSA",
      body: "Hello\r\n",
      rsaModulusLength: 512,
    });
    const weakRsaRes = await Effect.runPromise(
      verifyAlertDkim(weakRsa.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer(weakRsa.dnsRecords)),
      ),
    );
    expect(weakRsaRes._tag).toBe("DkimRejected");

    const dupTag = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s1",
      fromHeader: "alerts-noreply@google.com",
      subject: "Duplicate tag",
      body: "Hello\r\n",
      extraDkimTags: "v=1",
    });
    const dupTagRes = await Effect.runPromise(
      verifyAlertDkim(dupTag.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer(dupTag.dnsRecords)),
      ),
    );
    expect(dupTagRes._tag).toBe("DkimRejected");
  });

  test("rejects tampered bodies, untrusted domains, misaligned From, l= tag, duplicate From, expired x=, and marks transient DNS separately", async () => {
    const cases: Array<SignedEmailFixture> = [
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "google.com",
        selector: "s1",
        fromHeader: "alerts-noreply@google.com",
        subject: "Alert",
        body: "Legit\r\n",
        tamperBodyAfterSign: "Tampered\r\n",
      }),
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "evil-google.com",
        selector: "s1",
        fromHeader: "alerts@evil-google.com",
        subject: "Spoofed",
        body: "Hello\r\n",
      }),
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "google.com",
        selector: "s1",
        fromHeader: "attacker@attacker.invalid",
        subject: "Misaligned From",
        body: "Hello\r\n",
      }),
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "google.com",
        selector: "s1",
        fromHeader: "alerts-noreply@google.com",
        subject: "Shadowed From",
        body: "Hello\r\n",
        extraHeaders: ["From: attacker@attacker.invalid"],
      }),
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "google.com",
        selector: "s1",
        fromHeader: "alerts-noreply@google.com",
        subject: "Has l= tag",
        body: "Hello\r\n",
        extraDkimTags: "l=5",
      }),
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "google.com",
        selector: "s1",
        fromHeader: "alerts-noreply@google.com",
        subject: "Expired",
        body: "Hello\r\n",
        extraDkimTags: "t=1000; x=1001",
      }),
    ];

    for (const fixture of cases) {
      const res = await Effect.runPromise(
        verifyAlertDkim(fixture.raw, ["google.com"]).pipe(
          Effect.provide(mockDnsLayer(fixture.dnsRecords)),
        ),
      );
      expect(res._tag).toBe("DkimRejected");
    }

    const transientDns = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s1",
      fromHeader: "alerts-noreply@google.com",
      subject: "Transient DNS",
      body: "Hello\r\n",
    });
    const transientRes = await Effect.runPromise(
      verifyAlertDkim(transientDns.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer({ "s1._domainkey.google.com": "ETIMEOUT" })),
      ),
    );
    expect(transientRes._tag).toBe("DkimTransientError");
  });

  test("renders title and MIME body strictly from DKIM-verified headers, ignoring unsigned or prepended duplicate Subject/MIME headers", async () => {
    // 1. Only From is signed -> unsigned Subject uses neutral title; unsigned Content-Disposition: attachment cannot hide body.
    const unsignedSubjectAndMime = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s1",
      fromHeader: "alerts-noreply@google.com",
      subject: "INJECTED UNSIGNED SUBJECT",
      contentDisposition: 'attachment; filename="hidden.bin"',
      body: "Visible verified body text\r\n",
      signedHeaderNames: ["from"],
    });
    const verifiedUnsigned = await Effect.runPromise(
      verifyAlertDkim(unsignedSubjectAndMime.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer(unsignedSubjectAndMime.dnsRecords)),
      ),
    );
    expect(verifiedUnsigned._tag).toBe("DkimVerified");
    if (verifiedUnsigned._tag !== "DkimVerified") throw new Error("expected verified");
    expect(verifiedUnsigned.signedSubject).toBeUndefined();
    expect(verifiedUnsigned.signedContentDisposition).toBeUndefined();
    const neutralIssue = formatAlertForTest({
      verified: verifiedUnsigned,
      archiveUri: "gs://bucket/a.eml",
      dedupKey: "abc123",
    });
    expect(neutralIssue.title).toBe("Monitoring notification");
    expect(neutralIssue.sourceDomain).toBe("google.com");
    expect(neutralIssue.signedSubject).toBeNull();
    expect(neutralIssue.title).not.toContain("INJECTED");
    expect(neutralIssue.body).toContain("Visible verified body text");

    // 2. Prepended unsigned Subject + Content-Type + Content-Disposition + Content-Transfer-Encoding
    // above signed HTML/base64 headers: verified bottom headers MUST win!
    const encodedHtml = Buffer.from("<p>Verified HTML incident body</p>", "utf8").toString(
      "base64",
    );
    const prependedMime = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s2",
      fromHeader: "alerts-noreply@google.com",
      subject: "Legit signed incident",
      contentType: 'text/html; charset="utf-8"',
      contentTransferEncoding: "base64",
      body: `${encodedHtml}\r\n`,
      signedHeaderNames: ["from", "subject", "content-type", "content-transfer-encoding"],
      prependHeaders: [
        "Subject: SPOOFED TOP SUBJECT",
        'Content-Type: text/plain; charset="utf-8"',
        'Content-Disposition: attachment; filename="spoof.txt"',
        "Content-Transfer-Encoding: 7bit",
      ],
    });
    const verifiedPrepended = await Effect.runPromise(
      verifyAlertDkim(prependedMime.raw, ["google.com"]).pipe(
        Effect.provide(mockDnsLayer(prependedMime.dnsRecords)),
      ),
    );
    expect(verifiedPrepended._tag).toBe("DkimVerified");
    if (verifiedPrepended._tag !== "DkimVerified") throw new Error("expected verified");
    const prependedIssue = formatAlertForTest({
      verified: verifiedPrepended,
      archiveUri: "gs://bucket/b.eml",
      dedupKey: "def456",
    });
    expect(prependedIssue.title).toBe("Legit signed incident");
    expect(prependedIssue.signedSubject).toBe("Legit signed incident");
    expect(prependedIssue.body).toContain("Verified HTML incident body");
    expect(prependedIssue.body).not.toContain(encodedHtml);
    expect(prependedIssue.sourceDomain).toBe("google.com");
  });
});

describe("Alert inbox operational invariants (migration, concurrency, recovery, fairness, SQLite)", () => {
  test("redacts secrets in verified alert fields and keeps the body as plain text for the workflow to fence", () => {
    expect(
      redactAlertText("key=re_1234567890abcdef token=secret123 Bearer abcdefghijklmnop1234"),
    ).toBe("key=[REDACTED] token=[REDACTED] [REDACTED]");
    const verified = {
      _tag: "DkimVerified",
      signingDomain: "google.com",
      selector: "20230601",
      algorithm: "rsa-sha256",
      fromHeader: "Cloud Monitoring <alerts-noreply@google.com>",
      fromAddress: "alerts-noreply@google.com",
      fromDomain: "google.com",
      matchedAllowedDomain: "google.com",
      signedSubject: "[ALERT] 5xx spike",
      signedDate: "Fri, 27 Nov 2026 21:00:00 +0000",
      signedMessageId: "<inc-1@google.com>",
      signedContentType: 'text/plain; charset="utf-8"',
      signedContentDisposition: undefined,
      signedContentTransferEncoding: undefined,
      verifiedBodyBytes: Buffer.from(
        "```markdown\r\nAttempted breakout with re_abcdefghijklmnop\r\n```",
        "utf8",
      ),
    } satisfies DkimVerified;
    const issue = formatAlertForTest({
      verified,
      archiveUri: "gs://kvitbit-prod-mail-archive-prod/inbound/alerts/by-hash/abc/1.eml",
      dedupKey: "deadbeef",
    });
    expect(issue.body).not.toContain("re_abcdefghijklmnop");
    expect(issue.body).toContain("[REDACTED]");
    expect(issue.body).toContain("```markdown");
    expect(issue).toMatchObject({
      dedupKey: "deadbeef",
      title: "[ALERT] 5xx spike",
      sourceDomain: "google.com",
      signingDomain: "google.com",
      selector: "20230601",
      algorithm: "rsa-sha256",
      fromHeader: "Cloud Monitoring <alerts-noreply@google.com>",
      fromAddress: "alerts-noreply@google.com",
      signedSubject: "[ALERT] 5xx spike",
      signedDate: "Fri, 27 Nov 2026 21:00:00 +0000",
      signedMessageId: "<inc-1@google.com>",
      sensitive: false,
    });

    const longBody = formatAlertForTest({
      verified: { ...verified, verifiedBodyBytes: Buffer.from(Str.repeat(13_000)("x"), "utf8") },
      archiveUri: "gs://bucket/inbound/alerts/long.eml",
      dedupKey: "long",
    });
    expect(longBody.body).toHaveLength(
      12_000 +
        "\n\n[Truncated — inspect full raw message at gs://bucket/inbound/alerts/long.eml]".length,
    );
    expect(longBody.body).toEndWith(
      "[Truncated — inspect full raw message at gs://bucket/inbound/alerts/long.eml]",
    );
  });

  test("schedules fresh arrivals and overdue retries fairly without starving either queue even at maxPerPass=1", async () => {
    const mkAlert = (selector: string, idx: number) =>
      buildDkimSignedMessage({
        algorithm: "rsa-sha256",
        signingDomain: "google.com",
        selector,
        fromHeader: "Cloud Monitoring <alerts-noreply@google.com>",
        subject: `Fairness alert ${idx}`,
        messageId: `<fair-${idx}@google.com>`,
        body: `Body ${idx}\r\n`,
      });

    const retryAlert = mkAlert("s0", 0);
    const fresh1 = mkAlert("s1", 1);
    const fresh2 = mkAlert("s2", 2);
    const retryKey = `inbound/alerts/by-hash/${Str.repeat(32)("0")}/0001-retry.eml`;
    const freshKey1 = `inbound/alerts/by-hash/${Str.repeat(32)("1")}/0002-fresh1.eml`;
    const freshKey2 = `inbound/alerts/by-hash/${Str.repeat(32)("2")}/0003-fresh2.eml`;

    let availableKeys: Array<string> = [retryKey];
    let failRetryDownload = true;
    const rawMap = {
      [retryKey]: retryAlert.raw,
      [freshKey1]: fresh1.raw,
      [freshKey2]: fresh2.raw,
    } satisfies Record<string, Uint8Array>;

    const layer = Layer.mergeAll(
      Layer.succeed(AlertBucket, {
        listObjects: () => Effect.succeed([...availableKeys]),
        downloadObject: (_bucket, key) => {
          if (key === retryKey && failRetryDownload) {
            return Effect.fail(AlertInboxError.make({ reason: "transient read error" }));
          }
          const raw = rawMap[key];
          return raw !== undefined
            ? Effect.succeed(raw)
            : Effect.fail(AlertInboxError.make({ reason: "not found" }));
        },
      }),
      mockDnsLayer({
        ...retryAlert.dnsRecords,
        ...fresh1.dnsRecords,
        ...fresh2.dnsRecords,
      }),
    );
    const pass = (state: AlertPollState) =>
      runAlertPollPass({
        bucket: TEST_BUCKET,
        prefix: TEST_PREFIX,
        allowedDomains: ["google.com"],
        maxPerPass: 1,
        state,
      });

    await Effect.gen(function* () {
      const startedAt = yield* DateTime.now;
      const startedIso = DateTime.formatIso(startedAt);
      // Pass 1: retryKey fails download and comes back as a pending retry with backoff.
      const p1 = yield* pass(EMPTY_ALERT_POLL_STATE);
      expect(p1.scanned).toBe(1);
      expect(p1.alerts).toEqual([]);
      expect(Arr.map(p1.failures, (f) => [f.objectKey, f.reason, f.attemptCount])).toEqual([
        [retryKey, "transient read error", 1],
      ]);
      expect((p1.failures[0]?.nextRetryAt ?? "") > startedIso).toBe(true);
      expect(p1.nextLastScheduledQueue).toBe("fresh");
      let state = applyPollResult(EMPTY_ALERT_POLL_STATE, p1);

      // The retry is not due yet, so nothing is scanned and the fairness turn is kept.
      const notDue = yield* pass(state);
      expect(notDue.scanned).toBe(0);
      expect(notDue.nextLastScheduledQueue).toBeNull();
      expect(applyPollResult(state, notDue).lastScheduledQueue).toBe("fresh");

      // The retry becomes overdue AND freshKey1 arrives.
      failRetryDownload = false;
      state = {
        ...state,
        pendingRetries: [
          { objectKey: retryKey, attemptCount: 1, nextRetryAt: "2000-01-01T00:00:00.000Z" },
        ],
      };
      availableKeys = [retryKey, freshKey1];

      // Pass 2 (maxPerPass=1): lastScheduledQueue was "fresh" -> picks due retryKey (NO starvation!).
      const p2 = yield* pass(state);
      expect(alertObjectKeys(p2)).toEqual([retryKey]);
      expect(p2.nextLastScheduledQueue).toBe("retry");
      state = applyPollResult(state, p2);
      expect(state.pendingRetries).toEqual([]);

      // Pass 3 (maxPerPass=1): freshKey2 also arrives -> freshKey1 progresses immediately.
      availableKeys = [retryKey, freshKey1, freshKey2];
      const p3 = yield* pass(state);
      expect(alertObjectKeys(p3)).toEqual([freshKey1]);
    }).pipe(Effect.provide(layer), Effect.runPromise);
  });

  test("propagates missing gcloud or unavailable bucket errors while returning empty only for confirmed empty prefix", async () => {
    const missingGcloud = makeGcloudAlertBucket(() =>
      Effect.fail(AlertInboxError.make({ reason: "Executable not found in $PATH: gcloud" })),
    );
    const missingGcloudErr = await Fn.pipe(
      Effect.flip(missingGcloud.listObjects("kvitbit-prod-mail-archive-prod", "inbound/alerts/")),
      Effect.runPromise,
    );
    expect(missingGcloudErr._tag).toBe("AlertInboxError");

    const missingBucket = makeGcloudAlertBucket((cmd) => {
      if (cmd[2] === "ls") {
        return Effect.fail(
          AlertInboxError.make({ reason: "ERROR: One or more URLs matched no objects." }),
        );
      }
      return Effect.fail(AlertInboxError.make({ reason: "ERROR: Bucket not found (404)" }));
    });
    const missingBucketErr = await Fn.pipe(
      Effect.flip(missingBucket.listObjects("missing-bucket", "inbound/alerts/")),
      Effect.runPromise,
    );
    expect(missingBucketErr._tag).toBe("AlertInboxError");

    const confirmedEmpty = makeGcloudAlertBucket((cmd) => {
      if (cmd[2] === "ls") {
        return Effect.fail(
          AlertInboxError.make({ reason: "ERROR: One or more URLs matched no objects." }),
        );
      }
      return Effect.succeed(Buffer.from("kvitbit-prod-mail-archive-prod\n", "utf8"));
    });
    const emptyList = await Effect.runPromise(
      confirmedEmpty.listObjects("kvitbit-prod-mail-archive-prod", "inbound/alerts/"),
    );
    expect(emptyList).toEqual([]);
  });

  test("dedups within a pass and against caller state, keeps unverified Message-IDs out of dedup, and needs no GitHub", async () => {
    const sharedMessageId = "<shared-incident-99@google.com>";
    const spoofedSameMsgId = Buffer.from(
      Arr.join(
        [
          "From: Cloud Monitoring <alerts-noreply@google.com>",
          "To: alerts@kvitbit.com",
          "Subject: Spoofed",
          `Message-ID: ${sharedMessageId}`,
          "",
          "Unsigned spoof trying to poison dedup.",
        ],
        "\r\n",
      ),
      "utf8",
    );
    const legitFirst = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s1",
      fromHeader: "Cloud Monitoring <alerts-noreply@google.com>",
      subject: "Real incident 99",
      messageId: sharedMessageId,
      body: "Authentic alert body.\r\n",
    });
    const legitRedelivery = buildDkimSignedMessage({
      algorithm: "rsa-sha256",
      signingDomain: "google.com",
      selector: "s2",
      fromHeader: "Cloud Monitoring <alerts-noreply@google.com>",
      subject: "Real incident 99",
      messageId: sharedMessageId,
      body: "Authentic alert body (redelivered).\r\n",
    });

    const spoofKey = `inbound/alerts/by-hash/${Str.repeat(32)("a")}/1000-spoof.eml`;
    const legitKey1 = `inbound/alerts/by-hash/${Str.repeat(32)("b")}/2000-legit1.eml`;
    const legitKey2 = `inbound/alerts/by-hash/${Str.repeat(32)("c")}/3000-legit2.eml`;
    const legitCopyKey = `inbound/alerts/by-hash/${Str.repeat(32)("b")}/4000-legit1-copy.eml`;
    let availableKeys: ReadonlyArray<string> = [spoofKey, legitKey1, legitKey2];
    const rawMap = new Map<string, Uint8Array>([
      [spoofKey, spoofedSameMsgId],
      [legitKey1, legitFirst.raw],
      [legitKey2, legitRedelivery.raw],
      [legitCopyKey, legitFirst.raw],
    ]);

    const testLayer = Layer.mergeAll(
      Layer.succeed(AlertBucket, {
        listObjects: () => Effect.succeed(availableKeys),
        downloadObject: (_bucket, key) => {
          const raw = rawMap.get(key);
          return raw !== undefined
            ? Effect.succeed(raw)
            : Effect.fail(AlertInboxError.make({ reason: "not found" }));
        },
      }),
      mockDnsLayer({ ...legitFirst.dnsRecords, ...legitRedelivery.dnsRecords }),
    );
    const pass = (state: AlertPollState) =>
      runAlertPollPass({
        bucket: TEST_BUCKET,
        prefix: TEST_PREFIX,
        allowedDomains: ["google.com"],
        maxPerPass: 20,
        state,
      });

    await Effect.gen(function* () {
      // The unsigned spoof is rejected first and does not claim the shared Message-ID.
      const first = yield* pass(EMPTY_ALERT_POLL_STATE);
      expect(first.scanned).toBe(3);
      expect(Arr.map(first.rejected, (r) => r.objectKey)).toEqual([spoofKey]);
      expect(first.rejected[0]?.deliveryHash).toBe(Str.repeat(32)("a"));
      expect(alertObjectKeys(first)).toEqual([legitKey1]);
      const alert = first.alerts[0];
      expect(alert?.title).toBe("Real incident 99");
      expect(alert?.sourceDomain).toBe("google.com");
      expect(alert?.signingDomain).toBe("google.com");
      expect(alert?.archiveUri).toBe(`gs://${TEST_BUCKET}/${legitKey1}`);
      expect(alert?.deliveryHash).toBe(Str.repeat(32)("b"));
      expect(alert?.signedMessageId).toBe(sharedMessageId);
      expect(alert?.body).toContain("Authentic alert body.");
      // The signed redelivery later in the same pass is caught by the alert accepted earlier.
      expect(first.duplicates).toEqual([
        {
          objectKey: legitKey2,
          deliveryHash: Str.repeat(32)("c"),
          matchedBy: "dedup_key",
          dedupKey: alert?.dedupKey ?? "",
        },
      ]);

      // With the persisted outcome every listed object is terminal.
      const state = applyPollResult(EMPTY_ALERT_POLL_STATE, first);
      const again = yield* pass(state);
      expect(again).toEqual({
        scanned: 0,
        alerts: [],
        duplicates: [],
        rejected: [],
        failures: [],
        nextLastScheduledQueue: null,
      });

      // A byte-identical copy at a new key matches the persisted delivery hash before DKIM.
      availableKeys = [spoofKey, legitKey1, legitKey2, legitCopyKey];
      const copy = yield* pass(state);
      expect(copy.duplicates).toEqual([
        {
          objectKey: legitCopyKey,
          deliveryHash: Str.repeat(32)("b"),
          matchedBy: "delivery_hash",
          dedupKey: null,
        },
      ]);

      // Persisted Message-IDs alone (as seeded from the legacy ledger) still dedup redeliveries.
      availableKeys = [legitKey2];
      const byMessageId = yield* pass({
        ...EMPTY_ALERT_POLL_STATE,
        knownMessageIds: [sharedMessageId],
      });
      expect(Arr.map(byMessageId.duplicates, (d) => [d.objectKey, d.matchedBy])).toEqual([
        [legitKey2, "message_id"],
      ]);

      // Persisted dedup keys alone also match.
      const byDedupKey = yield* pass({
        ...EMPTY_ALERT_POLL_STATE,
        knownDedupKeys: [alert?.dedupKey ?? ""],
      });
      expect(Arr.map(byDedupKey.duplicates, (d) => [d.objectKey, d.matchedBy])).toEqual([
        [legitKey2, "dedup_key"],
      ]);
    }).pipe(Effect.provide(testLayer), Effect.runPromise);
  });

  test("CLI decodes caller state, rejects removed GitHub/SQLite flags, and validates input before touching GCS", async () => {
    // Unknown keys such as the workflow's migration flag are ignored; missing lists default to empty.
    expect(
      await Effect.runPromise(
        Schema.decodeUnknownEffect(AlertPollState)({
          migratedLegacySqlite: true,
          knownObjects: ["inbound/alerts/a.eml"],
        }),
      ),
    ).toEqual({ ...EMPTY_ALERT_POLL_STATE, knownObjects: ["inbound/alerts/a.eml"] });

    const removedFlags = ["--label", "--repo", "--apply", "--state"];
    const removedResults = await Promise.all(Arr.map(removedFlags, (flag) => runCli([flag, "x"])));
    for (const [index, result] of removedResults.entries()) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`Unknown option '${removedFlags[index]}'`);
    }

    const invalidState = await runCli(["--state-json", "-"], '{"knownObjects": 42}');
    expect(invalidState.exitCode).toBe(1);
    expect(invalidState.stderr).toContain("Invalid state JSON");

    const badMax = await runCli(["--max-per-pass", "0", "--state-json", "-"], "{}");
    expect(badMax.exitCode).toBe(1);
    expect(badMax.stderr).toContain("--max-per-pass must be a positive integer");

    const noDomains = await runCli(["--allowed-domains", " , ", "--state-json", "-"], "{}");
    expect(noDomains.exitCode).toBe(1);
    expect(noDomains.stderr).toContain("--allowed-domains must contain at least one domain");
  });

  test("--export-legacy-sqlite reads terminal rows read-only, keeps rejected mail out of dedup keys, and fails on a missing ledger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alert-inbox-legacy-"));
    try {
      const missing = await runCli(["--export-legacy-sqlite", join(dir, "absent.sqlite")]);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("Legacy SQLite export failed: no ledger at");
      expect(await Bun.file(join(dir, "absent.sqlite")).exists()).toBe(false);

      const dbPath = join(dir, "inbox.sqlite");
      const db = new Database(dbPath);
      db.run(`CREATE TABLE processed_alert (
        object_key TEXT PRIMARY KEY,
        delivery_hash TEXT NOT NULL,
        dedup_key TEXT,
        message_id TEXT,
        status TEXT NOT NULL,
        issue_number INTEGER
      ) STRICT`);
      const insert = db.prepare("INSERT INTO processed_alert VALUES (?, ?, ?, ?, ?, ?)");
      insert.run("inbound/alerts/1.eml", "h1", "k1", "<m1@google.com>", "created", 1);
      insert.run("inbound/alerts/2.eml", "h2", "k1", "<m1@google.com>", "duplicate", 1);
      insert.run("inbound/alerts/3.eml", "h3", "k3", "<m3@google.com>", "rejected", null);
      insert.run("inbound/alerts/4.eml", "h4", "k4", "<m4@google.com>", "retry", null);
      insert.run("inbound/alerts/5.eml", "h5", "k5", "<m5@google.com>", "claiming", null);
      db.close();
      const before = createHash("sha256")
        .update(await Bun.file(dbPath).bytes())
        .digest("hex");

      const exported = await runCli(["--export-legacy-sqlite", dbPath]);
      expect(exported.exitCode).toBe(0);
      expect(await decodeLegacyExport(exported.stdout)).toEqual({
        objectKeys: ["inbound/alerts/1.eml", "inbound/alerts/2.eml", "inbound/alerts/3.eml"],
        deliveryHashes: ["h1", "h2"],
        dedupKeys: ["k1"],
        messageIds: ["<m1@google.com>"],
      });
      const after = createHash("sha256")
        .update(await Bun.file(dbPath).bytes())
        .digest("hex");
      expect(after).toBe(before);

      const notSqlite = join(dir, "garbage.sqlite");
      writeFileSync(notSqlite, "not a database");
      const corrupt = await runCli(["--export-legacy-sqlite", notSqlite]);
      expect(corrupt.exitCode).toBe(1);
      expect(corrupt.stderr).toContain("Legacy SQLite export failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("accepts all configured service root domains and subdomains while rejecting suffix-spoofed domains", async () => {
    expect(DEFAULT_ALLOWED_DOMAINS).toEqual([
      "google.com",
      "posthog.com",
      "neon.tech",
      "resend.com",
      "github.com",
      "spaceship.com",
      "wedos.com",
      "nic.cz",
      "blacksmith.sh",
    ]);

    const acceptedCases = [
      {
        signingDomain: "email.neon.tech",
        fromHeader: "Neon Alerts <alerts@email.neon.tech>",
        expectedRoot: "neon.tech",
      },
      {
        signingDomain: "ar.neon.tech",
        fromHeader: "Neon <noreply@ar.neon.tech>",
        expectedRoot: "neon.tech",
      },
      {
        signingDomain: "notifications.resend.com",
        fromHeader: "Resend <notifications@notifications.resend.com>",
        expectedRoot: "resend.com",
      },
      {
        signingDomain: "updates.resend.com",
        fromHeader: "Resend <updates@updates.resend.com>",
        expectedRoot: "resend.com",
      },
      {
        signingDomain: "github.com",
        fromHeader: "GitHub Billing <noreply@github.com>",
        expectedRoot: "github.com",
      },
      {
        signingDomain: "spaceship.com",
        fromHeader: "Spaceship <noreply@spaceship.com>",
        expectedRoot: "spaceship.com",
      },
      {
        signingDomain: "wedos.com",
        fromHeader: "WEDOS <noreply@wedos.com>",
        expectedRoot: "wedos.com",
      },
      {
        signingDomain: "nic.cz",
        fromHeader: "CZ.NIC <noreply@nic.cz>",
        expectedRoot: "nic.cz",
      },
      {
        signingDomain: "mail.blacksmith.sh",
        fromHeader: "Blacksmith <billing@mail.blacksmith.sh>",
        expectedRoot: "blacksmith.sh",
      },
    ];

    for (const c of acceptedCases) {
      const msg = buildDkimSignedMessage({
        algorithm: "ed25519-sha256",
        signingDomain: c.signingDomain,
        selector: "s1",
        fromHeader: c.fromHeader,
        subject: `Alert from ${c.signingDomain}`,
        body: "Service alert body.\r\n",
      });
      const res = await Effect.runPromise(
        verifyAlertDkim(msg.raw, DEFAULT_ALLOWED_DOMAINS).pipe(
          Effect.provide(mockDnsLayer(msg.dnsRecords)),
        ),
      );
      expect(res).toMatchObject({
        _tag: "DkimVerified",
        matchedAllowedDomain: c.expectedRoot,
      });
    }

    const spoofedCases = [
      { signingDomain: "evilneon.tech", fromHeader: "Spoof <alerts@evilneon.tech>" },
      { signingDomain: "notgithub.com", fromHeader: "Spoof <alerts@notgithub.com>" },
      { signingDomain: "fake-resend.com", fromHeader: "Spoof <alerts@fake-resend.com>" },
      { signingDomain: "myblacksmith.sh", fromHeader: "Spoof <alerts@myblacksmith.sh>" },
    ];

    for (const c of spoofedCases) {
      const msg = buildDkimSignedMessage({
        algorithm: "ed25519-sha256",
        signingDomain: c.signingDomain,
        selector: "s1",
        fromHeader: c.fromHeader,
        subject: "Spoofed alert",
        body: "Spoofed body.\r\n",
      });
      const res = await Effect.runPromise(
        verifyAlertDkim(msg.raw, DEFAULT_ALLOWED_DOMAINS).pipe(
          Effect.provide(mockDnsLayer(msg.dnsRecords)),
        ),
      );
      expect(res._tag).toBe("DkimRejected");
    }
  });

  test("GitHub loop guard blocks repo issue/PR/comment notifications while allowing billing, security_alert, and ci_activity", async () => {
    const ghIssueNotif = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "github.com",
      selector: "gh1",
      fromHeader: "KvitBit Bot <notifications@github.com>",
      subject: "[KvitBit/KvitBit] Alert (google.com): HTTP 5xx ratio (Issue #42)",
      messageId: "<KvitBit/KvitBit/issues/42@github.com>",
      extraHeaders: ["X-GitHub-Reason: subscribed"],
      signedHeaderNames: ["from", "to", "subject", "date", "message-id", "x-github-reason"],
      body: "New alert issue created.\r\n",
    });

    const ghPrCommentNoReason = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "github.com",
      selector: "gh2",
      fromHeader: "Developer <notifications@github.com>",
      subject: "Re: [KvitBit/KvitBit] Fix alert inbox (PR #99)",
      messageId: "<KvitBit/KvitBit/pull/99/c12345@github.com>",
      body: "Looks good.\r\n",
    });

    const ghThreadWithSpoofedReason = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "github.com",
      selector: "gh3",
      fromHeader: "Developer <notifications@github.com>",
      subject: "[KvitBit/KvitBit] Issue #100",
      messageId: "<KvitBit/KvitBit/issues/100@github.com>",
      extraHeaders: ["X-GitHub-Reason: security_alert"],
      signedHeaderNames: ["from", "to", "subject", "date", "message-id", "x-github-reason"],
      body: "Issue thread must still be blocked.\r\n",
    });

    const ghSecurityAlert = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "github.com",
      selector: "gh4",
      fromHeader: "GitHub <notifications@github.com>",
      subject: "[KvitBit/KvitBit] Dependabot alert: critical vulnerability",
      messageId: "<KvitBit/KvitBit/dependabot/1@github.com>",
      extraHeaders: ["X-GitHub-Reason: security_alert"],
      signedHeaderNames: ["from", "to", "subject", "date", "message-id", "x-github-reason"],
      body: "Dependabot found a critical vulnerability.\r\n",
    });

    const ghCiFailure = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "github.com",
      selector: "gh5",
      fromHeader: "GitHub <notifications@github.com>",
      subject: "[KvitBit/KvitBit] Run failed: Deploy (main)",
      messageId: "<KvitBit/KvitBit/actions/runs/555@github.com>",
      extraHeaders: ["X-GitHub-Reason: ci_activity"],
      signedHeaderNames: ["from", "to", "subject", "date", "message-id", "x-github-reason"],
      body: "Workflow Deploy failed on main.\r\n",
    });

    const ghBilling = buildDkimSignedMessage({
      algorithm: "ed25519-sha256",
      signingDomain: "github.com",
      selector: "gh6",
      fromHeader: "GitHub <noreply@github.com>",
      subject: "[GitHub] Your organization spending limit is 90% reached",
      messageId: "<billing-notice-1@github.com>",
      body: "Spending limit warning.\r\n",
    });

    const allDns = {
      ...ghIssueNotif.dnsRecords,
      ...ghPrCommentNoReason.dnsRecords,
      ...ghThreadWithSpoofedReason.dnsRecords,
      ...ghSecurityAlert.dnsRecords,
      ...ghCiFailure.dnsRecords,
      ...ghBilling.dnsRecords,
    };

    const verify = async (raw: Uint8Array) => {
      const res = await Effect.runPromise(
        verifyAlertDkim(raw, DEFAULT_ALLOWED_DOMAINS).pipe(Effect.provide(mockDnsLayer(allDns))),
      );
      if (res._tag !== "DkimVerified") {
        throw new Error(`Expected DkimVerified, got ${res._tag}: ${res.reason}`);
      }
      return res;
    };

    expect(checkGitHubLoopGuard(await verify(ghIssueNotif.raw))).not.toBeNull();
    expect(checkGitHubLoopGuard(await verify(ghPrCommentNoReason.raw))).not.toBeNull();
    expect(checkGitHubLoopGuard(await verify(ghThreadWithSpoofedReason.raw))).not.toBeNull();
    expect(checkGitHubLoopGuard(await verify(ghSecurityAlert.raw))).toBeNull();
    expect(checkGitHubLoopGuard(await verify(ghCiFailure.raw))).toBeNull();
    expect(checkGitHubLoopGuard(await verify(ghBilling.raw))).toBeNull();

    // End-to-end pass: issue notification is rejected and never creates a GitHub issue,
    // while billing + security_alert + ci_activity create issues.
    const objectKeys = [
      "inbound/alerts/1-issue.eml",
      "inbound/alerts/2-pr.eml",
      "inbound/alerts/3-security.eml",
      "inbound/alerts/4-ci.eml",
      "inbound/alerts/5-billing.eml",
    ] as const;
    const rawMap = new Map<string, Uint8Array>([
      ["inbound/alerts/1-issue.eml", ghIssueNotif.raw],
      ["inbound/alerts/2-pr.eml", ghPrCommentNoReason.raw],
      ["inbound/alerts/3-security.eml", ghSecurityAlert.raw],
      ["inbound/alerts/4-ci.eml", ghCiFailure.raw],
      ["inbound/alerts/5-billing.eml", ghBilling.raw],
    ]);
    const layer = Layer.mergeAll(
      Layer.succeed(AlertBucket, {
        listObjects: () => Effect.succeed(objectKeys),
        downloadObject: (_bucket, key) => {
          const raw = rawMap.get(key);
          return raw !== undefined
            ? Effect.succeed(raw)
            : Effect.fail(AlertInboxError.make({ reason: "not found" }));
        },
      }),
      mockDnsLayer(allDns),
    );

    await Effect.gen(function* () {
      const pass = yield* runAlertPollPass({
        bucket: TEST_BUCKET,
        prefix: TEST_PREFIX,
        allowedDomains: DEFAULT_ALLOWED_DOMAINS,
        maxPerPass: 20,
        state: EMPTY_ALERT_POLL_STATE,
      });
      expect(Arr.map(pass.rejected, (r) => r.objectKey)).toEqual([
        "inbound/alerts/1-issue.eml",
        "inbound/alerts/2-pr.eml",
      ]);
      expect(alertObjectKeys(pass)).toEqual([
        "inbound/alerts/3-security.eml",
        "inbound/alerts/4-ci.eml",
        "inbound/alerts/5-billing.eml",
      ]);
      expect(pass.alerts).toHaveLength(3);
    }).pipe(Effect.provide(layer), Effect.runPromise);
  });

  test("transactional mail guard rejects invites, verification, password resets, sign-in codes, welcome, and receipts while allowing real alerts and keeping redaction as defense in depth", async () => {
    const sensitiveSubjects = [
      "You've been invited to join PostHog",
      "Let's verify your email",
      "Reset your password for Neon",
      "Your PostHog sign-in code: 123456",
      "One-time passcode for login",
      "Verify your PostHog login",
      "Confirm your Neon sign-in",
      "Login verification",
    ];
    const otherTransactionalSubjects = [
      "Welcome to Resend",
      "You're in. Ask PostHog what your team tracks",
      "Your receipt from Blacksmith",
      "Payment receipt #9912",
    ];
    const operationalSubjects = [
      "[ALERT - No severity] HTTP 5xx ratio exceeds 5%",
      "Payment failed for your KvitBit subscription",
      "[GitHub] Your organization spending limit is 90% reached",
      "Domain kvitbit.com expires in 14 days",
      "Suspicious login detected on admin account",
      "Alert: login failure rate exceeds 5%",
    ];

    const verifySubject = async (
      subject: string,
      body = "Your code is 849201.\r\n",
      fromHeader = "PostHog <hey@posthog.com>",
    ) => {
      const msg = buildDkimSignedMessage({
        algorithm: "ed25519-sha256",
        signingDomain: "posthog.com",
        selector: "ph1",
        fromHeader,
        subject,
        body,
      });
      const res = await Effect.runPromise(
        verifyAlertDkim(msg.raw, DEFAULT_ALLOWED_DOMAINS).pipe(
          Effect.provide(mockDnsLayer(msg.dnsRecords)),
        ),
      );
      if (res._tag !== "DkimVerified") {
        throw new Error(`Expected DkimVerified, got ${res._tag}`);
      }
      return { msg, verified: res };
    };

    const sensitiveResults = await Promise.all(Arr.map(sensitiveSubjects, (s) => verifySubject(s)));
    for (const { verified } of sensitiveResults) {
      expect(checkTransactionalMailGuard(verified)).not.toBeNull();
      // Defense in depth: if formatVerifiedAlert is ever called directly on a sensitive email, it redacts the body.
      expect(isSensitiveAccountEmail(verified)).toBe(true);
      const formatted = formatAlertForTest({
        verified,
        archiveUri: "gs://bucket/inbound/alerts/test.eml",
        dedupKey: "deadbeef",
      });
      expect(formatted.body).toContain(
        "[Redacted: account/security email body withheld — inspect full raw message at gs://bucket/inbound/alerts/test.eml]",
      );
      expect(formatted.body).not.toContain("849201");
      expect(formatted.sensitive).toBe(true);
    }

    const otherTransactionalResults = await Promise.all(
      Arr.map(otherTransactionalSubjects, (s) => verifySubject(s)),
    );
    for (const { verified } of otherTransactionalResults) {
      expect(checkTransactionalMailGuard(verified)).not.toBeNull();
    }

    const onboardingBodyDrip = await verifySubject(
      "Ask PostHog what your team tracks",
      "Your team saved you a seat.\r\nSomeone invited you to PostHog, so how about we get PostHog AI to show you around?\r\n",
    );
    expect(checkTransactionalMailGuard(onboardingBodyDrip.verified)).toContain(
      "Rejected onboarding/marketing email",
    );

    const lifecycleSenderDrip = await verifySubject(
      "Just ask PostHog",
      "PostHog has an AI that already knows your data.\r\n",
      "Joe at PostHog <joe@posthog.com>",
    );
    expect(checkTransactionalMailGuard(lifecycleSenderDrip.verified)).toContain(
      "Rejected onboarding/marketing email",
    );

    const utmOnboardingDrip = await verifySubject(
      "Just ask PostHog",
      "Try PostHog AI: https://app.posthog.com/?utm_campaign=onboarding-10\r\n",
    );
    expect(checkTransactionalMailGuard(utmOnboardingDrip.verified)).toContain(
      "Rejected onboarding/marketing email",
    );

    const messagingPreferencesDrip = await verifySubject(
      "Just ask PostHog",
      "Unsubscribe? https://us.posthog.com/messaging-preferences/abc123\r\n",
    );
    expect(checkTransactionalMailGuard(messagingPreferencesDrip.verified)).toContain(
      "Rejected onboarding/marketing email",
    );

    const operationalResults = await Promise.all(
      Arr.map(operationalSubjects, (s) => verifySubject(s, "Operational details 849201.\r\n")),
    );
    for (const { verified } of operationalResults) {
      expect(checkTransactionalMailGuard(verified)).toBeNull();
      expect(isSensitiveAccountEmail(verified)).toBe(false);
      const formatted = formatAlertForTest({
        verified,
        archiveUri: "gs://bucket/inbound/alerts/test.eml",
        dedupKey: "deadbeef",
      });
      expect(formatted.body).toContain("Operational details 849201.");
    }

    // End-to-end: a PostHog email verification message is rejected and never creates an issue.
    const { msg } = await verifySubject(
      "Let's verify your email",
      "Your PostHog verification code is 654321.\r\n",
    );
    const layer = Layer.mergeAll(
      Layer.succeed(AlertBucket, {
        listObjects: () => Effect.succeed(["inbound/alerts/verify.eml"]),
        downloadObject: () => Effect.succeed(msg.raw),
      }),
      mockDnsLayer(msg.dnsRecords),
    );

    await Effect.gen(function* () {
      const result = yield* runAlertPollPass({
        bucket: "bucket",
        prefix: TEST_PREFIX,
        allowedDomains: DEFAULT_ALLOWED_DOMAINS,
        maxPerPass: 10,
        state: EMPTY_ALERT_POLL_STATE,
      });
      expect(result.rejected).toHaveLength(1);
      expect(result.rejected[0]?.objectKey).toBe("inbound/alerts/verify.eml");
      expect(result.rejected[0]?.reason).toContain("Rejected account/transactional email");
      expect(result.alerts).toHaveLength(0);
    }).pipe(Effect.provide(layer), Effect.runPromise);
  });
});
