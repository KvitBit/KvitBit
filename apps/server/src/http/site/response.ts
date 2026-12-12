import { MCP_PATH } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Str from "effect/String";
import type { PublicPage } from "./pages";

export const contentSignal = "ai-train=yes, search=yes, ai-input=yes";
export const noIndex = { "x-robots-tag": "noindex" };
export const markdownType = "text/markdown; charset=utf-8";
export const markdownHeaders = { ...noIndex, "content-signal": contentSignal };
export const apiCatalogPath = "/.well-known/api-catalog";
export const aiCatalogPath = "/.well-known/ai-catalog.json";
export const serverCardPath = `${MCP_PATH}/server-card`;
export const skillsIndexPath = "/.well-known/agent-skills/index.json";

export const restrictedPaths = [
  "/app",
  "/auth",
  "/check-email",
  "/onboarding",
  "/w",
  "/account",
  "/i",
  "/s",
  "/login",
  "/sign-in",
  "/register",
  "/signup",
  "/sign-up",
  "/reset-password",
  "/forgot-password",
  "/verify-email",
  "/oauth",
  "/consent",
  "/invite",
];

export const isRestrictedPath = (pathname: string) =>
  Str.startsWith("/account")(pathname) ||
  Arr.some(
    restrictedPaths,
    (prefix) => pathname === prefix || Str.startsWith(`${prefix}/`)(pathname),
  );

export const pageLinks = (origin: string) => (page: PublicPage) => [
  `<${origin}${page.path}>; rel="canonical"`,
  `<${origin}/llms.txt>; rel="describedby"; type="text/markdown"`,
];

export const htmlLinks = (origin: string) => (page: PublicPage) =>
  Arr.join(
    [
      ...pageLinks(origin)(page),
      `<${origin}${page.mirror}>; rel="alternate"; type="text/markdown"`,
      `<${origin}${apiCatalogPath}>; rel="api-catalog"`,
      `<${origin}${aiCatalogPath}>; rel="ai-catalog"`,
    ],
    ", ",
  );

export const textResponse =
  (contentType: string) => (headers: Readonly<Record<string, string>>) => (body: string) =>
    HttpServerResponse.text(body, { contentType, headers });

const trialToken = /^[A-Za-z0-9+/=_-]+$/;
export const originTrialTokens = (raw: string) =>
  Arr.join(
    Arr.filter(Arr.map(Str.split(",")(raw), Str.trim), (token) => trialToken.test(token)),
    ", ",
  );
