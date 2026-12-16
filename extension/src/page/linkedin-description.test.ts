// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLinkedInDescription } from "./linkedin-description";

const url = "https://www.linkedin.com/jobs/view/123456/";
const first = "Build services for the payments team and monitor their performance in production.";
const last = "Collaborate with security engineers to review changes before each release.";
const read = () => readLinkedInDescription(document, url);

function preview(description: string, button = "") {
  document.body.innerHTML = `
    <main>
      <h1>Software Engineer</h1><button>Apply</button><button>Save</button>
      <aside>Use AI to assess how you fit with Premium.</aside>
      <div>
        <div><h2>About the job</h2></div>
        <div><p>${description}</p>${button}</div>
        <div><h2>Benefits found in job post</h2><p>Added by LinkedIn</p></div>
      </div>
      <section><h2>Similar jobs</h2><p>An unrelated listing</p></section>
    </main>`;
}

afterEach(() => { document.body.innerHTML = ""; });

describe("LinkedIn preview description", () => {
  it("keeps the whole description already present under a collapsed More control", () => {
    preview(`${first}</p><ul><li>${last}</li></ul><p>Final job requirements.`, '<button aria-expanded="false">… more</button>');
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const click = vi.fn();
    toggle.addEventListener("click", click);
    expect(read()).toEqual({ url, description: [first, last, "Final job requirements."].join("\n") });
    expect(click).not.toHaveBeenCalled();
  });

  it("expands a teaser once and waits for the next read before returning text", () => {
    preview(`${first.slice(0, 60)}…`, '<button aria-expanded="false">… more</button>');
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
    const click = vi.fn();
    toggle.addEventListener("click", click);
    expect(read()).toBeNull();
    expect(read()).toBeNull();
    expect(click).toHaveBeenCalledOnce();
    toggle.previousElementSibling!.textContent = `${first} ${last}`;
    expect(read()?.description).toBe(`${first} ${last}`);
  });

  it("uses a matching structured posting when it proves the teaser has a continuation", () => {
    preview(`${first.slice(0, 60)}…`, '<button aria-expanded="false">… more</button>');
    const script = document.createElement("script");
    script.type = "application/ld+json";
    script.textContent = JSON.stringify({ "@graph": [
      { "@type": "JobPosting", url: "https://www.linkedin.com/jobs/view/999", description: "Another job. ".repeat(15) },
      { "@type": "JobPosting", url, description: `<p>${first}</p><p>${last}</p>` },
    ] });
    document.body.append(script);
    expect(read()?.description).toBe(`${first}\n${last}`);
  });

  it("never falls back to the entire page or reads a different site", () => {
    document.body.innerHTML = `<h1>Software Engineer</h1><button>Apply</button><p>${first}</p>`;
    expect(read()).toBeNull();
    preview(first);
    expect(readLinkedInDescription(document, "https://careers.example/jobs/view/123456/")).toBeNull();
    expect(readLinkedInDescription(document, `${url}?currentJobId=999`)).toBeNull();
  });
});
