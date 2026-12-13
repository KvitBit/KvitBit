import { expect, test } from "bun:test";
import { Remote as RemoteOps, UiError } from "@kvitbit/ui-port/api";
import { clientRoot } from "../testing/client-root";
import { TestProviders } from "../testing/providers";
import { RemoteView } from "./remote-view";

const root = clientRoot();

test("a failed refresh and retry preserve unfinished input in the stale view", async () => {
  const ready = RemoteOps.ready("initial");
  const loading = RemoteOps.load(ready);
  const failed = RemoteOps.fail(loading, UiError.offline);
  const render = (state: RemoteOps<string, UiError>) =>
    root.render(
      <TestProviders>
        <RemoteView state={state} loading={null}>
          {(value) => <input defaultValue={value} />}
        </RemoteView>
      </TestProviders>,
    );
  await render(ready);
  const field = root.container().querySelector("input");
  if (field === null) throw new Error("Missing form field");
  field.value = "unfinished";
  for (const state of [loading, failed, RemoteOps.load(failed), ready]) {
    await render(state);
    expect(root.container().querySelector("input")?.value).toBe("unfinished");
  }
});
