/**
 * The HTTP edge (http-mcp-contracts section 1): `HttpRoutesLive` registers every route this
 * stream owns on the `effect/http` HttpRouter.
 */
import * as Layer from "effect/Layer";
import { AuthRoutesLive } from "../auth/routes";
import { AnalyticsProxyRoutesLive } from "./analyticsProxy";
import { ApiRoutesLive } from "./api";
import { BankMailWebhookRoutesLive } from "./bankMailWebhook";
import { DavRoutesLive } from "./dav/routes";
import { CorsLive } from "./edge/cors";
import { MobileVersionLive } from "./edge/mobileVersion";
import { RequestIdsLive, TrustedIntermediaryLive } from "./edge/requestId";
import { FeedbackRoutesLive } from "./feedback/routes";
import { HealthRoutesLive } from "./health";
import { SiteDiscoveryRoutesLive } from "./site/routes";
import { SsrRoutesLive, StaticRoutesLive } from "./static";

export { HttpConfigLive, HttpConfigTest } from "./config";
export { RateLimiter, RateLimiterMemory, RateLimiterSql } from "./edge/RateLimiter";
export { SsrRoutesLive };

export const HttpCoreRoutesLive = Layer.mergeAll(
  TrustedIntermediaryLive,
  RequestIdsLive,
  CorsLive,
  MobileVersionLive,
  ApiRoutesLive,
  BankMailWebhookRoutesLive,
  AuthRoutesLive,
  FeedbackRoutesLive,
  DavRoutesLive,
  AnalyticsProxyRoutesLive,
  HealthRoutesLive,
  SiteDiscoveryRoutesLive,
);

export const HttpRoutesLive = Layer.merge(HttpCoreRoutesLive, StaticRoutesLive);
