// Alchemy resource names and instance props need a synchronous SHA-256. Effect Digest is asynchronous.

import { createHash } from "node:crypto";
import * as DNS from "@alchemy.run/gcp/DNS";
import { ProjectService } from "@alchemy.run/gcp/ServiceUsage";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import { retain } from "alchemy/RemovalPolicy";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  type KvitbitMailConfig,
  type KvitbitStackConfig,
  resourceNames,
  stackLabels,
} from "../config";

import type { ResendDnsRecord, ResendDomain } from "./resend";

const matchPattern = /^(\d+)\s+(\S+)$/;

export const siteVerificationTxt = (domain: string) =>
  domain === "kvitbit.com"
    ? "google-site-verification=3ZnEAwO8Fo8C69T3gXoCj4-cw8uAlnP7CRx_qwoYHTc"
    : undefined;

// GitHub verifies the KvitBit organization's domain through this TXT record.
export const githubOrgVerificationTxt = (domain: string) =>
  domain === "kvitbit.com" ? { name: `_gh-kvitbit-o.${domain}`, value: "977beb1abf" } : undefined;

const zoneNameFor = (prefix: string, domain: string) => {
  const slug = Str.replaceAll(".", "-")(domain);
  const hash = Str.slice(0, 12)(createHash("sha256").update(domain).digest("hex"));
  return `${prefix}-${Str.slice(0, 63 - prefix.length - hash.length - 2)(slug)}-${hash}`;
};

/**
 * Formats a raw TXT value for Google Cloud DNS `rrdatas`.
 *
 * Splits strings exceeding the RFC 1035 255-byte per-string limit (such as 2048-bit
 * DKIM public keys) into adjacent quoted chunks separated by spaces, escaping embedded
 * backslashes and double quotes.
 */
export const formatCloudDnsTxt = (raw: string): string => {
  const chunks: Array<string> = [];
  let current = "";
  let currentBytes = 0;

  for (const ch of raw) {
    const escaped = ch === "\\" || ch === '"' ? `\\${ch}` : ch;
    const charBytes = Buffer.byteLength(ch, "utf8");
    if (currentBytes + charBytes > 255) {
      chunks.push(`"${current}"`);
      current = escaped;
      currentBytes = charBytes;
    } else {
      current += escaped;
      currentBytes += charBytes;
    }
  }
  chunks.push(`"${current}"`);
  return Arr.join(chunks, " ");
};

export const normalizeMxRrdata = (raw: string): string => {
  const trimmed = Str.trim(raw);
  const match = Option.getOrNull(Str.match(matchPattern)(trimmed));
  if (!(match !== null)) return trimmed;
  const priority = match[1];
  const host = Str.toLowerCase(match[2] ?? "");
  const fqdn = Str.endsWith(".")(host) ? host : `${host}.`;
  return `${priority} ${fqdn}`;
};

/** Logical ID of the Cloud DNS API service, which the GCP edge's zones wait on. */
export const CLOUD_DNS_API_ID = "CloudDnsApi";

/** Enables Cloud DNS for the GCP edge. A Cloudflare cutover retires it with the zones. */
export const declareCloudDnsApi = Effect.fn("KvitbitStack.declareCloudDnsApi")(function* (
  config: KvitbitStackConfig,
) {
  const api = yield* ProjectService(CLOUD_DNS_API_ID, {
    project: config.projectId,
    service: "dns.googleapis.com",
  });
  return api.state;
});

export const declareKvitbitDns = Effect.fn("KvitbitStack.declareDns")(function* (
  config: KvitbitStackConfig,
  dnsApiReady: Output.Output<string | undefined>,
  edgeIpAddress: Output.Output<string | undefined> | undefined,
  mailIpAddress?: Output.Output<string | undefined> | undefined,
  resendRecords?: ResendDomain["records"],
) {
  const { prefix } = resourceNames(config);
  const nameServers: Record<string, Output.Output<ReadonlyArray<string>, never>> = {};
  const edgeAddressData = addressData(
    edgeIpAddress,
    "EdgeAddress has no IPv4 address for the Cloud DNS A records",
  );
  const mailAddressData = addressData(
    mailIpAddress,
    "KvitbitMailAddress has no IPv4 address for the Cloud DNS MX A record",
  );

  for (const domain of config.dnsZones) {
    nameServers[domain] = yield* declareDnsZone(
      config,
      domain,
      dnsApiReady,
      prefix,
      edgeAddressData,
      mailAddressData,
      resendRecords,
    );
  }
  return nameServers;
});

const addressData = (ip: Output.Output<string | undefined> | undefined, missingAddress: string) =>
  ip?.pipe(
    Output.mapEffect((address) =>
      address === undefined || address === ""
        ? Effect.die(new Error(missingAddress))
        : Effect.succeed([address]),
    ),
  );

type AddressData = ReturnType<typeof addressData>;

