import { afterEach, describe, expect, it, vi } from "vitest";
import { addJob, getCandidateJob, getSavedApplications, getSession, markApplied, postingText } from "./api";

/** The backend's RFC 9457 error bodies (step 4b): `failureOf` shows `detail` for a refused request and its own words
 * for a 5xx. */
const problem = (status: number, body: object) => vi.fn(async () => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/problem+json" },
}));

async function failure(status: number, body: object): Promise<Error & { status?: number }> {
  vi.stubGlobal("fetch", problem(status, body));
  return getSession().then(() => { throw new Error("expected the request to fail"); }, (error: Error) => error);
}

afterEach(() => { vi.unstubAllGlobals(); });

const job = { id: "app", candidate_id: "candidate", status: "saved", title: "Engineer", company: "Example",
  location: null, url: null, status_revision: 7 };
const appliedField = { label: "Title", value: "Engineer", required: true, source: "autofill" as const };

it("retries the specific legacy validation refusal with the same application command", async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({ detail: "Invalid form data." }, { status: 400 }))
    .mockResolvedValueOnce(Response.json(job));
  vi.stubGlobal("fetch", send);
  await markApplied(job, { fields: [{ ...appliedField, origin: "saved" }] }, "resume");
  const [[url, first], [retryUrl, retry]] = send.mock.calls;
  expect(retryUrl).toBe(url);
  expect(JSON.parse(retry.body)).toEqual({ ...JSON.parse(first.body), form_data: { fields: [appliedField] } });
});

it.each([403, 409])("never retries a refused or stale command (%s)", async status => {
  const send = problem(status, { detail: "Invalid form data." });
  vi.stubGlobal("fetch", send);
  await expect(markApplied(job, { fields: [{ ...appliedField, origin: "saved" }] })).rejects.toMatchObject({ status });
  expect(send).toHaveBeenCalledTimes(1);
});

it("says on every request to BenchQ that it comes from the extension", async () => {
  const send = vi.fn(async () => Response.json({ principal: null }));
  vi.stubGlobal("fetch", send);
  await getSession();
  const [, init] = send.mock.calls[0]! as unknown as [string, RequestInit];
  expect(init.headers).toMatchObject({ "X-BenchQ-Client": "extension", "Content-Type": "application/json" });
});

it("restores a captured logo only on the corresponding saved application", async () => {
  const local: Record<string, unknown> = {};
  vi.stubGlobal("chrome", { storage: { local: { set: async (items: object) => Object.assign(local, items), get: async () => local } } });
  const saved = { id: "a1", title: "Engineer", company: "Acme", status: "saved" };
  const send = vi.fn().mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json({ applications: [saved, { ...saved, id: "a2" }] }))
    .mockResolvedValueOnce(Response.json({ applications: [] }));
  vi.stubGlobal("fetch", send);
  const logoUrl = "https://acme.example/logo.svg";
  const job = { ...saved, url: "https://jobs.example/42", isJobPage: true, description: "Build things.", location: null, logoUrl };
  expect((await addJob("c1", job)).logoUrl).toBe(logoUrl);
  expect(JSON.parse(send.mock.calls[0]![1].body).job).not.toHaveProperty("logoUrl");
  expect((await getSavedApplications("c1")).map(app => app.logoUrl)).toEqual([logoUrl, undefined]);
});

it("keeps a captured logo when BenchQ tidies the company's name, never for another company", async () => {
  const local: Record<string, unknown> = {};
  vi.stubGlobal("chrome", { storage: { local: { set: async (items: object) => Object.assign(local, items), get: async () => local } } });
  // The page said "Acme Inc"; BenchQ saved it as "Acme, Inc.".
  const saved = { id: "a1", title: "Engineer", company: "Acme, Inc.", status: "saved" };
  const send = vi.fn().mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json({ applications: [saved, { ...saved, id: "a2" }] }))
    .mockResolvedValueOnce(Response.json({ applications: [] }));
  vi.stubGlobal("fetch", send);
  const logoUrl = "https://acme.example/logo.svg";
  const job = { title: "Engineer", company: "Acme Inc", url: "https://jobs.example/42", isJobPage: true, description: "Build things.", location: null, logoUrl };
  expect((await addJob("c1", job)).logoUrl).toBe(logoUrl);
  expect((await getSavedApplications("c1")).map(app => app.logoUrl)).toEqual([logoUrl, undefined]);
  const other = vi.fn().mockResolvedValueOnce(Response.json({ ...saved, id: "a3", company: "Globex" }));
  vi.stubGlobal("fetch", other);
  expect((await addJob("c1", job)).logoUrl).toBeUndefined();
  expect(Object.keys(local).some((key) => key.endsWith(":a3"))).toBe(false);
});

