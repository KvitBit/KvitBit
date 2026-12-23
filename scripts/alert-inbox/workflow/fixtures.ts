// Synthetic Google Cloud Monitoring notifications shaped like the archived originals: a single
// quoted-printable text/html part whose links break across soft line breaks and use &amp;.
import * as Arr from "effect/Array";
import * as Str from "effect/String";

export const POLICY = "7274756244850572170";
export const PROJECT = "kvitbit-prod";
export const RESOURCE =
  "Any unresolved import attempt or missing terminal evidence in five minutes on kvitbit-prod Cloud Run Revision labels {project_id=kvitbit-prod}";

const QP_LINE = 60;
const equalsSign = /[=]/g;
// A line must not end inside an =XX escape.
const openEscape = /[=][0-9A-F]?$/;

const qp = (text: string): string => {
  const encoded = Str.replace(equalsSign, "=3D")(text);
  const lines: Array<string> = [];
  let start = 0;
  while (start < encoded.length) {
    let end = Math.min(start + QP_LINE, encoded.length);
    while (end < encoded.length && openEscape.test(Str.slice(start, end)(encoded))) end -= 1;
    lines.push(Str.slice(start, end)(encoded));
    start = end;
  }
  return Arr.join(lines, "=\r\n");
};

// One incident link per argument; a real notification has exactly one.
export const gcmEmail = (...incidents: ReadonlyArray<string>) => {
  const link = (id: string) =>
    `<a href=3D"https://console.cloud.google.com/monitoring/alerting/alerts/${id}?channelType=3Dmail&amp;project=3D${PROJECT}">VIEW INCIDENT</a>`;
  const html = Arr.join(
    [
      "<html><body><p>Alert firing</p>",
      `<a href="https://console.cloud.google.com/monitoring/alerting/policies/${POLICY}?project=${PROJECT}">Policy</a>`,
      `<a href="https://console.cloud.google.com/monitoring/alerting/policies/${POLICY}/edit?project=${PROJECT}">Edit</a>`,
      "</body></html>",
    ],
    "\n",
  );
  const body = `${qp(html)}=\r\n${Arr.join(Arr.map(incidents, link), "\r\n")}\r\n`;
  return Arr.join(
    [
      "From: Google Cloud Alerting <alerting-noreply@google.com>",
      "Subject: [ALERT - No severity] Any unresolved import attempt",
      "MIME-Version: 1.0",
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      body,
    ],
    "\r\n",
  );
};

export type GcmAlert = {
  readonly dedupKey: string;
  readonly deliveryHash: string;
  readonly objectKey: string;
  readonly archiveUri: string;
  readonly title: string;
  readonly sourceDomain: string;
  readonly signingDomain: string;
  readonly selector: string;
  readonly algorithm: "rsa-sha256" | "ed25519-sha256";
  readonly fromHeader: string;
  readonly fromAddress: string;
  readonly signedSubject: string | null;
  readonly signedDate: string | null;
  readonly signedMessageId: string | null;
  readonly sensitive: boolean;
  readonly body: string;
};

export interface GcmAlertSpec extends Partial<GcmAlert> {
  readonly dedupKey: string;
  readonly state: "ALERT" | "RESOLVED";
  readonly signedDate: string;
}

// A DKIM-verified GCM alert payload as the inbox CLI reports it.
export const gcmAlert = ({ dedupKey, state, signedDate, ...overrides }: GcmAlertSpec): GcmAlert => {
  const subject = `[${state} - No severity] ${RESOURCE}`;
  return {
    dedupKey,
    deliveryHash: `h-${dedupKey}`,
    objectKey: `inbound/alerts/by-hash/h-${dedupKey}/${dedupKey}.eml`,
    archiveUri: `gs://archive/inbound/alerts/by-hash/h-${dedupKey}/${dedupKey}.eml`,
    title: Str.slice(0, 100)(subject),
    sourceDomain: "google.com",
    signingDomain: "google.com",
    selector: "20260707",
    algorithm: "rsa-sha256",
    fromHeader: "Google Cloud Alerting <alerting-noreply@google.com>",
    fromAddress: "alerting-noreply@google.com",
    signedSubject: subject,
    signedDate,
    signedMessageId: `<${dedupKey}@messageid.example>`,
    sensitive: false,
    body: subject,
    ...overrides,
  };
};
