import { describe, expect, it } from "vitest";
import { hexToRgb } from "./promptColor";

describe("hexToRgb", () => {
  it("turns #rrggbb into space-separated channels", () => {
    expect(hexToRgb("#22c55e")).toBe("34 197 94");
    expect(hexToRgb("#FFFFFF")).toBe("255 255 255");
  });
  it("rejects anything else, so an empty colour means off", () => {
    expect(hexToRgb("")).toBeNull();
    expect(hexToRgb("green")).toBeNull();
    expect(hexToRgb("#fff")).toBeNull();
  });
});
