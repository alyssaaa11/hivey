import { describe, expect, it } from "vitest";
import { suggestReplies } from "./replies";

describe("suggestReplies", () => {
  it("offers the exact reply the agent asked for", () => {
    const t = '- **What I need from you:** reply "yes, no health articles". I\'ll then remove them.\n\nDONE: asked, awaiting yes';
    expect(suggestReplies(t)).toEqual([{ label: "yes, no health articles", send: "yes, no health articles" }]);
  });
  it("offers numbered options with their bold titles", () => {
    const t = "Options:\n\n1. **Quote-post the trailer.** Safest.\n2. **Upload screenshots.** Some risk.\n3. **Keep the illustrations** as they are.\n\nWhich one do you want?";
    expect(suggestReplies(t).map((r) => r.send)).toEqual(["1. Quote-post the trailer", "2. Upload screenshots", "3. Keep the illustrations"]);
  });
  it("offers yes / no for a yes-or-no question", () => {
    expect(suggestReplies("I found the bug in the parser.\n\nShould I push the fix?").map((r) => r.send)).toEqual(["Yes, go ahead.", "No, don't."]);
  });
  it("offers nothing for a plain report", () => {
    expect(suggestReplies("Done. Tests pass.\n\n1. Fixed a\n2. Fixed b")).toEqual([]);
  });
});
