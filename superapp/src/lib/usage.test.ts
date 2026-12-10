import { describe, expect, it } from "vitest";
import { usageLevel, usageRow } from "./usage";

describe("usage bar", () => {
  it("is green, then yellow under 30% left, red under 10%", () => {
    expect([usageLevel(55), usageLevel(29), usageLevel(9)]).toEqual(["green", "yellow", "red"]);
  });
  it("shows what is left, and a window past its reset as full", () => {
    const now = new Date(2026, 11, 10, 18, 0);
    const t = (h: number) => Math.round(new Date(2026, 11, 10, h, 0).getTime() / 1000);
    expect(usageRow("5h", { used_percentage: 92.4, resets_at: t(19) }, now)).toMatchObject({ left: 8, level: "red" });
    expect(usageRow("5h", { used_percentage: 92, resets_at: t(17) }, now)).toMatchObject({ left: 100, level: "green", resets: "reset" });
    expect(usageRow("7d", undefined, now)).toBeNull();
  });
});
