import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { Platform } from "react-native";
import { clientRoot } from "../testing/client-root";
import { TestProviders } from "../testing/providers";
import { TimeField, type TimeFieldProps } from "./time-field";
import {
  formatTime24,
  HOUR_ROWS,
  initialTimeOfDay,
  MINUTE_ROWS,
  parseTime24,
  stepHour,
  stepMinute,
} from "./time-field-model";

const root = clientRoot();

const readProps = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

const hostProp = (element: Element | null, name: string) => {
  const host = Option.getOrThrow(Option.fromNullishOr(element));
  const key = Arr.findFirst(Rec.keys(host), (k) => Str.startsWith("__reactProps$")(k));
  return Option.flatMap(key, (k) => readProps(Reflect.get(host, k))).pipe(
    Option.map((props) => props[name]),
    Option.getOrThrow,
  );
};

const query = (selector: string) => root.container().querySelector(selector);
const call = (element: Element | null, handler: string, ...args: ReadonlyArray<unknown>) =>
  act(() => {
    const fn = Option.some(hostProp(element, handler)).pipe(
      Option.filter(Predicate.isFunction),
      Option.getOrThrow,
    );
    Reflect.apply(fn, undefined, args);
  });

const renderTimeField = (
  props: Partial<TimeFieldProps> & Pick<TimeFieldProps, "value" | "onChange">,
) =>
  root.render(
    <TestProviders locale="en">
      <TimeField label="From" testID="quiet-start" {...props} />
    </TestProviders>,
  );

describe("time-field-model", () => {
  test("parses and formats strict 24-hour HH:MM values", () => {
    expect(parseTime24("22:00")).toEqual({ hour: 22, minute: 0 });
    expect(parseTime24("07:45")).toEqual({ hour: 7, minute: 45 });
    expect(parseTime24("24:00")).toBeUndefined();
    expect(parseTime24("09:60")).toBeUndefined();
    expect(parseTime24("9:00")).toBeUndefined();
    expect(formatTime24({ hour: 7, minute: 5 })).toBe("07:05");
    expect(initialTimeOfDay({ value: "bad" })).toEqual({ hour: 9, minute: 0 });
  });

  test("wraps hour and minute steppers and provides complete preset grids", () => {
    expect(stepHour({ hour: 0, delta: -1 })).toBe(23);
    expect(stepHour({ hour: 23, delta: 1 })).toBe(0);
    expect(stepMinute({ minute: 0, delta: -1 })).toBe(59);
    expect(stepMinute({ minute: 59, delta: 1 })).toBe(0);
    expect(Arr.flatten(HOUR_ROWS)).toHaveLength(24);
    expect(Arr.flatten(MINUTE_ROWS)).toHaveLength(12);
  });
});

describe("TimeField interaction", () => {
  test("opens picker, selects hour and minute (plus fine stepper), and commits HH:MM", async () => {
    const picked: string[] = [];
    let blurs = 0;
    await renderTimeField({
      value: "22:00",
      onChange: (next) => picked.push(next),
      onBlur: () => {
        blurs++;
      },
    });

    expect(query('[testid="quiet-start"]')?.textContent).toBe("22:00");
    expect(hostProp(query("Modal"), "visible")).toBe(false);

    await call(query('[testid="quiet-start"]'), "onPress");
    expect(hostProp(query("Modal"), "visible")).toBe(true);

    // Pick hour 06 -> advances to minute grid, pick 30, then step +1 -> 06:31.
    await call(query('[testid="quiet-start-hour-06"]'), "onPress");
    await call(query('[testid="quiet-start-minute-30"]'), "onPress");
    await call(query('[testid="quiet-start-minute-inc"]'), "onPress");
    await call(query('[testid="quiet-start-confirm"]'), "onPress");

    expect(picked).toEqual(["06:31"]);
    expect(blurs).toBe(1);
    expect(hostProp(query("Modal"), "visible")).toBe(false);

    // Confirming the already-selected time closes the picker without firing onChange or onBlur.
    await call(query('[testid="quiet-start"]'), "onPress");
    await call(query('[testid="quiet-start-confirm"]'), "onPress");
    expect(picked).toEqual(["06:31"]);
    expect(blurs).toBe(1);
    expect(hostProp(query("Modal"), "visible")).toBe(false);
    await root.render(null);
  });

  test("inline mode expands inline, steps hour/minute, and disabled state disables trigger", async () => {
    const picked: string[] = [];
    await renderTimeField({
      value: "07:00",
      inline: true,
      onChange: (next) => picked.push(next),
    });
    expect(query("Modal")).toBeNull();
    await call(query('[testid="quiet-start"]'), "onPress");
    await call(query('[testid="quiet-start-hour-inc"]'), "onPress");
    await call(query('[testid="quiet-start-hour-dec"]'), "onPress");
    await call(query('[testid="quiet-start-part-minute"]'), "onPress");
    await call(query('[testid="quiet-start-minute-dec"]'), "onPress");
    await call(query('[testid="quiet-start-part-hour"]'), "onPress");
    await call(query('[testid="quiet-start-confirm"]'), "onPress");
    expect(picked).toEqual(["07:59"]);

    await renderTimeField({
      value: "07:00",
      inline: true,
      disabled: true,
      onChange: () => undefined,
    });
    expect(hostProp(query('[testid="quiet-start"]'), "disabled")).toBe(true);
    await root.render(null);
  });

  test("renders native HTML time input on web", async () => {
    const previousOs = Platform.OS;
    Object.assign(Platform, { OS: "web" });
    try {
      const picked: string[] = [];
      let blurs = 0;
      await renderTimeField({
        value: "22:00",
        onChange: (next) => picked.push(next),
        onBlur: () => {
          blurs++;
        },
      });
      const input = query('input[data-testid="quiet-start"]');
      expect(input).not.toBeNull();
      expect(input?.getAttribute("type")).toBe("time");
      await call(input, "onFocus");
      await call(input, "onChange", { target: { value: "21:30" } });
      await call(input, "onBlur");
      expect(picked).toEqual(["21:30"]);
      expect(blurs).toBe(1);
      await root.render(null);
    } finally {
      Object.assign(Platform, { OS: previousOs });
    }
  });
});
