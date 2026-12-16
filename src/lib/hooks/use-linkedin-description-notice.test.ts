import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import { SYSTEM_ERROR_TEXT } from "@/lib/api/error-text";
import {
  captureNotice, captureOf, DESCRIPTION_NOT_READ, DESCRIPTION_NOT_SAVED, DESCRIPTION_NOT_YOURS, DESCRIPTION_SAVED, type CaptureMessage,
} from "./use-linkedin-description-notice";

const page = { window: {}, origin: "https://app.benchq.test" };
const message: CaptureMessage = { type: "benchq-linkedin-description", postingId: "post-1", outcome: "saved", status: null };
const from = (data: unknown, overrides: Partial<{ source: unknown; origin: string }> = {}) =>
  ({ source: page.window, origin: page.origin, data, ...overrides });

describe("the extension's word about a LinkedIn preview's description (2026-12-10)", () => {
  it("is taken only from this page itself, for this job, in its own shape", () => {
    expect(captureOf(from(message), page, "post-1")).toEqual(message);
    expect(captureOf(from(message, { source: {} }), page, "post-1")).toBeNull();
    expect(captureOf(from(message, { origin: "https://www.linkedin.com" }), page, "post-1")).toBeNull();
    expect(captureOf(from(message), page, "post-2")).toBeNull();
    expect(captureOf(from({ ...message, outcome: "<b>Saved</b>" }), page, "post-1")).toBeNull();
    expect(captureOf(from({ ...message, type: "other" }), page, "post-1")).toBeNull();
    expect(captureOf(from("benchq-linkedin-description"), page, "post-1")).toBeNull();
  });

  it("says the description is saved only once BenchQ's copy of the job has it", async () => {
    expect(await captureNotice(message, async () => ({ description: "Build the payments API." })))
      .toEqual({ message: DESCRIPTION_SAVED, tone: "success", reference: null });
    expect(DESCRIPTION_SAVED).toBe("Job description saved successfully.");
    expect(await captureNotice(message, async () => ({ description: "  " })))
      .toEqual({ message: DESCRIPTION_NOT_SAVED, tone: "danger", reference: null });
  });

  it("says why when BenchQ couldn't be asked, LinkedIn's page gave nothing, or the save was refused", async () => {
    const offline = await captureNotice(message, async () => { throw new ApiError("Can't reach the BenchQ backend.", "NETWORK", 0); });
    expect(offline).toEqual({ message: SYSTEM_ERROR_TEXT.NETWORK.message, tone: "danger", reference: null });
    const never = async () => { throw new Error("not read"); };
    expect((await captureNotice({ ...message, outcome: "unread" }, never)).message).toBe(DESCRIPTION_NOT_READ);
    expect((await captureNotice({ ...message, outcome: "failed", status: 403 }, never)).message).toBe(DESCRIPTION_NOT_YOURS);
    for (const status of [422, 500, null]) {
      expect(await captureNotice({ ...message, outcome: "failed", status }, never)).toEqual({ message: DESCRIPTION_NOT_SAVED, tone: "danger", reference: null });
    }
  });
});
