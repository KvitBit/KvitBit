// Pure Google Cloud Monitoring (GCM) alert grouping for the KvitBit alert inbox.
// No T3 or Effect globals: the workflow and the seed script share it, and plain `node --test` runs it.
//
// A GCM alert belongs to an investigation by its exact incident id, or else by its policy, project
// and resource when that group was last seen within a rolling 24 hours. Only a firing alert can
// start the investigation's triage run, and only once; resolutions and recurrences are evidence.

export const GCM_FROM_ADDRESS = "alerting-noreply@google.com";
export const GCM_DOMAIN = "google.com";
export const GROUP_WINDOW_MS = 24 * 60 * 60 * 1000;
// Index rows older than this are dropped; investigations themselves are kept.
export const INDEX_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_EVIDENCE = 500;

export type GcmState = "firing" | "resolved";

// The subset of the inbox's alert payload this module reads.
export interface AlertFields {
  readonly dedupKey: string;
  readonly objectKey: string;
  readonly archiveUri: string;
  readonly sourceDomain: string;
  readonly signingDomain: string;
  readonly fromAddress: string;
  readonly signedSubject: string | null;
  readonly signedDate: string | null;
  readonly sensitive: boolean;
}

export interface GcmCandidate {
  readonly state: GcmState;
  // The signed subject without its "[STATE - severity]" prefix: condition and monitored resource.
  readonly resource: string;
}

export interface GcmLinks {
  readonly incidentId: string;
  readonly projectId: string;
  readonly policyId: string;
}

export interface Evidence {
  readonly dedupKey: string;
  readonly objectKey: string;
  readonly archiveUri: string;
  readonly incidentId: string;
  readonly state: GcmState;
  readonly alertAt: string;
  readonly subject: string;
}

export interface Investigation {
  readonly id: string;
  readonly projectId: string;
  readonly policyId: string;
  readonly resource: string;
  readonly incidentIds: ReadonlyArray<string>;
  readonly firedIncidentIds: ReadonlyArray<string>;
  // `alert/<dedupKey>` of the triage run working this investigation; null until a firing alert.
  readonly triageRunKey: string | null;
  readonly triageDedupKey: string | null;
  readonly openedAt: string;
  readonly lastSeenAt: string;
  readonly evidenceCount: number;
  // Newest MAX_EVIDENCE entries, oldest first.
  readonly evidence: ReadonlyArray<Evidence>;
}

export interface IndexRow {
  readonly investigationId: string;
  readonly lastSeenAt: string;
}

export interface GcmIndex {
  readonly incidents: Readonly<Record<string, IndexRow>>;
  readonly groups: Readonly<Record<string, IndexRow>>;
}

export const emptyIndex = (): GcmIndex => ({ incidents: {}, groups: {} });

const SUBJECT = /^\[(ALERT|RESOLVED) - [^\]]*\]\s+(\S[\s\S]*)$/;

// A DKIM-verified GCM notification by its signed headers, or null for every other alert.
export const gcmCandidate = (alert: AlertFields): GcmCandidate | null => {
  if (alert.sensitive) return null;
  if (alert.fromAddress.toLowerCase() !== GCM_FROM_ADDRESS) return null;
  if (alert.signingDomain.toLowerCase() !== GCM_DOMAIN || alert.sourceDomain.toLowerCase() !== GCM_DOMAIN) return null;
  if (!alert.archiveUri.startsWith("gs://")) return null;
  const match = SUBJECT.exec(alert.signedSubject ?? "");
  if (match === null) return null;
  return {
    state: match[1] === "ALERT" ? "firing" : "resolved",
    resource: match[2].replace(/\s+/g, " ").trim(),
  };
};

// ---------------------------------------------------------------------------------------------
// MIME

const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");

const splitHeaders = (part: string): { headers: Map<string, string>; body: string } => {
  const end = part.search(/\r?\n\r?\n/);
  const head = end < 0 ? part : part.slice(0, end);
  const body = end < 0 ? "" : part.slice(end).replace(/^\r?\n\r?\n/, "");
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, body };
};

const param = (header: string, name: string): string | null => {
  const match = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(header);
  return match === null ? null : (match[1] ?? match[2] ?? null);
};

export const decodeQuotedPrintable = (text: string): Uint8Array => {
  const joined = text.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < joined.length; i += 1) {
    const hex = joined.slice(i + 1, i + 3);
    if (joined[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i) & 0xff);
    }
  }
  return Uint8Array.from(bytes);
};

const decodeCharset = (bytes: Uint8Array, charset: string | null): string => {
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
};

const MAX_DEPTH = 8;

