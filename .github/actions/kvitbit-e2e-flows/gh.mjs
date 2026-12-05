import process from "node:process";

const apiBase = process.env.GITHUB_API_URL || "https://api.github.com";
const leadingSlashPattern = /^\/+/;

export const ghApi = async (path, { method = "GET", body } = {}) => {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
  const url = `${apiBase}/${path.replace(leadingSlashPattern, "")}`;
  const init = {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
    },
  };
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url, init);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`GitHub API ${method} ${path} failed (${response.status}): ${text}`);
  }
  if (response.status === 204) return null;
  const text = await response.text();
  if (text.trim() === "") return null;
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) return [...parsed];
  if (typeof parsed === "object" && parsed !== null) return { ...parsed };
  return null;
};

export const ghWorkflowDispatch = async (workflowFile, ref, inputs) => {
  const repo = process.env.GITHUB_REPOSITORY;
  await ghApi(`repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, {
    method: "POST",
    body: { ref, inputs },
  });
};
