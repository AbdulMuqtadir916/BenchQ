import { describe, expect, it } from "vitest";
import { cleanUploadLabel } from "./scan";

describe("an upload's label without its buttons' words (2026-12-13)", () => {
  it.each([["Resume Replace file", "Resume"], ["Resume/CV Choose file", "Resume/CV"], ["Cover letter No file chosen", "Cover letter"],
    ["Attach resume or drag and drop", "Attach resume"], ["Choose file", "Choose file"], ["Choose a file to upload", "Choose a file to upload"]])("%s -> %s", (label, want) => {
    expect(cleanUploadLabel(label)).toBe(want);
  });
});