// Every text/* part of a raw RFC 5322 message, transfer-decoded. Part bodies are handled as latin1
// strings so bytes survive until the transfer and charset decoding.
export const mimeTextParts = (raw: Uint8Array | string, depth = 0): Array<string> => {
  const message = typeof raw === "string" ? raw : latin1(raw);
  const { headers, body } = splitHeaders(message);
  const type = headers.get("content-type") ?? "text/plain";
  const mediaType = type.split(";")[0].trim().toLowerCase();
  if (mediaType.startsWith("multipart/")) {
    const boundary = param(type, "boundary");
    if (boundary === null || depth >= MAX_DEPTH) return [];
    const delimiter = `--${boundary}`;
    const sections = body.split(delimiter).slice(1);
    const parts: Array<string> = [];
    for (const section of sections) {
      if (section.startsWith("--")) break;
      parts.push(...mimeTextParts(section.replace(/^[ \t]*\r?\n/, ""), depth + 1));
    }
    return parts;
  }
  if (mediaType === "message/rfc822" && depth < MAX_DEPTH) return mimeTextParts(body, depth + 1);
  if (!mediaType.startsWith("text/")) return [];
  const encoding = (headers.get("content-transfer-encoding") ?? "7bit").toLowerCase();
  const bytes =
    encoding === "quoted-printable"
      ? decodeQuotedPrintable(body)
      : encoding === "base64"
        ? Uint8Array.from(Buffer.from(body.replace(/\s+/g, ""), "base64"))
        : Uint8Array.from(Buffer.from(body, "latin1"));
  return [decodeCharset(bytes, param(type, "charset"))];
};

// ---------------------------------------------------------------------------------------------
// Links

