/**
 * Declarative resource-group plan gates for native Alchemy `StackPlan["native"]`.
 *
 * Replaces ANSI stdout/regex scraping with structured resource-group metadata so every replaceable
 * VM and retiring edge resource is governed by one declarative table.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Str from "effect/String";
import { failure } from "./support";

interface NativePlanResourceNode {
  readonly action: string;
  readonly state?: { readonly status?: string } | undefined;
  readonly resource: { readonly Type: string };
}

interface NativePlanDeletionNode {
  readonly resource: { readonly Type: string };
}

export interface NativeDeploymentPlan {
  readonly resources: Readonly<Record<string, NativePlanResourceNode>>;
  readonly deletions: Readonly<Record<string, NativePlanDeletionNode | undefined>>;
  readonly actionDeletions: Readonly<Record<string, object | undefined>>;
}

interface ResourceGroupRule {
  readonly type: string;
  readonly id?: string | undefined;
  readonly idPattern?: RegExp | undefined;
}

export interface ResourceGroupMetadata {
  readonly replaceableInstances: ReadonlyArray<ResourceGroupRule>;
  readonly gcpEdge: ReadonlyArray<ResourceGroupRule>;
  readonly cloudflareEdge: ReadonlyArray<ResourceGroupRule>;
  readonly retired: ReadonlyArray<ResourceGroupRule>;
}

/** Declarative ownership table driving deployment and edge-cutover plan gates. */
export const RESOURCE_GROUP_METADATA: ResourceGroupMetadata = {
  replaceableInstances: [
    { type: "GCP.Compute.Instance", idPattern: /^(?:KvitbitRunner\d+|KvitbitMailIngress)$/ },
  ],
  gcpEdge: [
    { type: "GCP.Compute.GlobalAddress", id: "EdgeAddress" },
    { type: "GCP.Compute.RegionNetworkEndpointGroup", id: "EdgeServerEndpointGroup" },
    { type: "Kvitbit.EdgeSecurityPolicy", id: "EdgeSecurityPolicy" },
    { type: "Kvitbit.EdgeBackendService", id: "EdgeDynamicBackend" },
    { type: "Kvitbit.EdgeBackendService", id: "EdgeStaticBackend" },
    { type: "GCP.Compute.UrlMap", id: "EdgeUrlMap" },
    { type: "GCP.Compute.UrlMap", id: "EdgeHttpsRedirectUrlMap" },
    { type: "GCP.Compute.SslCertificate", id: "EdgeCertificate" },
    { type: "GCP.Compute.TargetHttpsProxy", id: "EdgeHttpsProxy" },
    { type: "GCP.Compute.TargetHttpProxy", id: "EdgeHttpProxy" },
    { type: "GCP.Compute.TargetHttpProxy", id: "EdgeHttpsRedirectProxy" },
    { type: "GCP.Compute.GlobalForwardingRule", id: "EdgeHttpForwardingRule" },
    { type: "GCP.Compute.GlobalForwardingRule", id: "EdgeHttpsForwardingRule" },
    { type: "GCP.ServiceUsage.ProjectService", id: "CloudDnsApi" },
    { type: "GCP.DNS.ManagedZone", idPattern: /^DnsZone-[a-z0-9.-]+$/ },
    {
      type: "GCP.DNS.ResourceRecordSet",
      idPattern:
        /^DnsZone-[a-z0-9.-]+-(?:ApexA|WwwA|ApexCaa|ApexSpfTxt|MailMxA|ApexMx|ResendDkimTxt|ResendSendMx|ResendSendSpfTxt|ResendRsendCname|DmarcTxt|GitHubOrgVerificationTxt)$/,
    },
  ],
  cloudflareEdge: [
    { type: "Cloudflare.Worker", id: "CloudflareEdgeWorker" },
    {
      type: "Cloudflare.DNS.Record",
      idPattern:
        /^CloudflareDns-[a-z0-9.-]+-(?:SiteVerification|CaaGoogle|CaaLetsEncrypt|MailMxA|ApexMx|ApexSpf|Dmarc|ResendSendMx|ResendRsend|ResendDkim|ResendSendSpf|GitHubOrgVerification)$/,
    },
    {
      type: "Kvitbit.CloudflareRule",
      idPattern: /^Cloudflare-[a-z0-9.-]+-(?:AuthRateLimit|StaticCache)$/,
    },
    {
      type: "Cloudflare.Zone.Setting",
      idPattern: /^Cloudflare-[a-z0-9.-]+-(?:AlwaysUseHttps|SslStrict)$/,
    },
    {
      type: "GCP.IAM.Member",
      idPattern: /^SecretAccess-kvitbit-(?:prod|staging)-edge-origin-secret-server$/,
    },
  ],
  // Grants the current graph intentionally dropped; deployments may remove them.
  retired: [
    // #869 moved the runner from the pooled URL to `runner-database-url-unpooled`.
    {
      type: "GCP.IAM.Member",
      idPattern: /^SecretAccess-kvitbit-(?:prod|staging)-database-url-runner$/,
    },
  ],
};

