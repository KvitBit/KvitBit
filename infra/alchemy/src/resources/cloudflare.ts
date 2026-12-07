import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { InputProps } from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import { retain } from "alchemy/RemovalPolicy";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type KvitbitEdgeConfig, type KvitbitStackConfig, resourceNames } from "../config";
import { declareCloudflareRule } from "./cloudflare-rule";
import {
  findResendRecord,
  formatCloudDnsTxt,
  githubOrgVerificationTxt,
  siteVerificationTxt,
  unquoteResendTxt,
} from "./dns";
import type { ResendDomain } from "./resend";

const wwwPrefix = /^www\./;
const edgeHosts = (domain: string) =>
  wwwPrefix.test(domain) ? [domain] : [domain, `www.${domain}`];

export const cloudflareWorkerDomain = ({
  canonicalHost,
  domains,
}: {
  canonicalHost: string;
  domains: readonly string[];
}) => ({
  name: canonicalHost,
  redirects: Arr.filter(
    [...new Set(Arr.flatMap(domains, edgeHosts))],
    (host) => host !== canonicalHost,
  ),
});

const originUrl = (uri: Output.Output<string | undefined>) =>
  uri.pipe(
    Output.mapEffect((value) => {
      const url = value === undefined ? null : URL.parse(value);
      return url?.protocol === "https:" && Str.endsWith(".run.app")(url.hostname)
        ? Effect.succeed(url.origin)
        : Effect.die(new Error("KvitbitServer returned no HTTPS run.app service URI"));
    }),
  );

export const declareCloudflareEdge = Effect.fn("KvitbitStack.declareCloudflareEdge")(function* (
  config: KvitbitStackConfig,
  edge: KvitbitEdgeConfig,
  uri: Output.Output<string | undefined>,
) {
  const canonicalHost = new URL(config.appOrigin ?? "").hostname;
  const worker = yield* Cloudflare.Worker("CloudflareEdgeWorker", {
    name: `${resourceNames(config).prefix}-edge`,
    main: fileURLToPath(new URL("../cloudflare/worker.ts", import.meta.url)),
    workersDev: { enabled: false, previewsEnabled: false },
    domain: cloudflareWorkerDomain({ canonicalHost, domains: edge.domains }),
    observability: { enabled: false },
    env: {
      ORIGIN: originUrl(uri),
      KVITBIT_EDGE_ORIGIN_SECRET: Config.schema(
        Schema.Redacted(Schema.NonEmptyString),
        "KVITBIT_EDGE_ORIGIN_SECRET",
      ),
      STATIC_CACHE_ENABLED: String(edge.staticCdnEnabled),
    },
  });
  return { workerUrl: worker.url };
});

const mxPattern = /^(\d+)\s+(\S+)$/;
const trailingDot = /\.$/;
const withoutTrailingDot = Str.replace(trailingDot, "");

const parseMx = (value: string) => {
  const fields = mxPattern.exec(Str.trim(value));
  const priority = fields?.[1];
  const target = fields?.[2];
  return priority === undefined || target === undefined
    ? Effect.die(new Error("Invalid mail MX record"))
    : Effect.succeed({ content: withoutTrailingDot(target), priority: Number(priority) });
};

type RecordInZone<P> = P extends unknown ? Omit<P, "zoneId" | "ttl"> : never;

const recordsForZone = (domain: string) => {
  const zone = Cloudflare.Zone.Zone.lookup({ name: domain });
  return (suffix: string, props: RecordInZone<InputProps<Cloudflare.DNS.RecordProps>>) =>
    Cloudflare.DNS.Record(`CloudflareDns-${domain}-${suffix}`, {
      zoneId: zone.zoneId,
      ttl: 300,
      ...props,
    }).pipe(adopt(), retain());
};

