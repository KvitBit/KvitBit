/**
 * Test stand-ins and helpers for inspecting or intercepting persisted mobile key-value storage
 * without importing `@react-native-async-storage/async-storage` directly in feature tests.
 */
import { spyOn } from "bun:test";
import AsyncStorage from "@react-native-async-storage/async-storage";

export const testAsyncStorage = {
  getItem: (key: string): Promise<string | null> => AsyncStorage.getItem(key),
  setItem: (key: string, value: string): Promise<void> => AsyncStorage.setItem(key, value),
  removeItem: (key: string): Promise<void> => AsyncStorage.removeItem(key),
  spySetItem: (
    impl: (
      key: string,
      value: string,
      fallback: (key: string, value: string) => Promise<void>,
    ) => Promise<void>,
  ) => {
    const original = AsyncStorage.setItem.bind(AsyncStorage);
    return spyOn(AsyncStorage, "setItem").mockImplementation((key, value) =>
      impl(key, value, original),
    );
  },
};
