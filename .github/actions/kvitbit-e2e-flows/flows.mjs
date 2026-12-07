/**
 * Single source of truth for Kvitbit E2E flow identifiers, PR description
 * parsing (`## E2E flows`), flow set operations, and GitHub commit status encoding.
 *
 * Kept dependency-free ESM so GitHub Actions `pull_request_target` workflows can
 * run it directly from `github.workflow_sha` without checking out PR code or
 * installing packages, while the Playwright E2E runner imports the exact same rules.
 */

export const KVITBIT_E2E_STATUS_CONTEXT = "Kvitbit E2E";

export const KVITBIT_E2E_FLOW_IDS = Object.freeze([
  "public-auth",
  "workspace-team",
  "invoicing",
  "proforma-credit",
  "templates-recurring",
  "expenses",
  "contacts-pricelist",
  "payments-reminders",
  "share-links",
  "reports-exports",
  "settings-api-mcp",
  "pwa-ui",
  "roles-rbac",
  "locale-cs",
]);

export const KVITBIT_E2E_FLOW_SHORT_CODES = Object.freeze({
  "public-auth": "pa",
  "workspace-team": "wt",
  invoicing: "iv",
  "proforma-credit": "pc",
  "templates-recurring": "tr",
  expenses: "ex",
  "contacts-pricelist": "cp",
  "payments-reminders": "pr",
  "share-links": "sl",
  "reports-exports": "re",
  "settings-api-mcp": "sm",
  "pwa-ui": "pw",
  "roles-rbac": "rr",
  "locale-cs": "lc",
});

export const KVITBIT_E2E_STATUS_MAX_LENGTH = 140;
export const KVITBIT_E2E_SUPERSEDED_DESCRIPTION =
  "Superseded by a newer PR head before E2E finished";

const flowIdSet = new Set(KVITBIT_E2E_FLOW_IDS);
const flowIdByShortCode = new Map(
  Object.entries(KVITBIT_E2E_FLOW_SHORT_CODES).map(([id, code]) => [code, id]),
);
const flowOrderIndex = new Map(KVITBIT_E2E_FLOW_IDS.map((id, index) => [id, index]));

export const sortUniqueFlowIds = (ids) =>
  [...new Set(ids)].sort(
    (left, right) =>
      (flowOrderIndex.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (flowOrderIndex.get(right) ?? Number.MAX_SAFE_INTEGER),
  );

const buildFlowSelection = (selected) => {
  const ordered = sortUniqueFlowIds(selected);
  if (ordered.length === 0) {
    return {
      ok: true,
      kind: "none",
      flows: "none",
      selected: [],
      runE2E: false,
    };
  }
  if (ordered.length === KVITBIT_E2E_FLOW_IDS.length) {
    return {
      ok: true,
      kind: "all",
      flows: "all",
      selected: [...KVITBIT_E2E_FLOW_IDS],
      runE2E: true,
    };
  }
  return {
    ok: true,
    kind: "subset",
    flows: ordered.join(","),
    selected: ordered,
    runE2E: true,
  };
};

export const validFlowListMessage = () =>
  `Valid values: all, none, or a list from: ${KVITBIT_E2E_FLOW_IDS.join(", ")}`;

export const parseFlowTokens = (tokens) => {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return {
      ok: false,
      error: `The ## E2E flows section must list at least one flow, all, or none. ${validFlowListMessage()}`,
    };
  }
  const unknown = [];
  let hasAll = false;
  let hasNone = false;
  const flows = [];

  for (const rawToken of tokens) {
    const token = String(rawToken).trim();
    if (token === "all") {
      hasAll = true;
    } else if (token === "none") {
      hasNone = true;
    } else if (flowIdSet.has(token)) {
      flows.push(token);
    } else {
      unknown.push(token);
    }
  }

  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown E2E flow(s): ${unknown.join(", ")}. ${validFlowListMessage()}`,
    };
  }
  if (hasAll && (hasNone || flows.length > 0)) {
    return {
      ok: false,
      error: "Cannot combine `all` with `none` or specific flows in ## E2E flows.",
    };
  }
  if (hasNone && flows.length > 0) {
    return {
      ok: false,
      error: "Cannot combine `none` with specific flows in ## E2E flows.",
    };
  }
  if (hasAll) {
    return buildFlowSelection(KVITBIT_E2E_FLOW_IDS);
  }
  if (hasNone) {
    return buildFlowSelection([]);
  }
  return buildFlowSelection(flows);
};

export const parseFlowsInput = (raw) => {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `E2E flows input is empty. ${validFlowListMessage()}`,
    };
  }
  const parts = trimmed.split(",").map((part) => part.trim());
  if (parts.some((part) => part.length === 0)) {
    return {
      ok: false,
      error: `E2E flows input contains an empty entry. ${validFlowListMessage()}`,
    };
  }
  return parseFlowTokens(parts);
};

const closingAtxHashesPattern = /[ \t]+#+[ \t]*$/;
const stripClosingAtxHashes = (line) => line.replace(closingAtxHashesPattern, "");
const sectionHeadingPattern = /^ {0,3}##[ \t]+e2e[ \t]+flows[ \t]*:?[ \t]*$/i;
const anyHeadingPattern = /^ {0,3}#{1,6}(?:[ \t]+.*|[ \t]*)$/;
const thematicBreakPattern =
  /^ {0,3}(?:-[ \t]*){3,}$|^ {0,3}(?:\*[ \t]*){3,}$|^ {0,3}(?:_[ \t]*){3,}$/;
const fenceOpenPattern = /^ {0,3}(`{3,}|~{3,})/;
const htmlCommentStart = /^ {0,3}<!--/;
const htmlCommentEnd = /-->/;
const bulletPattern = /^ {0,3}[-*][ \t]+`?([^\s`:,]+)`?(?:[ \t]*:[ \t]*\S.*)?$/;
const colonSplitPattern = /[ \t]*:[ \t]*/;
const statusShortCodesPattern = /\[([a-z,]+)\]\s*$/;
const backtickWrapPattern = /^`+|`+$/g;
const crlfPattern = /\r\n?/g;

/**
 * Extracts and validates the `## E2E flows` section from a PR description.
 * Ignores fenced code blocks and HTML comments. Rejects missing or duplicate sections.
 */
