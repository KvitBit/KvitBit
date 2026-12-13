import { describe, expect, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Appearance } from "react-native";
import appConfig from "../../app.json" with { type: "json" };
import {
  currentSplashReloadScreen,
  SPLASH_MARK_HEIGHT,
  splashReloadScreen,
} from "./splash-surface";

const SplashPlugin = Schema.Tuple([
  Schema.Literal("expo-splash-screen"),
  Schema.Struct({
    image: Schema.String,
    imageWidth: Schema.Finite,
    backgroundColor: Schema.String,
    dark: Schema.Struct({ image: Schema.String, backgroundColor: Schema.String }),
  }),
]);

const nativeSplash = Option.getOrThrow(
  Arr.findFirst(appConfig.expo.plugins, (entry) => Schema.decodeUnknownOption(SplashPlugin)(entry)),
)[1];

// Plugin paths are relative to apps/mobile, two levels above this file.
const pngDataUri = async (path: string) =>
  `data:image/png;base64,${Buffer.from(await Bun.file(new URL(`../../${path}`, import.meta.url)).bytes()).toString("base64")}`;

describe("splashReloadScreen", () => {
  test.each([
    ["light", nativeSplash.backgroundColor, nativeSplash.image],
    ["dark", nativeSplash.dark.backgroundColor, nativeSplash.dark.image],
  ] as const)(
    "draws the %s native splash with no spinner",
    async (scheme, backgroundColor, image) => {
      expect(splashReloadScreen({ scheme, platform: "ios" })).toEqual({
        backgroundColor,
        image: {
          url: await pngDataUri(image),
          width: nativeSplash.imageWidth,
          height: nativeSplash.imageWidth,
          scale: 1,
        },
        spinner: { enabled: false },
        fade: false,
      });
      expect(nativeSplash.imageWidth).toBe(SPLASH_MARK_HEIGHT);
    },
  );

  test("fades out only on Android, where it hides before React's first frame", () => {
    expect(splashReloadScreen({ scheme: "light", platform: "android" }).fade).toBe(true);
    expect(splashReloadScreen({ scheme: "light", platform: "ios" }).fade).toBe(false);
  });
});

describe("currentSplashReloadScreen", () => {
  test.each([
    ["dark", "dark"],
    ["light", "light"],
    [null, "light"],
  ] as const)("follows the system scheme %p", (system, scheme) => {
    const getColorScheme = spyOn(Appearance, "getColorScheme").mockReturnValue(system);
    try {
      expect(currentSplashReloadScreen()).toEqual(
        splashReloadScreen({ scheme, platform: "android" }),
      );
    } finally {
      getColorScheme.mockRestore();
    }
  });
});
