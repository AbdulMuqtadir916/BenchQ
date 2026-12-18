// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readJob } from "./job";

/**
 * Job detection on real pages (2026-12-10): job pages and other pages found on the web, rendered in Chromium and kept
 * trimmed (no scripts but JSON-LD, no styles; what the page didn't draw marked `data-bq-hidden`), split by site into
 * the pages detection was tuned on and held-out ones it never was. The goal: 99% of readable job pages known as job
 * pages, the held-out ones included, and no list, careers home or job-description template taken for one.
 */
const DIR = join(__dirname, "../test/job-pages/");
type Entry = { id: string; url: string; kind: "job" | "other"; split: "tune" | "heldout"; site: string };
const manifest: Entry[] = existsSync(`${DIR}manifest.json`) ? JSON.parse(readFileSync(`${DIR}manifest.json`, "utf8")) : [];
const GOAL = 0.99;

function pageOf(entry: Entry): Document {
  const html = gunzipSync(readFileSync(`${DIR}${entry.id}.html.gz`)).toString("utf8");
  const doc = new DOMParser().parseFromString(html, "text/html");
  // Links resolve against the page's own address, and what the page didn't draw stays undrawn.
  const base = doc.createElement("base");
  base.href = entry.url;
  doc.head.prepend(base);
  const style = doc.createElement("style");
  style.textContent = "[data-bq-hidden]{display:none!important}";
  doc.head.append(style);
  return doc;
}

const isJobPage = (entry: Entry) => readJob(pageOf(entry), entry.url).isJobPage;

const drawn = Element.prototype.getClientRects;
beforeAll(() => {
  Element.prototype.getClientRects = function getClientRects(this: Element) {
    return (this.closest("[data-bq-hidden]") ? [] : [{}]) as unknown as DOMRectList;
  };
});
afterAll(() => {
  Element.prototype.getClientRects = drawn;
});

describe.skipIf(manifest.length === 0)("job detection on real pages (2026-12-10)", () => {
  it.each(["tune", "heldout"] as const)("knows the %s job pages as job pages (goal: 99 in 100)", (split) => {
    const pages = manifest.filter((entry) => entry.kind === "job" && entry.split === split);
    const missed = pages.filter((entry) => !isJobPage(entry)).map((entry) => entry.url);
    const rate = 1 - missed.length / pages.length;
    console.info(`job detection, ${split}: ${(rate * 100).toFixed(1)}% of ${pages.length} job pages`);
    expect(rate, `missed:\n${missed.join("\n")}`).toBeGreaterThanOrEqual(GOAL);
  }, 900_000);

  it.each(["tune", "heldout"] as const)("takes none of the %s other pages (lists, careers homes, guides) for a job page", (split) => {
    const wrong = manifest.filter((entry) => entry.kind === "other" && entry.split === split && isJobPage(entry)).map((entry) => entry.url);
    expect(wrong).toEqual([]);
  }, 900_000);
});