const declareDnsZone = Effect.fnUntraced(function* (
  config: KvitbitStackConfig,
  domain: string,
  dnsApiReady: Output.Output<string | undefined>,
  prefix: string,
  edgeAddressData: AddressData,
  mailAddressData: AddressData,
  resendRecords?: ResendDomain["records"],
) {
  const id = `DnsZone-${domain}`;
  const dnsName = `${domain}.`;
  const zone = yield* DNS.ManagedZone(id, {
    // A fresh plan must wait for API activation before reading or creating the zone.
    zoneName: dnsApiReady.pipe(Output.map(() => zoneNameFor(prefix, domain))),
    dnsName,
    description: `Kvitbit ${config.stage} public DNS for ${domain}`,
    visibility: "public",
    labels: stackLabels(config),
  }).pipe(adopt(), retain());
  const record = zoneRecords(id, zone.zoneName);

  if (edgeAddressData !== undefined) {
    yield* record("ApexA", dnsName, "A", edgeAddressData);
    yield* record("WwwA", `www.${dnsName}`, "A", edgeAddressData);
    yield* record("ApexCaa", dnsName, "CAA", ['0 issue "pki.goog"', '0 issue "letsencrypt.org"']);
  }
  if (config.mail !== undefined && domain === config.mail.domain) {
    yield* declareMailRecords(record, dnsName, config.mail, mailAddressData, resendRecords);
  }
  yield* declareTxtRecords(record, config, domain);
  return zone.nameServers;
});

const declareTxtRecords = Effect.fnUntraced(function* (
  record: ReturnType<typeof zoneRecords>,
  config: KvitbitStackConfig,
  domain: string,
) {
  const apexTxt = Arr.filter(
    [
      domain === config.mail?.domain ? config.mail.apexSpfTxt : undefined,
      siteVerificationTxt(domain),
    ],
    (value) => value !== undefined,
  );
  if (apexTxt.length > 0) {
    yield* record("ApexSpfTxt", `${domain}.`, "TXT", Arr.map(apexTxt, formatCloudDnsTxt));
  }
  const github = githubOrgVerificationTxt(domain);
  if (github !== undefined) {
    yield* record("GitHubOrgVerificationTxt", `${github.name}.`, "TXT", [
      formatCloudDnsTxt(github.value),
    ]);
  }
});

const zoneRecords =
  (id: string, managedZone: DNS.ManagedZone["zoneName"]) =>
  (
    suffix: string,
    name: string,
    type: "A" | "CAA" | "CNAME" | "MX" | "TXT",
    rrdatas: Array<string> | NonNullable<AddressData>,
  ) =>
    DNS.ResourceRecordSet(`${id}-${suffix}`, { managedZone, name, type, ttl: 300, rrdatas }).pipe(
      retain(),
    );

const declareMailRecords = Effect.fnUntraced(function* (
  record: ReturnType<typeof zoneRecords>,
  dnsName: string,
  mail: KvitbitMailConfig,
  mailAddressData: AddressData,
  resendRecords?: ResendDomain["records"],
) {
  if (mailAddressData !== undefined) {
    yield* record("MailMxA", `${mail.mxHost}.`, "A", mailAddressData);
    yield* record("ApexMx", dnsName, "MX", [`10 ${mail.mxHost}.`]);
  }
  const authRecords = [
    ["ResendDkimTxt", `resend._domainkey.${dnsName}`, "TXT", mail.resendDkimTxt],
    ["ResendSendMx", `send.${dnsName}`, "MX", mail.resendSendMx],
    ["ResendSendSpfTxt", `send.${dnsName}`, "TXT", mail.resendSendSpfTxt],
    ["ResendRsendCname", `rsend.${dnsName}`, "CNAME", undefined],
    ["DmarcTxt", `_dmarc.${dnsName}`, "TXT", mail.dmarcTxt],
  ] as const;
  for (const [suffix, name, type, value] of authRecords) {
    if (resendRecords !== undefined && suffix !== "DmarcTxt") {
      const data = resendRecordData(resendRecords, dnsName, name, type);
      yield* record(suffix, name, type, data);
      continue;
    }
    if (value === undefined) continue;
    const rrdata = type === "MX" ? normalizeMxRrdata(value) : formatCloudDnsTxt(value);
    yield* record(suffix, name, type, [rrdata]);
  }
});

const resendRecordData = (
  resendRecords: ResendDomain["records"],
  dnsName: string,
  name: string,
  type: "CNAME" | "MX" | "TXT",
) =>
  resendRecords.pipe(
    Output.mapEffect((records) =>
      findResendRecord({ records, dnsName, name, type }).pipe(
        Effect.flatMap((record) => resendRrdata(record, type, name)),
      ),
    ),
  );

export const findResendRecord = ({
  records,
  dnsName,
  name,
  type,
}: {
  records: readonly ResendDnsRecord[];
  dnsName: string;
  name: string;
  type: "CNAME" | "MX" | "TXT";
}) => {
  const relativeName = Str.slice(0, -dnsName.length - 1)(name);
  const knownNames = [relativeName, Str.slice(0, -1)(name), name];
  const match = Arr.findFirst(
    records,
    (item) => item.type === type && Arr.contains(knownNames, item.name),
  );
  return Option.isNone(match)
    ? Effect.die(new Error(`Missing Resend DNS record ${type} ${name}`))
    : Effect.succeed(match.value);
};

const normalizeFqdn = (raw: string): string => {
  const host = Str.toLowerCase(Str.trim(raw));
  return Str.endsWith(".")(host) ? host : `${host}.`;
};

const resendRrdata = (match: ResendDnsRecord, type: "CNAME" | "MX" | "TXT", name: string) => {
  if (type === "TXT") return Effect.succeed([formatCloudDnsTxt(unquoteResendTxt(match.value))]);
  if (type === "CNAME") return Effect.succeed([normalizeFqdn(match.value)]);
  if (match.priority === undefined)
    return Effect.die(new Error(`Missing Resend MX priority for ${name}`));
  return Effect.succeed([normalizeMxRrdata(`${match.priority} ${match.value}`)]);
};

export const unquoteResendTxt = (value: string): string =>
  Str.startsWith('"')(value) && Str.endsWith('"')(value) ? Str.slice(1, -1)(value) : value;
