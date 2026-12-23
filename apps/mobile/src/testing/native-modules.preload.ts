import { mock } from "bun:test";
import * as EffectArray from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { createContext, useContext } from "react";
import { expoRouterStandIn } from "./expo-router-stand-in";
import { TestWindowDimensions } from "./window-dimensions";

// React Native defines `__DEV__` before any module runs, and Expo's modules
// read it on import. Tests run as a release build; one that switches it on
// puts `false` back when it ends, so no file depends on the order it runs in.
Object.assign(globalThis, { __DEV__: false });

/**
 * Bun can't load React Native or Expo's native modules, so tests get small
 * stand-ins for the parts the auth code touches: the platform, the app
 * scheme, and crypto backed by Node's.
 */
// React Native's `StyleSheet.flatten`: nested arrays merged left to right,
// falsy entries skipped.
const StyleFields = Schema.Record(Schema.String, Schema.Unknown);
const decodeStyle = Schema.decodeUnknownOption(StyleFields);

type StyleInput = typeof StyleFields.Type | Array<StyleInput> | false | number | null | undefined;

const flattenStyle = (style: StyleInput): typeof StyleFields.Type | undefined =>
  EffectArray.isArray(style)
    ? EffectArray.reduce(style, {}, (merged, entry) => Object.assign(merged, flattenStyle(entry)))
    : Option.getOrUndefined(decodeStyle(style));

const resolve = <A>(read: () => A) => Effect.runPromise(Effect.sync(read));

const interpolate = <Value>(config: { readonly outputRange: readonly Value[] }) =>
  config.outputRange[0];
const noop = (): void => undefined;
const InertStatusBar = () => null;

class AnimatedValue {
  private value: number;
  private readonly listeners = new Map<string, (state: { readonly value: number }) => void>();
  private nextListenerId = 0;

  constructor(value: number) {
    this.value = value;
  }
  setValue(value: number) {
    this.value = value;
    for (const listener of this.listeners.values()) {
      listener({ value });
    }
  }
  readonly interpolate = interpolate;
  readonly addListener = (listener: (state: { readonly value: number }) => void): string => {
    const id = String(this.nextListenerId++);
    this.listeners.set(id, listener);
    return id;
  };
  readonly removeListener = (id: string): void => {
    this.listeners.delete(id);
  };
  readonly removeAllListeners = (): void => {
    this.listeners.clear();
  };
  readonly stopAnimation = noop;
  valueOf() {
    return this.value;
  }
}

const stillAnimation = () => ({
  start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
  stop: () => undefined,
  reset: () => undefined,
});

