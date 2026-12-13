import posthog from "posthog-js/dist/module.slim.no-external.js";
import { onCLS, onFCP, onINP, onLCP } from "web-vitals";

// The slim SDK has no performance extension. Keep observers local and discard
// PerformanceEntry objects (which may contain URLs or DOM elements).
export const analyticsSdk = {
  init: posthog.init.bind(posthog),
  capture: posthog.capture.bind(posthog),
  observeVitals(report: (name: string, value: number) => void) {
    for (const observe of [onCLS, onFCP, onINP, onLCP]) {
      observe(({ name, value }) => report(name, value));
    }
  },
};