const unescapeHtml = (text: string): string =>
  text.replace(/&amp;|&#38;|&#x26;/gi, "&").replace(/&quot;/gi, '"').replace(/&#61;|&#x3d;/gi, "=");

const INCIDENT = /\/monitoring\/alerting\/alerts\/(0\.[A-Za-z0-9_-]+)([^"'<>\s]*)/g;
const POLICY = /\/monitoring\/alerting\/policies\/(\d+)/g;

const only = (values: ReadonlyArray<string>, what: string): string => {
  const distinct = [...new Set(values)];
  if (distinct.length !== 1) throw new Error(`expected one ${what}, found ${distinct.length}`);
  return distinct[0];
};

// The incident, project and policy a GCM notification links to. Throws unless each is unambiguous.
export const parseGcmLinks = (raw: Uint8Array | string): GcmLinks => {
  const text = unescapeHtml(mimeTextParts(raw).join("\n"));
  const incidents: Array<string> = [];
  const projects: Array<string> = [];
  for (const match of text.matchAll(INCIDENT)) {
    incidents.push(match[1]);
    const query = match[2].startsWith("?") ? match[2].slice(1) : "";
    const project = new URLSearchParams(query).get("project");
    if (project !== null && /^[a-z][a-z0-9-]{4,62}$/.test(project)) projects.push(project);
  }
  const policies = [...text.matchAll(POLICY)].map((match) => match[1]);
  return {
    incidentId: only(incidents, "incident link"),
    projectId: only(projects, "incident project"),
    policyId: only(policies, "policy link"),
  };
};

// ---------------------------------------------------------------------------------------------
// Grouping

export const groupKey = (links: GcmLinks, resource: string): string =>
  JSON.stringify([links.projectId, links.policyId, resource]);

export const alertTime = (signedDate: string | null, now: number): string => {
  const parsed = signedDate === null ? Number.NaN : Date.parse(signedDate);
  return new Date(Number.isFinite(parsed) ? parsed : now).toISOString();
};

export interface GcmInput {
  readonly alert: AlertFields;
  readonly candidate: GcmCandidate;
  readonly links: GcmLinks;
}

const later = (a: string, b: string): string => (Date.parse(a) >= Date.parse(b) ? a : b);

// The investigation an alert joins: its exact incident's, else its group's when still in the window.
export const targetInvestigation = (index: GcmIndex, input: GcmInput, now: number): string | null => {
  const incident = index.incidents[input.links.incidentId];
  if (incident !== undefined) return incident.investigationId;
  const group = index.groups[groupKey(input.links, input.candidate.resource)];
  if (group === undefined) return null;
  const at = Date.parse(alertTime(input.alert.signedDate, now));
  return at - Date.parse(group.lastSeenAt) <= GROUP_WINDOW_MS ? group.investigationId : null;
};

export interface Applied {
  readonly index: GcmIndex;
  readonly investigation: Investigation;
  // True when this alert is the one that starts (or, on a replay, restarts) the triage run.
  readonly dispatch: boolean;
  readonly duplicate: boolean;
}

const setRow = (rows: Readonly<Record<string, IndexRow>>, key: string, row: IndexRow) => {
  const current = rows[key];
  if (current !== undefined && current.investigationId !== row.investigationId &&
    Date.parse(current.lastSeenAt) > Date.parse(row.lastSeenAt)) {
    return rows;
  }
  const lastSeenAt = current?.investigationId === row.investigationId ? later(current.lastSeenAt, row.lastSeenAt) : row.lastSeenAt;
  return { ...rows, [key]: { investigationId: row.investigationId, lastSeenAt } };
};

// Records one alert. Idempotent per dedupKey: applying the same alert again changes nothing and
// reports the same dispatch decision, so a retried poll re-issues only its keyed start.
export const applyAlert = (
  index: GcmIndex,
  existing: Investigation | undefined,
  input: GcmInput,
  now: number,
): Applied => {
  const { alert, candidate, links } = input;
  const at = alertTime(alert.signedDate, now);
  const base: Investigation = existing ?? {
    id: alert.dedupKey,
    projectId: links.projectId,
    policyId: links.policyId,
    resource: candidate.resource,
    incidentIds: [],
    firedIncidentIds: [],
    triageRunKey: null,
    triageDedupKey: null,
    openedAt: at,
    lastSeenAt: at,
    evidenceCount: 0,
    evidence: [],
  };
  const duplicate = base.evidence.some((item) => item.dedupKey === alert.dedupKey);
  let investigation = base;
  if (!duplicate) {
    const evidence: Evidence = {
      dedupKey: alert.dedupKey,
      objectKey: alert.objectKey,
      archiveUri: alert.archiveUri,
      incidentId: links.incidentId,
      state: candidate.state,
      alertAt: at,
      subject: alert.signedSubject ?? "",
    };
    investigation = {
      ...base,
      firedIncidentIds: candidate.state === "firing" && !base.firedIncidentIds.includes(links.incidentId)
        ? [...base.firedIncidentIds, links.incidentId] : base.firedIncidentIds,
      incidentIds: base.incidentIds.includes(links.incidentId) ? base.incidentIds : [...base.incidentIds, links.incidentId],
      lastSeenAt: later(base.lastSeenAt, at),
      evidenceCount: base.evidenceCount + 1,
      evidence: [...base.evidence, evidence].slice(-MAX_EVIDENCE),
    };
  }
  if (candidate.state === "firing" && investigation.triageRunKey === null) {
    investigation = { ...investigation, triageRunKey: `alert/${alert.dedupKey}`, triageDedupKey: alert.dedupKey };
  }
  const dispatch = candidate.state === "firing" && investigation.triageDedupKey === alert.dedupKey;
  const row = { investigationId: investigation.id, lastSeenAt: at };
  const next: GcmIndex = {
    incidents: setRow(index.incidents, links.incidentId, row),
    groups: candidate.state === "resolved" && existing !== undefined
      ? index.groups : setRow(index.groups, groupKey(links, candidate.resource), row),
  };
  return { index: next, investigation, dispatch, duplicate };
};

const fresh = (rows: Readonly<Record<string, IndexRow>>, cutoff: number) =>
  Object.fromEntries(Object.entries(rows).filter(([, row]) => Date.parse(row.lastSeenAt) >= cutoff));

export const pruneIndex = (index: GcmIndex, now: number): GcmIndex => {
  const cutoff = now - INDEX_RETENTION_MS;
  return { incidents: fresh(index.incidents, cutoff), groups: fresh(index.groups, cutoff) };
};

export interface Planned {
  readonly index: GcmIndex;
  readonly investigations: ReadonlyArray<Investigation>;
  readonly decisions: ReadonlyArray<{ readonly dedupKey: string; readonly investigationId: string; readonly dispatch: boolean }>;
}

// Applies a batch in order. `load` reads a stored investigation; touched ones are returned for writing.
export const planBatch = (
  index: GcmIndex,
  inputs: ReadonlyArray<GcmInput>,
  load: (id: string) => Investigation | undefined,
  now: number,
  ended: ReadonlySet<string> = new Set(),
): Planned => {
  const touched = new Map<string, Investigation>();
  const decisions: Array<Planned["decisions"][number]> = [];
  let current = index;
  for (const input of inputs) {
    const id = targetInvestigation(current, input, now);
    const existing = id === null ? undefined : (touched.get(id) ?? load(id));
    const reopen = existing?.triageRunKey && ended.has(existing.triageRunKey) &&
      input.candidate.state === "firing" && !existing.firedIncidentIds.includes(input.links.incidentId);
    const applied = applyAlert(current, reopen ? { ...existing, triageRunKey: null, triageDedupKey: null } : existing, input, now);
    current = applied.index;
    touched.set(applied.investigation.id, applied.investigation);
    decisions.push({ dedupKey: input.alert.dedupKey, investigationId: applied.investigation.id, dispatch: applied.dispatch });
  }
  return { index: pruneIndex(current, now), investigations: [...touched.values()], decisions };
};
