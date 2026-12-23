import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { createDemoRoutes, createDemoStore } from "./index";
import {
  assertNoShadowedDemoRoutes,
  type DemoHttpClientOptions,
  makeDemoHttpClient,
} from "./router";

export interface DemoHttpClientLayerOptions extends Omit<DemoHttpClientOptions, "fallback"> {
  readonly fallbackLayer?: Layer.Layer<HttpClient.HttpClient>;
}

/**
 * Builds an Effect `HttpClient` layer for demo routes, validating at layer startup that no route
 * shadows another and forwarding non-`/api/*` requests to `fallbackLayer` (`FetchHttpClient.layer`
 * by default).
 */
export const makeDemoHttpClientLayer = ({
  fallbackLayer = FetchHttpClient.layer,
  ...options
}: DemoHttpClientLayerOptions): Layer.Layer<HttpClient.HttpClient> =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      yield* assertNoShadowedDemoRoutes(options.routes).pipe(Effect.orDie);
      const fallback = yield* HttpClient.HttpClient;
      return makeDemoHttpClient({ ...options, fallback });
    }),
  ).pipe(Layer.provide(fallbackLayer));

/**
 * Live demo `HttpClient` layer backed by a fresh `DemoStore` per build; loaded only by demo builds
 * (`VITE_KVITBIT_DEMO === "1"`).
 */
export const DemoHttpClientLive: Layer.Layer<HttpClient.HttpClient> = Layer.suspend(() =>
  makeDemoHttpClientLayer({ routes: createDemoRoutes(createDemoStore()) }),
);