export const parsePrBodyE2EFlows = (body) => {
  const lines = String(body ?? "")
    .replace(crlfPattern, "\n")
    .split("\n");
  let activeFence = null;
  let inHtmlComment = false;
  let inSection = false;
  let sectionCount = 0;
  const sectionLines = [];

  for (const rawLine of lines) {
    if (activeFence !== null) {
      const closePattern = new RegExp(`^ {0,3}${activeFence[0]}{${activeFence.length},}[ \\t]*$`);
      if (closePattern.test(rawLine)) activeFence = null;
      continue;
    }
    if (inHtmlComment) {
      if (htmlCommentEnd.test(rawLine)) inHtmlComment = false;
      continue;
    }
    const fenceMatch = fenceOpenPattern.exec(rawLine);
    if (fenceMatch !== null) {
      activeFence = fenceMatch[1];
      continue;
    }
    if (htmlCommentStart.test(rawLine)) {
      if (!htmlCommentEnd.test(rawLine)) inHtmlComment = true;
      continue;
    }

    const trimmedHeading = stripClosingAtxHashes(rawLine);
    if (sectionHeadingPattern.test(trimmedHeading)) {
      sectionCount += 1;
      inSection = true;
      continue;
    }
    if (
      inSection &&
      (anyHeadingPattern.test(trimmedHeading) || thematicBreakPattern.test(rawLine))
    ) {
      inSection = false;
      continue;
    }
    if (inSection) {
      sectionLines.push(rawLine);
    }
  }

  if (sectionCount === 0) {
    return {
      ok: false,
      error: `Missing required \`## E2E flows\` section in PR description. ${validFlowListMessage()}`,
    };
  }
  if (sectionCount > 1) {
    return {
      ok: false,
      error: "PR description contains multiple `## E2E flows` sections; keep exactly one.",
    };
  }

  const tokens = [];
  for (const rawLine of sectionLines) {
    const line = rawLine.trim();
    if (line === "") continue;
    const bulletMatch = bulletPattern.exec(rawLine);
    if (bulletMatch !== null) {
      tokens.push(bulletMatch[1]);
      continue;
    }
    // Allow single-line comma-separated or single token (optionally backtick-wrapped)
    const cleaned = line.replace(backtickWrapPattern, "");
    if (cleaned.includes(",")) {
      for (const part of cleaned.split(",")) {
        const piece = part.trim().replace(backtickWrapPattern, "");
        if (piece !== "") tokens.push(piece);
      }
      continue;
    }
    const colonSplit = cleaned.split(colonSplitPattern);
    const candidate = colonSplit[0].trim().replace(backtickWrapPattern, "");
    if (candidate !== "") tokens.push(candidate);
  }

  return parseFlowTokens(tokens);
};

export const encodeFlowShortCodes = (flowIds) => {
  const ordered = sortUniqueFlowIds(flowIds);
  if (ordered.length === 0) return "none";
  if (ordered.length === KVITBIT_E2E_FLOW_IDS.length) return "all";
  return ordered.map((id) => KVITBIT_E2E_FLOW_SHORT_CODES[id]).join(",");
};

export const decodeFlowShortCodes = (encoded) => {
  const trimmed = String(encoded ?? "").trim();
  if (trimmed === "" || trimmed === "none") return [];
  if (trimmed === "all") return [...KVITBIT_E2E_FLOW_IDS];
  const ids = [];
  for (const code of trimmed.split(",")) {
    const id = flowIdByShortCode.get(code.trim());
    if (id !== undefined) ids.push(id);
  }
  return sortUniqueFlowIds(ids);
};

export const formatPassedStatusDescription = (passedFlowIds) => {
  const ordered = sortUniqueFlowIds(passedFlowIds);
  if (ordered.length === 0) return "Skipped (## E2E flows: none)";
  if (ordered.length === KVITBIT_E2E_FLOW_IDS.length) return "Passed: all E2E flows [all]";
  const codes = encodeFlowShortCodes(ordered);
  return `Passed E2E flows [${codes}]`.slice(0, KVITBIT_E2E_STATUS_MAX_LENGTH);
};

export const parsePassedFlowsFromStatusDescription = (description) => {
  const text = String(description ?? "");
  const match = statusShortCodesPattern.exec(text);
  if (match === null) return [];
  return decodeFlowShortCodes(match[1]);
};

export const computeMissingFlows = (requestedFlowIds, passedFlowIds) => {
  const passedSet = new Set(passedFlowIds);
  return sortUniqueFlowIds(requestedFlowIds.filter((id) => !passedSet.has(id)));
};