const matchesRule = (id: string, type: string, rule: ResourceGroupRule): boolean => {
  if (rule.type !== type) return false;
  if (rule.id !== undefined) return rule.id === id;
  return rule.idPattern?.test(id) ?? false;
};

const matchesGroup = (
  fqn: string,
  type: string,
  rules: ReadonlyArray<ResourceGroupRule>,
): boolean => {
  const id = Str.split(fqn, "/").at(-1) ?? "";
  return Arr.some(rules, (rule) => matchesRule(id, type, rule));
};

const isReplaceableInstance = (fqn: string, type: string): boolean =>
  matchesGroup(fqn, type, RESOURCE_GROUP_METADATA.replaceableInstances);

const isRetired = (fqn: string, type: string): boolean =>
  matchesGroup(fqn, type, RESOURCE_GROUP_METADATA.retired);

const canRemoveRetiringEdge = (
  fqn: string,
  type: string,
  edgeActivation: "cloudflare" | "gcp" | undefined,
): boolean => {
  if (edgeActivation === "cloudflare") {
    return matchesGroup(fqn, type, RESOURCE_GROUP_METADATA.gcpEdge);
  }
  if (edgeActivation === "gcp") {
    return matchesGroup(fqn, type, RESOURCE_GROUP_METADATA.cloudflareEdge);
  }
  return false;
};

export const gateNativeDeploymentPlan = Effect.fn("Release.gateNativeDeploymentPlan")(function* (
  plan: NativeDeploymentPlan,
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
      !isRetired(fqn, node.resource.Type) &&
      !canRemoveRetiringEdge(fqn, node.resource.Type, edgeActivation)
    ) {
      return yield* failure("Alchemy plans to remove a protected or unrecognized resource");
    }
  }
});

const hasDeletion = <A>(nodes: Record.ReadonlyRecord<string, A | undefined>) =>
  Arr.some(Record.values(nodes), (node) => node !== undefined);

const replacesOrRemoves = (plan: NativeDeploymentPlan): boolean =>
  Arr.some(
    Record.values(plan.resources),
    (node) => node.action === "replace" || node.state?.status === "replaced",
  ) ||
  hasDeletion(plan.deletions) ||
  hasDeletion(plan.actionDeletions);

export const gateNativeAdoptionPlan = Effect.fn("Release.gateNativeAdoptionPlan")(function* (
  plan: NativeDeploymentPlan,
) {
  if (replacesOrRemoves(plan)) {
    return yield* failure(
      "Adoption requires an Alchemy plan without resource removals or replacements",
    );
  }
});

/** Foundation holds buckets, secrets and service accounts: it only creates and updates. */
export const gateFoundationPlan = Effect.fn("Release.gateFoundationPlan")(function* (
  plan: NativeDeploymentPlan,
) {
  if (replacesOrRemoves(plan)) {
    return yield* failure("Alchemy plans to replace or remove a foundation resource");
  }
});
