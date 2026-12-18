import { describe, expect, it } from "vitest";
import { CapturedPostingDto, FirmJobDto, JobSearchesDto, toBackendCapture, toCapturedJob, toFirmJob, toJobSearches } from "./jobs";

const posting = {
  id: "7b2f0c3e-0000-4000-8000-000000000001", source: "freehire", job_id: "a".repeat(64),
  discovered_at: "2026-11-11T13:05:00+00:00", last_seen_at: "2026-11-11T14:00:00+00:00",
  title: "Java Developer", company: "Example Corp", apply_url: "https://jobs.example.test/1", location: "Austin, TX",
  countries: ["us"], posted_at: "2026-11-10", employment_type: "Full-time", skills: ["Java", "Spring"], is_closed: false,
};

describe("a job from the backend (docs/02 §6.z): what a posting knows, nothing invented", () => {
  it("maps the known fields and leaves the rest unknown", () => {
    const job = toFirmJob(FirmJobDto.parse({ ...posting, candidate_ids: ["c1", "c2"] }), "firm_hts");
    expect(job).toMatchObject({
      id: posting.id, firmId: "firm_hts", title: "Java Developer", normalisedTitle: "java-developer", description: "",
      company: { name: "Example Corp", normalisedName: "example-corp", clientType: "UNKNOWN", domain: "example.test", h1b: null, verification: null },
      city: "Austin, TX", state: null, country: "US", remoteMode: "ONSITE", employmentType: "FTE",
      rateMin: null, rateMax: null, salaryMin: null, salaryMax: null, applicantCount: null, excludesC2C: false,
      allowedWorkAuth: [], postedAt: "2026-11-10T00:00:00.000Z", applyUrl: "https://jobs.example.test/1", isActive: true,
      dedupe: { contentHash: posting.job_id, canonicalUrl: "https://jobs.example.test/1", duplicateOfJobId: null },
      provenance: { sourceType: "AGGREGATOR", sourceId: "freehire", legalBasis: "LICENSED_API", ingestedAt: "2026-11-11T13:05:00.000Z" },
      candidateIds: ["c1", "c2"],
    });
    expect(job.requirements.map((r) => [r.kind, r.category, r.value, r.isBlocker])).toEqual([["PREFERRED", "SKILL", "Java", false], ["PREFERRED", "SKILL", "Spring", false]]);
  });

  it("a remote location is remote; an unknown employment type, date or link stays unknown; a closed job is inactive", () => {
    const job = toFirmJob(FirmJobDto.parse({ ...posting, location: "Remote (US)", employment_type: "Contract", posted_at: "3 days ago",
      apply_url: "javascript:alert(1)", is_closed: true, candidate_ids: [] }), "firm_hts");
    expect(job).toMatchObject({ remoteMode: "REMOTE", employmentType: null, postedAt: null, applyUrl: null, isActive: false });
    expect(toFirmJob(FirmJobDto.parse({ ...posting, location: null, candidate_ids: [] }), "f").city).toBeNull();
    expect(toFirmJob(FirmJobDto.parse({ ...posting, location: "Austin, TX (Hybrid)", candidate_ids: [] }), "f").remoteMode).toBe("HYBRID");
  });

  it("a known H-1B sponsor is marked from the source; no mark is unknown, never \"doesn't sponsor\"", () => {
    expect(toFirmJob(FirmJobDto.parse({ ...posting, h1b_sponsor: true, candidate_ids: [] }), "f").company.h1b).toMatchObject({ sponsorsH1b: true, dataSource: "freehire.me" });
    expect(toFirmJob(FirmJobDto.parse({ ...posting, h1b_sponsor: false, candidate_ids: [] }), "f").company.h1b).toBeNull();
    expect(toFirmJob(FirmJobDto.parse({ ...posting, candidate_ids: [] }), "f").company.h1b).toBeNull();
  });

  it("an added job's company is what its page stated (2026-12-10), each fact only when stated", () => {
    const profile = { website: "https://acme.example.test", about: "Acme builds banks.", size: "1,001-5,000 employees", headquarters: "Atlanta, GA" };
    expect(toFirmJob(FirmJobDto.parse({ ...posting, company_profile: profile, candidate_ids: [] }), "f").company).toMatchObject({
      websiteUrl: "https://acme.example.test", about: "Acme builds banks.", industry: null, size: "1,001-5,000 employees", headquarters: "Atlanta, GA" });
    expect(toFirmJob(FirmJobDto.parse({ ...posting, company_profile: { website: "javascript:x" }, candidate_ids: [] }), "f").company.websiteUrl).toBeNull();
    expect(toFirmJob(FirmJobDto.parse({ ...posting, candidate_ids: [] }), "f").company).toMatchObject({ websiteUrl: null, about: null });
  });

  it("a captured job is its candidate's, and says how it was added", () => {
    const job = toCapturedJob(CapturedPostingDto.parse({ ...posting, source: "manual", candidate_id: "c9", created: true, description: "Line one.\nLine two." }), "firm_hts");
    expect(job).toMatchObject({ candidateIds: ["c9"], description: "Line one.\nLine two.", provenance: { sourceType: "MANUAL", legalBasis: "USER_SESSION" } });
  });

  it("the capture form sends only what the backend keeps", () => {
    expect(toBackendCapture({ candidateId: "c9", sourceUrl: "https://jobs.example.test/1", title: "T", companyName: "C", location: "", description: "D" }))
      .toEqual({ source: "manual", title: "T", company: "C", description: "D", url: "https://jobs.example.test/1", location: null });
  });
});