it("saves the page's logo with the job, and shows the logo BenchQ saved with it", async () => {
  vi.stubGlobal("chrome", { storage: { local: { set: async () => undefined, get: async () => ({}) } } });
  const saved = { id: "a1", title: "Engineer", company: "Acme", status: "saved", logo_url: "https://acme.example/logo.svg" };
  const send = vi.fn().mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json({ applications: [saved, { ...saved, id: "a2", logo_url: "javascript:alert(1)" }] }))
    .mockResolvedValueOnce(Response.json({ applications: [] }));
  vi.stubGlobal("fetch", send);
  const added = await addJob("c1", { title: "Engineer", company: "Acme", url: "https://jobs.example/42", isJobPage: true, description: "Build things.",
    location: null, logoUrl: "https://acme.example/logo.svg" });
  expect(JSON.parse(send.mock.calls[0]![1].body).job.logo_url).toBe("https://acme.example/logo.svg");
  // One name for the logo on screen: BenchQ's `logo_url` is read as `logoUrl`, never kept beside it.
  expect(added.logoUrl).toBe("https://acme.example/logo.svg");
  expect(added).not.toHaveProperty("logo_url");
  const listed = await getSavedApplications("c1");
  expect(listed.map((app) => app.logoUrl)).toEqual(["https://acme.example/logo.svg", undefined]);
  expect(listed[0]).not.toHaveProperty("logo_url");
});

it("reads a saved job's posting with what its page stated, for its details page", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "p1", title: "Analytics Engineer", company: "Reddit", location: "Remote",
    apply_url: "https://jobs.example/1", description: "Text.", description_html: "<p>Text.</p>", employment_type: "Full-time",
    remote_mode: "ONSITE", work_mode: null, posted_at: "2026-11-10", salary_min: 164200, salary_max: 229990, salary_currency: "USD",
    salary_period: "fortnight", requisition_id: "R1", logo_url: "https://reddit.example/logo.png" })));
  expect(await getCandidateJob("f1", "c1", "p1")).toEqual({ id: "p1", title: "Analytics Engineer", company: "Reddit", location: "Remote",
    url: "https://jobs.example/1", description: "Text.", descriptionHtml: "<p>Text.</p>", employmentType: "Full-time",
    // ONSITE is what BenchQ says when nothing says otherwise: not taken as stated. A period it doesn't know isn't one.
    workMode: null, postedAt: "2026-11-10", salaryMin: 164200, salaryMax: 229990, salaryCurrency: "USD", salaryPeriod: null,
    requisitionId: "R1", logoUrl: "https://reddit.example/logo.png" });
});

it("sends what the page states about the employer with Add job, and reads it back with the saved job (2026-12-10)", async () => {
  vi.stubGlobal("chrome", { storage: { local: { set: async () => undefined, get: async () => ({}) } } });
  const profile = { website: "https://acme.example/", industry: "Payments" };
  const send = vi.fn().mockResolvedValueOnce(Response.json({ id: "a1", title: "Engineer", company: "Acme", status: "saved" }))
    .mockResolvedValueOnce(Response.json({ id: "p1", title: "Engineer", company: "Acme", location: null, apply_url: null, company_profile: profile }));
  vi.stubGlobal("fetch", send);
  await addJob("c1", { title: "Engineer", company: "Acme", url: "https://jobs.example/42", isJobPage: true, description: "Build things.",
    location: null, companyProfile: profile });
  expect(JSON.parse(send.mock.calls[0]![1].body).job.company_profile).toEqual(profile);
  expect((await getCandidateJob("f1", "c1", "p1")).companyProfile).toEqual(profile);
});

describe("reading the backend's error body", () => {
  it("shows the detail of a 422 problem, not its field errors", async () => {
    const detail = "BenchQ couldn't take this as it was sent. Refresh the page and try again.";
    const error = await failure(422, {
      type: "about:blank", title: "Unprocessable Content", status: 422, detail, code: "VALIDATION_FAILED", request_id: "r1",
      errors: [{ loc: ["body", "x"], msg: "Field required", type: "missing" }],
    });
    expect(error.message).toBe(detail);
    expect(error.status).toBe(422);
  });

  it("shows the detail of a 409 problem that carries extras", async () => {
    const error = await failure(409, {
      type: "about:blank", title: "Conflict", status: 409, detail: "This résumé is already Base 2.", code: "DUPLICATE_RESUME",
      request_id: "r2", base_resume_id: "base-2",
    });
    expect(error.message).toBe("This résumé is already Base 2.");
  });

  it("ignores the body of a 5xx", async () => {
    const error = await failure(500, {
      type: "about:blank", title: "Internal Server Error", status: 500, detail: "Something went wrong.", code: "INTERNAL", request_id: "r3",
    });
    expect(error.message).toBe("BenchQ had a problem on its side. Try again in a moment.");
  });

  it("still reports a 401 as an expired session", async () => {
    const error = await failure(401, {
      type: "about:blank", title: "Unauthorized", status: 401, detail: "Sign in again.", code: "SESSION_EXPIRED", request_id: "r4",
    });
    expect(error.message).toBe("SESSION_EXPIRED");
  });
});

describe("the posting Capture job details saves (2026-12-08)", () => {
  const description = "We build payment services in Java and Spring Boot for a fast-growing fintech team.";

  it("takes the page's description as it is when it names the job", () => {
    expect(postingText({ title: "Java Developer", company: "Acme", description: `Java Developer\n${description}` })).toBe(`Java Developer\n${description}`);
  });

  it("leads with the page's title and company when the description doesn't name the title", () => {
    expect(postingText({ title: "Senior Engineer", company: "Acme", description })).toBe(`Senior Engineer\nAcme\n\n${description}`);
  });

  it("has nothing to save from a page without a description", () => {
    expect(postingText({ title: "Senior Engineer", company: "Acme", description: "Short." })).toBeNull();
  });
});
