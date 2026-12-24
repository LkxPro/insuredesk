import { expect, it } from "vitest";
import { readPresetLines } from "./call-loss-preset-lines.ts";

it("skips missing presets and validates operator-provided lines", () => {
  const line = { calledNumberRaw: "00860000000", skillGroup: "测试组" };
  expect(readPresetLines(undefined)).toEqual([]);
  expect(readPresetLines(JSON.stringify([line]))).toEqual([line]);
  for (const data of [[line, line], [{ ...line, skillGroup: " " }], [{}]]) {
    expect(() => readPresetLines(JSON.stringify(data))).toThrow(
      "Invalid CALL_LOSS_PRESET_LINES_JSON",
    );
  }
  expect(() => readPresetLines("invalid")).toThrow("Invalid CALL_LOSS_PRESET_LINES_JSON");
});