mock.module("react-native", () => ({
  // Host components stand in as their names, so a test can read the element
  // tree a component returns without a native renderer.
  ActivityIndicator: "ActivityIndicator",
  FlatList: "FlatList",
  Image: "Image",
  SectionList: "SectionList",
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Modal: "Modal",
  Pressable: "Pressable",
  RefreshControl: "RefreshControl",
  ScrollView: "ScrollView",
  Switch: "Switch",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  StyleSheet: {
    absoluteFill: {},
    create: <Styles>(styles: Styles) => styles,
    flatten: flattenStyle,
    hairlineWidth: 1,
  },
  AccessibilityInfo: {
    announceForAccessibility: () => undefined,
    isReduceMotionEnabled: () => resolve(() => false),
    isHighTextContrastEnabled: () => resolve(() => false),
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: {
    OS: "android",
    select: <A>(options: { android?: A; native?: A; default?: A }) =>
      options.android ?? options.native ?? options.default,
  },
  NativeModules: {},
  DeviceEventEmitter: { addListener: () => ({ remove: () => undefined }) },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {
    addEventListener: () => ({ remove: () => undefined }),
    openURL: () => resolve(() => undefined),
  },
  BackHandler: {
    addEventListener: () => ({ remove: () => undefined }),
  },
  // Animations stand still: values keep what they were set to and every
  // animation finishes at once when started.
  Animated: {
    View: "Animated.View",
    Text: "Animated.Text",
    Value: AnimatedValue,
    createAnimatedComponent: <Component>(component: Component) => component,
    timing: stillAnimation,
    spring: stillAnimation,
    loop: stillAnimation,
    sequence: stillAnimation,
    parallel: stillAnimation,
    delay: stillAnimation,
  },
  LayoutAnimation: {
    configureNext: () => undefined,
    Presets: { easeInEaseOut: {} },
  },
  Easing: {
    bezier: () => (t: number) => t,
    ease: (t: number) => t,
    in: <A>(easing: A) => easing,
    out: <A>(easing: A) => easing,
    inOut: <A>(easing: A) => easing,
    linear: (t: number) => t,
    quad: (t: number) => t,
    cubic: (t: number) => t,
  },
  Keyboard: {
    addListener: () => ({ remove: () => undefined }),
    dismiss: () => undefined,
    isVisible: () => false,
    metrics: () => undefined,
  },
  Share: {
    share: () => resolve(() => ({ action: "sharedAction" })),
    sharedAction: "sharedAction",
    dismissedAction: "dismissedAction",
  },
  Alert: { alert: () => undefined },
  Appearance: { getColorScheme: () => "light" },
  useColorScheme: () => "light",
  useWindowDimensions: () => useContext(TestWindowDimensions),
}));

// Insets come from the context, as in the library, so a test can provide some.
const SafeAreaInsetsContext = createContext({
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
});

mock.module("react-native-safe-area-context", () => ({
  SafeAreaInsetsContext,
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => useContext(SafeAreaInsetsContext),
}));

// Uniwind runtime stand-in for Bun unit tests (records theme and CSS variable syncs).
export const uniwindState = {
  currentTheme: "light",
  themes: ["light", "dark"],
  hasAdaptiveThemes: false,
  vars: EffectRecord.fromEntries([
    ["light", EffectRecord.empty<string, string | number>()],
    ["dark", EffectRecord.empty<string, string | number>()],
  ]),
};

const uniwindPassThrough = ({ children }: { readonly children?: unknown }) => children ?? null;

mock.module("uniwind", () => ({
  Uniwind: {
    get themes() {
      return uniwindState.themes;
    },
    get hasAdaptiveThemes() {
      return uniwindState.hasAdaptiveThemes;
    },
    get currentTheme() {
      return uniwindState.currentTheme;
    },
    setTheme: (theme: string) => {
      uniwindState.currentTheme = theme;
    },
    updateCSSVariables: (theme: string, vars: Record<string, string | number>) => {
      uniwindState.vars[theme] = { ...(uniwindState.vars[theme] ?? {}), ...vars };
    },
    updateInsets: () => undefined,
    getCSSVariable: (name: string) => uniwindState.vars[uniwindState.currentTheme]?.[name],
  },
  withUniwind: <T>(Component: T): T => Component,
  useCSSVariable: (name: string) => uniwindState.vars[uniwindState.currentTheme]?.[name],
  useResolveClassNames: () => ({}),
  useUniwind: () => ({
    theme: uniwindState.currentTheme,
    hasAdaptiveThemes: uniwindState.hasAdaptiveThemes,
  }),
  ScopedTheme: uniwindPassThrough,
  ScopedVariables: uniwindPassThrough,
  LayoutDirection: uniwindPassThrough,
}));

// SVG elements stand in as their names, so a test can find the icon a
// component draws (Lucide draws through react-native-svg).
const svgElement = (name: string) => name;
mock.module("react-native-svg", () => ({
  default: svgElement("Svg"),
  Svg: svgElement("Svg"),
  Circle: svgElement("Circle"),
  ClipPath: svgElement("ClipPath"),
  Defs: svgElement("Defs"),
  Ellipse: svgElement("Ellipse"),
  G: svgElement("G"),
  Line: svgElement("Line"),
  LinearGradient: svgElement("LinearGradient"),
  Mask: svgElement("Mask"),
  Path: svgElement("Path"),
  Pattern: svgElement("Pattern"),
  Polygon: svgElement("Polygon"),
  Polyline: svgElement("Polyline"),
  RadialGradient: svgElement("RadialGradient"),
  Rect: svgElement("Rect"),
  Stop: svgElement("Stop"),
}));

// Seed expo-router before any test file loads so files that import it
// transitively never evaluate the real module, regardless of test order.
mock.module("expo-router", () => expoRouterStandIn());

mock.module("expo-router/react-navigation", () => ({
  getHeaderTitle: (
    options: { readonly title?: string; readonly headerTitle?: unknown },
    fallback: string,
  ) =>
    Schema.is(Schema.String)(options.headerTitle)
      ? options.headerTitle
      : (options.title ?? fallback),
  useHeaderHeight: () => 0,
}));

const CameraView = () => null;
mock.module("expo-camera", () => ({ CameraView }));

mock.module("expo-status-bar", () => ({
  StatusBar: InertStatusBar,
  setStatusBarStyle: () => undefined,
}));

mock.module("expo-constants", () => ({
  default: { expoConfig: { scheme: "kvitbit" } },
}));

const leadingSlash = /^\//;
mock.module("expo-linking", () => ({
  createURL: (path: string, options?: { readonly scheme?: string }) =>
    `${options?.scheme ?? "kvitbit"}://${EffectString.replace(leadingSlash, "")(path)}`,
}));

mock.module("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64" },
  randomUUID: SecureRandom.uuidV4Unsafe,
  getRandomBytes: SecureRandom.randomBytesUnsafe,
  getRandomBytesAsync: (byteCount: number) =>
    resolve(() => SecureRandom.randomBytesUnsafe(byteCount)),
  digestStringAsync: (
    _algorithm: string,
    value: string,
    options?: { readonly encoding?: "hex" | "base64" },
  ) => resolve(() => Bun.CryptoHasher.hash("sha256", value, options?.encoding ?? "hex")),
  digest: (_algorithm: string, data: Uint8Array) =>
    resolve(() => {
      const digest = Bun.CryptoHasher.hash("sha256", data);
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength);
    }),
}));