const declareZoneControls = Effect.fnUntraced(function* (
  domain: string,
  config: KvitbitStackConfig,
  edge: KvitbitEdgeConfig,
  hostsInZone: readonly string[],
) {
  const zone = Cloudflare.Zone.Zone.lookup({ name: domain });
  const stage = config.stage;
  yield* Cloudflare.Zone.Setting(`Cloudflare-${domain}-AlwaysUseHttps`, {
    zoneId: zone.zoneId,
    settingId: "always_use_https",
    value: "on",
  });
  yield* Cloudflare.Zone.Setting(`Cloudflare-${domain}-SslStrict`, {
    zoneId: zone.zoneId,
    settingId: "ssl",
    value: "strict",
  });
  const hosts = `http.host in {${Arr.join(
    Arr.map(hostsInZone, (host) => `"${host}"`),
    " ",
  )}}`;
  yield* declareCloudflareRule(`Cloudflare-${domain}-AuthRateLimit`)({
    zoneId: zone.zoneId,
    phase: "http_ratelimit",
    rule: {
      ref: `kvitbit_${stage}_auth_rate_limit`,
      description: "Kvitbit authentication rate limit",
      expression:
        '(http.request.uri.path eq "/api/auth" or starts_with(http.request.uri.path, "/api/auth/"))',
      action: "block",
      ratelimit: {
        characteristics: ["cf.colo.id", "ip.src"],
        period: 10,
        requests_per_period: 10,
        mitigation_timeout: 10,
      },
    },
  });
  yield* declareCloudflareRule(`Cloudflare-${domain}-StaticCache`)({
    zoneId: zone.zoneId,
    phase: "http_request_cache_settings",
    rule: {
      ref: `kvitbit_${stage}_static_cache`,
      description: "Kvitbit static assets",
      expression: `(${hosts} and http.request.method in {"GET" "HEAD"} and (starts_with(http.request.uri.path, "/assets/") or starts_with(http.request.uri.path, "/fonts/") or starts_with(http.request.uri.path, "/app/_expo/static/")))`,
      action: "set_cache_settings",
      action_parameters: { cache: edge.staticCdnEnabled },
    },
  });
});

const owningZone = (host: string, zones: readonly string[]) =>
  Arr.reduce(zones, "", (best, zone) =>
    zone.length > best.length && (host === zone || Str.endsWith(`.${zone}`)(host)) ? zone : best,
  ) || Str.replace(wwwPrefix, "")(host);

export const cloudflareEdgeCaaRecords = [
  { suffix: "CaaGoogle", content: { flags: 0, tag: "issue", value: "pki.goog" } },
  { suffix: "CaaLetsEncrypt", content: { flags: 0, tag: "issue", value: "letsencrypt.org" } },
] as const;

export const declareCloudflareDns = Effect.fn("KvitbitStack.declareCloudflareDns")(function* (
  config: KvitbitStackConfig,
  edge: KvitbitEdgeConfig,
  mailIp: Output.Output<string | undefined> | undefined,
  resendRecords: ResendDomain["records"] | undefined,
) {
  const edgeZones = groupEdgeHosts(edge.domains, config.dnsZones);
  for (const domain of new Set([...config.dnsZones, ...edgeZones.keys()])) {
    const record = recordsForZone(domain);
    yield* declareVerificationDns(domain, record);
    const hosts = edgeZones.get(domain);
    if (hosts !== undefined) {
      yield* declareZoneControls(domain, config, edge, [...hosts]);
      // Cloudflare's DNS API rejects CAA writes without structured data.flags.
      for (const caa of cloudflareEdgeCaaRecords) {
        yield* record(caa.suffix, { name: domain, type: "CAA", content: caa.content });
      }
    }
    if (domain === config.mail?.domain) {
      yield* declareCloudflareMailDns(config.mail, record, mailIp, resendRecords);
    }
  }
});

const declareVerificationDns = Effect.fnUntraced(function* (
  domain: string,
  record: ReturnType<typeof recordsForZone>,
) {
  const site = siteVerificationTxt(domain);
  if (site !== undefined) {
    yield* record("SiteVerification", {
      name: domain,
      type: "TXT",
      content: formatCloudDnsTxt(site),
    });
  }
  const github = githubOrgVerificationTxt(domain);
  if (github !== undefined) {
    yield* record("GitHubOrgVerification", {
      name: github.name,
      type: "TXT",
      content: formatCloudDnsTxt(github.value),
    });
  }
});

