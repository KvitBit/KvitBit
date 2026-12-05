import * as GCP from "@alchemy.run/gcp";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  declarePreviewStack,
  KVITBIT_PREVIEW_STACK_NAME,
  loadPreviewStackConfig,
} from "./src/preview";

const previewConfig = loadPreviewStackConfig.pipe(Effect.orDie);

const gcsStateLayer = Layer.unwrap(
  previewConfig.pipe(Effect.map((config) => GCP.state({ bucketName: config.stateBucket }))),
);

/**
 * Disposable per-run GCP preview stack for Kvitbit full-stack E2E tests.
 * Uses the shared foundation in `kvitbit-preview` (VPC, NAT, Artifact Registry, state bucket)
 * and provisions per-run Cloud Run (`cluster` mode), GCE runner + Mailpit, and GCS bucket.
 */
export default Alchemy.Stack(
  KVITBIT_PREVIEW_STACK_NAME,
  {
    providers: GCP.providers(),
    state: gcsStateLayer,
  },
  previewConfig.pipe(Effect.flatMap(declarePreviewStack), Effect.orDie),
);