// The native auth client keeps its session here; a screen that links the
// auth client must load in a test file of its own, not only after another
// file mocked the client.
const secureItems = new Map<string, string>();
mock.module("expo-secure-store", () => ({
  getItem: (key: string) => secureItems.get(key) ?? null,
  setItem: (key: string, value: string) => {
    secureItems.set(key, value);
  },
  getItemAsync: (key: string) => resolve(() => secureItems.get(key) ?? null),
  setItemAsync: (key: string, value: string) =>
    resolve(() => {
      secureItems.set(key, value);
    }),
  deleteItemAsync: (key: string) =>
    resolve(() => {
      secureItems.delete(key);
    }),
}));

// Better Auth's Expo online manager loads this when a session atom mounts.
mock.module("../platform/pdf-page", () => ({ PdfPage: "pdf-page" }));
mock.module("expo/fetch", () => ({ fetch: globalThis.fetch }));
mock.module("expo-network", () => ({
  getNetworkStateAsync: () => resolve(() => ({ isConnected: true, isInternetReachable: true })),
  addNetworkStateListener: () => ({ remove: () => undefined }),
}));

// The app's consent answer loads from here and reads the device language.
// Tests provide their own consent; these keep its module graph loadable.
mock.module("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
  // The device doesn't say its clock: times follow the locale.
  getCalendars: () => [{ uses24hourClock: null }],
}));

const asyncStorageItems = new Map<string, string>();
mock.module("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: (key: string) => resolve(() => asyncStorageItems.get(key) ?? null),
    setItem: (key: string, value: string) =>
      resolve(() => {
        asyncStorageItems.set(key, value);
      }),
    removeItem: (key: string) =>
      resolve(() => {
        asyncStorageItems.delete(key);
      }),
    removeMany: (keys: readonly string[]) =>
      resolve(() => {
        for (const key of keys) asyncStorageItems.delete(key);
      }),
  },
}));

// The native Transfer module loads these, and they load expo-modules-core, which Bun can't
// parse. Screen tests install a fake Transfer, but Bun's file order decides whether the real
// module loads first, so the stubs keep every order loadable. transfer.test.ts overrides them.
const unavailable = () => Promise.reject(new Error("native file system unavailable in tests"));
mock.module("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  createUploadTask: () => ({ uploadAsync: unavailable }),
  deleteAsync: unavailable,
  downloadAsync: unavailable,
  EncodingType: { Base64: "base64" },
  FileSystemUploadType: { MULTIPART: 1 },
  getInfoAsync: unavailable,
  readAsStringAsync: unavailable,
  writeAsStringAsync: unavailable,
}));
mock.module("expo-document-picker", () => ({
  getDocumentAsync: () => resolve(() => ({ canceled: true, assets: null })),
}));
mock.module("expo-clipboard", () => ({
  setStringAsync: () => resolve(() => true),
}));
mock.module("expo-sharing", () => ({ shareAsync: unavailable }));
mock.module("expo-updates", () => ({
  isEnabled: false,
  isEmbeddedLaunch: true,
  runtimeVersion: null,
  updateId: null,
  createdAt: null,
  useUpdates: () => ({ restartCount: 0 }),
  checkForUpdateAsync: () =>
    resolve(() => ({
      isAvailable: false as const,
      isRollBackToEmbedded: false as const,
      manifest: undefined,
      reason: undefined,
    })),
  fetchUpdateAsync: () =>
    resolve(() => ({
      isNew: false as const,
      isRollBackToEmbedded: false as const,
      manifest: undefined,
    })),
  reloadAsync: () => resolve(() => undefined),
}));

// Analytics clients are built on this stand-in in every test file.