const groupEdgeHosts = (hosts: readonly string[], zones: readonly string[]) => {
  const groups = new Map<string, Set<string>>();
  for (const host of hosts) {
    const zone = owningZone(host, zones);
    const members = groups.get(zone) ?? new Set<string>();
    for (const alias of edgeHosts(host)) members.add(alias);
    groups.set(zone, members);
  }
  return groups;
};

const declareCloudflareMailDns = Effect.fnUntraced(function* (
  mail: NonNullable<KvitbitStackConfig["mail"]>,
  record: ReturnType<typeof recordsForZone>,
  mailIp: Output.Output<string | undefined> | undefined,
  resendRecords: ResendDomain["records"] | undefined,
) {
  const { domain } = mail;
  if (mailIp !== undefined) {
    yield* record("MailMxA", {
      type: "A",
      name: mail.mxHost,
      proxied: false,
      content: mailIp.pipe(
        Output.mapEffect((ip) =>
          ip !== undefined && ip !== ""
            ? Effect.succeed(ip)
            : Effect.die(new Error("KvitbitMailAddress has no IPv4 address")),
        ),
      ),
    });
    yield* record("ApexMx", {
      name: domain,
      type: "MX",
      content: withoutTrailingDot(mail.mxHost),
      priority: 10,
    });
  }
  for (const [id, name, content] of [
    ["ApexSpf", domain, mail.apexSpfTxt],
    ["Dmarc", `_dmarc.${domain}`, mail.dmarcTxt],
  ] as const) {
    if (content !== undefined)
      yield* record(id, {
        name,
        type: "TXT",
        content: formatCloudDnsTxt(unquoteResendTxt(content)),
      });
  }
  yield* declareCloudflareResendDns(mail, record, resendRecords);
});

const declareCloudflareResendDns = Effect.fnUntraced(function* (
  mail: NonNullable<KvitbitStackConfig["mail"]>,
  record: ReturnType<typeof recordsForZone>,
  resendRecords: ResendDomain["records"] | undefined,
) {
  const { domain } = mail;
  const send = `send.${domain}`;
  if (resendRecords === undefined) {
    if (mail.resendSendMx !== undefined) {
      const mx = yield* parseMx(mail.resendSendMx);
      yield* record("ResendSendMx", { type: "MX", name: send, ...mx });
    }
  } else {
    const lookup = (name: string, type: "CNAME" | "MX" | "TXT") =>
      resendRecords.pipe(
        Output.mapEffect((records) =>
          findResendRecord({ records, dnsName: `${domain}.`, name: `${name}.`, type }),
        ),
      );
    const mx = lookup(send, "MX");
    yield* record("ResendSendMx", {
      type: "MX",
      name: send,
      content: mx.pipe(Output.map((entry) => withoutTrailingDot(entry.value))),
      priority: mx.pipe(
        Output.mapEffect((entry) =>
          entry.priority === undefined
            ? Effect.die(new Error("Missing Resend MX priority"))
            : Effect.succeed(entry.priority),
        ),
      ),
    });
    const rsend = `rsend.${domain}`;
    yield* record("ResendRsend", {
      type: "CNAME",
      name: rsend,
      proxied: false,
      content: lookup(rsend, "CNAME").pipe(Output.map((entry) => withoutTrailingDot(entry.value))),
    });
  }
  for (const [id, name, fallback] of [
    ["ResendDkim", `resend._domainkey.${domain}`, mail.resendDkimTxt],
    ["ResendSendSpf", send, mail.resendSendSpfTxt],
  ] as const) {
    const content = resendTxtContent({ domain, name, fallback, resendRecords });
    if (content !== undefined) yield* record(id, { type: "TXT", name, content });
  }
});

const resendTxtContent = ({
  domain,
  name,
  fallback,
  resendRecords,
}: {
  domain: string;
  name: string;
  fallback: string | undefined;
  resendRecords: ResendDomain["records"] | undefined;
}) =>
  resendRecords?.pipe(
    Output.mapEffect((records) =>
      findResendRecord({ records, dnsName: `${domain}.`, name: `${name}.`, type: "TXT" }),
    ),
    Output.map((entry) => formatCloudDnsTxt(unquoteResendTxt(entry.value))),
  ) ?? (fallback === undefined ? undefined : formatCloudDnsTxt(unquoteResendTxt(fallback)));
