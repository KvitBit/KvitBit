import type { StackPlan } from "alchemy/Alchemist";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import { failure } from "./support";

type DeploymentPlan = StackPlan["native"];

const logPrefix = String.raw`(?:\[\d{2}:\d{2}:\d{2}(?:\.\d{3})?\] INFO: )?`;
const summary = new RegExp(`^${logPrefix}Plan: ([^\\r\\n]+)\\r?$`, "gm");
const resource = new RegExp(`^${logPrefix}\\[([^\\]\\r\\n]+)\\] (replace|delete)\\b`, "gm");
const safeAction = /^\d+ (?:to (?:create|update|adopted)|binding changes|tasks)$/;
const destructiveAction = /^(\d+) to (?:replace|delete)$/;
const replaceableResource = /(?:^|\/)(?:KvitbitRunner\d+|KvitbitMailIngress)$/;

const planSummary = Effect.fn(function* (plan: string) {
  const [first, ...others] = Str.matchAll(plan, summary);
  const actions = first?.[1];
  if (actions === undefined || others.length > 0) {
    return yield* failure("Expected one Alchemy plan summary");
  }
  return actions === "no changes" || actions === "no resources" ? [] : Str.split(actions, ", ");
});

export const gateAdoptionPlan = Effect.fn(function* (output: string) {
  const actions = yield* planSummary(Bun.stripANSI(output));
  if (!Arr.every(actions, (action) => safeAction.test(action))) {
    return yield* failure(
      "Adoption requires an Alchemy plan without resource removals or replacements",
    );
  }
});

export const gateDeploymentPlan = Effect.fn(function* (output: string) {
  const plan = Bun.stripANSI(output);
  const actions = yield* planSummary(plan);
  let destructive = 0;
  for (const action of actions) {
    if (safeAction.test(action)) continue;
    const count = destructiveAction.exec(action)?.[1];
    if (count === undefined) return yield* failure("Unrecognized or unsafe Alchemy plan action");
    destructive += Number(count);
  }

  const affected = [...Str.matchAll(plan, resource)];
  if (
    affected.length !== destructive ||
    !Arr.every(affected, (row) => replaceableResource.test(row[1] ?? ""))
  ) {
    return yield* failure(
      "Alchemy plans to remove or replace a protected or unrecognized resource",
    );
  }
});

const isReplaceableInstance = (fqn: string, type: string) =>
  type === "GCP.Compute.Instance" && replaceableResource.test(fqn);

const gcpEdgeTypes = new Map([
  ["EdgeAddress", "GCP.Compute.GlobalAddress"],
  ["EdgeServerEndpointGroup", "GCP.Compute.RegionNetworkEndpointGroup"],
  ["EdgeSecurityPolicy", "Kvitbit.EdgeSecurityPolicy"],
  ["EdgeDynamicBackend", "Kvitbit.EdgeBackendService"],
  ["EdgeStaticBackend", "Kvitbit.EdgeBackendService"],
  ["EdgeUrlMap", "GCP.Compute.UrlMap"],
  ["EdgeHttpsRedirectUrlMap", "GCP.Compute.UrlMap"],
  ["EdgeCertificate", "GCP.Compute.SslCertificate"],
  ["EdgeHttpsProxy", "GCP.Compute.TargetHttpsProxy"],
  ["EdgeHttpProxy", "GCP.Compute.TargetHttpProxy"],
  ["EdgeHttpsRedirectProxy", "GCP.Compute.TargetHttpProxy"],
  ["EdgeHttpForwardingRule", "GCP.Compute.GlobalForwardingRule"],
  ["EdgeHttpsForwardingRule", "GCP.Compute.GlobalForwardingRule"],
  ["CloudDnsApi", "GCP.ServiceUsage.ProjectService"],
]);

const dnsZoneId = /^DnsZone-[a-z0-9.-]+$/;
const dnsRecordId =
  /^DnsZone-[a-z0-9.-]+-(?:ApexA|WwwA|ApexCaa|ApexSpfTxt|MailMxA|ApexMx|ResendDkimTxt|ResendSendMx|ResendSendSpfTxt|ResendRsendCname|DmarcTxt|GitHubOrgVerificationTxt)$/;
const cloudflareDnsId =
  /^CloudflareDns-[a-z0-9.-]+-(?:SiteVerification|CaaGoogle|CaaLetsEncrypt|MailMxA|ApexMx|ApexSpf|Dmarc|ResendSendMx|ResendRsend|ResendDkim|ResendSendSpf|GitHubOrgVerification)$/;
const cloudflareRulesetId = /^Cloudflare-[a-z0-9.-]+-(?:AuthRateLimit|StaticCache)$/;
const cloudflareSettingId = /^Cloudflare-[a-z0-9.-]+-(?:AlwaysUseHttps|SslStrict)$/;
const originSecretGrantId = /^SecretAccess-kvitbit-(?:prod|staging)-edge-origin-secret-server$/;

const canRemoveRetiringEdge = (
  fqn: string,
  type: string,
  edgeActivation: "cloudflare" | "gcp" | undefined,
) => {
  const id = Str.split(fqn, "/").at(-1) ?? "";
  if (edgeActivation === "cloudflare") {
    return (
      gcpEdgeTypes.get(id) === type ||
      (type === "GCP.DNS.ManagedZone" && dnsZoneId.test(id)) ||
      (type === "GCP.DNS.ResourceRecordSet" && dnsRecordId.test(id))
    );
  }
  if (edgeActivation === "gcp") {
    return (
      (type === "Cloudflare.Worker" && id === "CloudflareEdgeWorker") ||
      (type === "Cloudflare.DNS.Record" && cloudflareDnsId.test(id)) ||
      (type === "Kvitbit.CloudflareRule" && cloudflareRulesetId.test(id)) ||
      (type === "Cloudflare.Zone.Setting" && cloudflareSettingId.test(id)) ||
      (type === "GCP.IAM.Member" && originSecretGrantId.test(id))
    );
  }
  return false;
};

export const gateNativeDeploymentPlan = Effect.fn(function* (
  plan: DeploymentPlan,
  edgeActivation?: "cloudflare" | "gcp",
) {
  for (const [fqn, node] of Record.toEntries(plan.resources)) {
    if (
      (node.action === "replace" || node.state?.status === "replaced") &&
      !isReplaceableInstance(fqn, node.resource.Type)
    ) {
      return yield* failure("Alchemy plans to replace a protected or unrecognized resource");
    }
  }
  for (const [fqn, node] of Record.toEntries(plan.deletions)) {
    if (
      node !== undefined &&
      !isReplaceableInstance(fqn, node.resource.Type) &&
      !canRemoveRetiringEdge(fqn, node.resource.Type, edgeActivation)
    ) {
      return yield* failure("Alchemy plans to remove a protected or unrecognized resource");
    }
  }
});

const hasDeletion = <A>(nodes: Record.ReadonlyRecord<string, A | undefined>) =>
  Arr.some(Record.values(nodes), (node) => node !== undefined);

export const gateNativeAdoptionPlan = Effect.fn(function* (plan: DeploymentPlan) {
  const replacing = Arr.some(
    Record.values(plan.resources),
    (node) => node.action === "replace" || node.state?.status === "replaced",
  );
  if (replacing || hasDeletion(plan.deletions) || hasDeletion(plan.actionDeletions)) {
    return yield* failure(
      "Adoption requires an Alchemy plan without resource removals or replacements",
    );
  }
});
