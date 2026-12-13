import { spyOn } from "bun:test";
import * as Network from "expo-network";
import { act } from "react";

export function reconnectNetwork() {
  const online = { isConnected: true, isInternetReachable: true };
  const offline = { isConnected: false };
  const probe = spyOn(Network, "getNetworkStateAsync").mockResolvedValue(online);
  const listeners = new Set<(event: Network.NetworkState) => void>();
  const subscription = spyOn(Network, "addNetworkStateListener").mockImplementation((changed) => {
    listeners.add(changed);
    return {
      remove: () => {
        listeners.delete(changed);
      },
    };
  });
  return {
    disconnect: () => probe.mockResolvedValue(offline),
    reconnect: () =>
      act(() => {
        probe.mockResolvedValue(online);
        for (const changed of listeners) {
          changed(offline);
          changed(online);
        }
      }),
    restore: () => {
      probe.mockRestore();
      subscription.mockRestore();
    },
  };
}