describe("a candidate's searches", () => {
  it("maps the running search, the finished ones, today's usage, the role and the places", () => {
    const searches = toJobSearches(JobSearchesDto.parse({
      running: { batch_id: "b1", kind: "search", run_id: "r1", state: "running", error_code: null, query: "Java Developer", place: "remote", country: "us", provider: "indeed", counts: null, user_id: "u1", started_at: "2026-11-11T14:00:00+00:00", finished_at: null },
      searches: [
        { batch_id: "b0", kind: "search", state: "success", error_code: null, query: "Java Developer", work_date: "2026-11-10", day: 2, batch: 3, counts: { found: 20, saved: 12, refreshed: 3, skipped_over_cap: 5, skipped_work_auth: 4, skipped_too_old: 6, skipped_not_remote: 1, skipped_adzuna: 2, skipped_level: 5, by_source: { linkedin: { saved: 7 }, indeed: { saved: 5 } } }, errors: { "freehire|remote": "timeout" }, started_at: "2026-11-11T13:00:00+00:00", finished_at: "2026-11-11T13:00:09+00:00" },
        { batch_id: "bx", kind: "search", state: "error", error_code: "timeout", query: "QA", counts: null, started_at: "2026-11-11T12:00:00+00:00", finished_at: "2026-11-11T12:00:30+00:00" },
        { batch_id: "bc", kind: "capture", state: "success", error_code: null, query: null, counts: null, started_at: "2026-11-11T11:00:00+00:00", finished_at: "2026-11-11T11:00:00+00:00" },
      ],
      usage: { jobs_saved_today: 47, jobs_cap: 100, attempts_today: 3, attempts_cap: 20, captures_today: 2, captures_cap: 20, resets_at: "2026-11-12T13:00:00+00:00" },
      role: "Java Developer",
      places: [{ value: "Austin, TX", label: "Austin, TX", kind: "home" }, { value: "remote", label: "Remote (anywhere in the US)", kind: "remote" }],
      workday: { start: "18:30", end: "04:00", timezone: "Asia/Kolkata", label: "6:30 PM – 4:00 AM", assigned_at: "2026-11-09T14:00:00+00:00",
        day_one: "2026-11-09", today: "2026-11-10", today_day: 2, days_worked: [2] },
    }));
    expect(searches.running).toMatchObject({ id: "b1", kind: "SEARCH", state: "RUNNING", newCount: 0, finishedAt: null, place: "remote" });
    expect(searches.searches[0].place).toBeNull();                    // a search from before places (2026-11-14)
    expect(searches.searches[0]).toMatchObject({ leftOutWorkAuthCount: 4, leftOutOldCount: 6, leftOutNotRemoteCount: 1, leftOutAdzunaCount: 2, leftOutLevelCount: 5 });
    expect(searches.searches[0]).toMatchObject({ newBySource: { linkedin: 7, indeed: 5 }, failedSources: ["freehire"] });   // Q90, Q93
    expect(searches.searches[1]).toMatchObject({ leftOutWorkAuthCount: 0, leftOutOldCount: 0, leftOutNotRemoteCount: 0, leftOutAdzunaCount: 0 });
    expect(searches.role).toBe("Java Developer");
    // The candidate's Days (decided 2026-11-17, Q152–Q174): each search's Day and batch, and the Days with work.
    expect(searches.searches[0]).toMatchObject({ workDate: "2026-11-10", day: 2, batch: 3 });
    expect(searches.searches[1]).toMatchObject({ workDate: null, day: null, batch: null });
    expect(searches.workday).toEqual({ start: "18:30", end: "04:00", timezone: "Asia/Kolkata", dayOne: "2026-11-09", today: "2026-11-10", todayDay: 2, daysWorked: [2] });
    expect(searches.places.map((p) => p.value)).toEqual(["Austin, TX", "remote"]);
    expect(searches.searches.map((s) => [s.kind, s.state, s.newCount, s.seenAgainCount, s.overLimitCount, s.errorCode])).toEqual([
      ["SEARCH", "SUCCESS", 12, 3, 5, null], ["SEARCH", "ERROR", 0, 0, 0, "timeout"], ["CAPTURE", "SUCCESS", 0, 0, 0, null],
    ]);
    expect(searches.usage).toEqual({ jobsToday: 47, jobsCap: 100, searchesToday: 3, searchesCap: 20, capturesToday: 2, capturesCap: 20, resetsAt: "2026-11-12T13:00:00.000Z" });
  });
});

describe("a job's Match and work mode from the backend (decided 2026-11-14)", () => {
  it("keeps each visible candidate's Match and the backend's work mode", () => {
    const job = toFirmJob(FirmJobDto.parse({ ...posting, remote_mode: "HYBRID", candidate_ids: ["c1"],
      matches: { c1: { score: 40, note: "no C2C or third-party candidates" } } }), "f");
    expect(job.matches).toEqual({ c1: { score: 40, note: "no C2C or third-party candidates" } });
    expect(job.remoteMode).toBe("HYBRID");
    expect(toFirmJob(FirmJobDto.parse({ ...posting, candidate_ids: [] }), "f").matches).toEqual({});
  });

  it("a captured job carries its own candidate's Match", () => {
    const job = toCapturedJob(CapturedPostingDto.parse({ ...posting, candidate_id: "c1", created: true, match: { score: 77, note: null } }), "f");
    expect(job.matches).toEqual({ c1: { score: 77, note: null } });
  });
});
