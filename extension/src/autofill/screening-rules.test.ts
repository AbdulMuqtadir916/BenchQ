import { describe, expect, it } from "vitest";
import { generalAnswer } from "./general-questions";
import { buildReview, typeOf } from "./review";
import type { BankEntry, TabField } from "./types";

const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: "f0", frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: true, current: "", options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
  ...overrides,
});
const keyed = (key: string, answer: string, items?: string[]): BankEntry => ({ id: key, question: key, answer, category: "OTHER", key, ...(items && { items }) });
const rights = {education: [], work: [], rights: [
  {country:"IN", authorized:true, now:false, future:false},
  {country:"GB", authorized:false, now:true}, {country:"NL", future:true}, {country:"KR",authorized:false},
]};
const inAustin = [keyed("address-city", "Austin"), keyed("address-region", "TX"), keyed("address-country", "United States")];
const ask = (label: string, bank: BankEntry[]) => generalAnswer(field(label), bank, undefined, null, []);

it("uses the saved city and state for a searchable residence and remote work location", () => {
  const prompt = field("As this role will be remote, please select where you reside and plan to work from remotely.", {
    kind: "combobox", choiceMode: "search",
  });
  expect(typeOf(prompt)).toBe("city-state");
  expect(buildReview([prompt], inAustin)[0]?.write).toMatchObject({ type: "choice", value: "Austin, TX, United States" });
});

it("uses country-specific future sponsorship without treating historical questions the same way", () => {
  const job = { title: "Engineer", company: "Example", location: "Chicago, US" };
  const history = { education: [], work: [], rights: [{ country: "US", now: false, future: true }] };
  const future = field("Will you ever in the future need visa sponsorship to work for any employer?");
  const past = field("Have you ever needed visa sponsorship?");
  expect(buildReview([future, past], [], job, [], history).map(row => row.proposed)).toEqual(["Yes", undefined]);
});

it("matches an authorization option only when the saved facts support its extra claim", () => {
  const prompt = field("Are you legally authorized to work in the United States?", {
    kind: "combobox", options: [
      { id: "none", label: "Yes, and I will not require employer sponsorship." },
      { id: "future", label: "Yes, but I may require employer sponsorship in the future." },
      { id: "current", label: "Yes, through a current employer-sponsored visa or permit." },
    ],
  });
  const run = (record: Record<string, unknown>) => buildReview([prompt], [], null, [], {
    education: [], work: [], rights: [{ country: "US", authorized: true, ...record }],
  })[0];
  expect(run({ now: false, future: true })?.proposed).toBe(prompt.options[1]?.label);
  expect(run({ now: true, future: true, transfer: true })?.status).toBe("manual");
  expect(run({ now: true, future: true, transfer: true, basis: "H-1B" })?.proposed).toBe(prompt.options[2]?.label);
});

describe("where the candidate is, from the saved address (2026-12-13)", () => {
  it("answers Yes for the saved city, state or country", () => {
    expect(ask("Are you based in Austin?", inAustin)).toBe("Yes");
    expect(ask("Are you currently located in Texas?", inAustin)).toBe("Yes");
    expect(ask("Are you based in the United States?", inAustin)).toBe("Yes");
  });

  it("answers No for another state, another country, or a known city abroad", () => {
    expect(ask("Are you based in California?", inAustin)).toBe("No");
    expect(ask("Are you based in the UAE?", inAustin)).toBe("No");
    expect(ask("Are you based out of Bangalore?", inAustin)).toBe("No");
  });

  it("leaves a place it can't place, or a candidate with no saved address", () => {
    expect(ask("Are you based in the Bay Area?", inAustin)).toBeUndefined();
    expect(ask("Are you based in Texas?", [])).toBeUndefined();
  });
});

describe("relocating to a named place (2026-12-13)", () => {
  it("answers No when the candidate won't relocate, Yes when the place is a preferred one", () => {
    expect(ask("Are you willing to relocate to Bangalore?", [...inAustin, keyed("relocation-willing", "No")])).toBe("No");
    expect(ask("Are you willing to relocate to Dallas?", [...inAustin, keyed("relocation-willing", "Yes"), keyed("preferred-locations", "Dallas, TX", ["Dallas, TX"])])).toBe("Yes");
  });

  it("leaves a willing candidate's answer for a place they didn't name", () => {
    expect(ask("Are you willing to relocate to Bangalore?", [...inAustin, keyed("relocation-willing", "Yes")])).toBeUndefined();
  });

  it("answers 'based in X or ready to relocate' from either fact", () => {
    expect(ask("Are you based in Paris or ready to relocate?", [...inAustin, keyed("relocation-willing", "Yes")])).toBe("Yes");
    expect(ask("Are you based in Paris or ready to relocate?", [...inAustin, keyed("relocation-willing", "No")])).toBe("No");
  });
});

describe("available to join in a month (2026-12-13)", () => {
  const next = (offset: number) => {
    const date = new Date(); date.setMonth(date.getMonth() + offset);
    return date.toLocaleString("en-US", { month: "long" });
  };
  it("answers from the notice period when no start date is saved", () => {
    expect(ask(`If successful would you be available to join in ${next(3)}?`, [keyed("notice-period-days", "14")])).toBe("Yes");
  });

  it("answers No when the saved start date is after that month", () => {
    const later = new Date(); later.setMonth(later.getMonth() + 6);
    expect(ask(`Would you be available to join in ${next(2)}?`, [keyed("start-date", later.toISOString().slice(0, 10))])).toBe("No");
  });

  it("leaves it when nothing says when the candidate can start", () => {
    expect(ask(`Would you be available to join in ${next(2)}?`, [])).toBeUndefined();
  });
});

describe("wordings forms used that BenchQ missed (2026-12-13)", () => {
  it("reads citizenship status as the work status, and school questions as the school", () => {
    expect(typeOf(field("Please confirm your citizenship status.", { kind: "select" }))).toBe("visa-type");
    expect(typeOf(field("Institution Name"))).toBe("education-school");
    expect(typeOf(field("Which University are you graduating from?", { kind: "combobox" }))).toBe("education-school");
    expect(typeOf(field("Qualification Gained"))).toBe("education-degree");
  });
});

describe("N/A in a required follow-up after a No (2026-12-13)", () => {
  const parent = field("Are/were you or anyone in your immediate family a government official?", { id: "p", kind: "select",
    options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] });
  const followUps = [field("If yes to the above question, what role and what governmental organization?", { id: "a" }),
    field("Please confirm whether the government official mentioned above has any association with the company.", { id: "b" })];
  const saved: BankEntry = { id: "g", question: "Are/were you or anyone in your immediate family a government official?", answer: "No", category: "OTHER" };

  it("writes N/A in an If-yes follow-up when the question got No", () => {
    const rows = buildReview([parent, ...followUps], [saved]);
    expect(rows[0]?.proposed).toBe("No");
    expect(rows[1]?.proposed).toBe("N/A");
    // "Please confirm whether … above" already takes the saved No, a fair reply to it.
    expect(["No", "N/A"]).toContain(rows[2]?.proposed);
  });

  it("leaves them when the question got Yes, or a follow-up is optional", () => {
    expect(buildReview([parent, ...followUps], [{ ...saved, answer: "Yes" }])[1]?.status).toBe("manual");
    const optional = buildReview([parent, { ...followUps[0]!, required: false }], [saved]);
    expect(optional[1]?.status).toBe("manual");
  });

  it("does not use a No from a different application section", () => {
    const government = { ...parent, clues: { ...parent.clues, sectionHeading: "Government affiliations" } };
    const unrelated = { ...followUps[0]!, clues: { ...followUps[0]!.clues, sectionHeading: "Company referrals" } };
    expect(buildReview([government, unrelated], [saved])[1]?.proposed).toBeUndefined();
  });
});

describe("more wordings from the re-run (2026-12-13)", () => {
  it("reads 'worked at or with <company>' as the former-employee question", () => {
    expect(typeOf(field("Have you previously worked at or with Ethos or any of its affiliates?", { kind: "select" }))).toBe("former-employee");
  });
});

describe("employment status and country lists (2026-12-13)", () => {
  it("picks the employed option when the résumé shows a current job", () => {
    const status = field("What is your current employment status?", { kind: "select", options: [{ id: "e", label: "Employed full-time" }, { id: "u", label: "Unemployed" }, { id: "s", label: "Student" }] });
    expect(generalAnswer(status, [], { work: [{ company: "Acme", current: true }], education: [] } as never, null, [])).toBe("Employed full-time");
  });
});

describe("worked at the hiring company, from the résumé (2026-12-13)", () => {
  const history = { work: [{ company: "Acme Corp, Inc.", current: false }], education: [] } as never;
  it("answers Yes when the work history names the company, and leaves it to the saved answer otherwise", () => {
    expect(generalAnswer(field("Have you previously worked at or with Acme or any of its affiliates?", { kind: "select" }), [], history, null, [])).toBe("Yes");
    expect(generalAnswer(field("Have you ever worked for Globex as an employee?", { kind: "select" }), [], history, null, [])).not.toBe("Yes");
  });
});

describe("more wordings from 92 form runs (2026-12-13)", () => {
  it.each([
    ["Zip Code / Postal Code (Non-U.S. based candidates, please enter \"00000\")", "address-postal"],
    ["What's your postal code?", "address-postal"],
    ["Highest Education Completed?", "education-degree"],
    ["Do you, now or in the future, require a work permit, visa, or additional right to work sponsorship?", "visa-sponsorship"],
    ["Are you currently bound by any agreements with a current or former employer that may restrict your work?", "non-compete"],
    ["Have you ever, or are you currently working at Gusto in any capacity?", "former-employee"],
  ])("reads %s", (label, type) => {
    expect(typeOf(field(label, { kind: "select" }))).toBe(type);
  });

  it("never reads a skill question as the former-employee one", () => {
    expect(typeOf(field("Have you worked with Kubernetes in production?", { kind: "select" }))).not.toBe("former-employee");
  });

  it("answers currently enrolled from a passed graduation year", () => {
    expect(ask("Are you currently enrolled at a university in France?", [keyed("graduation-year", "2014")])).toBe("No");
  });
});

describe("work status for a job abroad, from explicit country records (2026-12-13)", () => {
  const yesNo = [{ id: "y", label: "Yes" }, { id: "n", label: "No" }];
  const sponsor = field("Do you require sponsorship to work in the UK?", { kind: "select", options: yesNo });
  const allowed = field("Are you legally authorized to work in the country where this job is located?", { kind: "select", options: yesNo });
  const job = (location: string) => ({ title: "Engineer", company: "Acme", location }) as never;
  const indian = [keyed("nationality", "Indian")];
  it("needs sponsorship and isn't authorized abroad, but is at home", () => {
    expect(buildReview([sponsor, allowed], indian, job("London, United Kingdom"), [], rights).map((row) => row.proposed)).toEqual(["Yes", "No"]);
    const here = field("Will you require visa sponsorship to work in this country?", { kind: "select", options: yesNo });
    expect(buildReview([here, allowed], indian, job("Bengaluru, India"), [], rights).map((row) => row.proposed)).toEqual(["No", "Yes"]);
  });

  it("reads the forms' own wordings for the job's country, and leaves another country's", () => {
    const dutch = field("Do you need visa sponsorship to work in the Netherlands (for now and in the future)?", { kind: "select", options: yesNo });
    expect(buildReview([dutch], indian, job("Amsterdam, Netherlands"), [], rights)[0]?.proposed).toBe("Yes");
    const permit = field("Do you currently hold a valid work permit/visa for Germany?", { kind: "select", options: yesNo });
    expect(buildReview([permit], indian, job("Berlin, Germany"))[0]?.status).toBe("manual");
    expect(buildReview([sponsor], indian, job("Bengaluru, India"))[0]?.status).toBe("manual");
  });

  it("leaves it to the BDE when the nationality isn't saved", () => {
    expect(buildReview([sponsor], [], job("London, United Kingdom"))[0]?.status).toBe("manual");
  });
  it("never writes Yes or No in a text box that asks what the visa status is (Sigma, 2026-12-14)", () => {
    const status = field("What is your current visa status?", { kind: "text" });
    expect(buildReview([status], indian, job("London, United Kingdom"))[0]?.proposed ?? "").not.toMatch(/^(?:yes|no)$/i);
    const typed = field("Current visa status", { kind: "text" });
    expect(buildReview([typed], indian, job("London, United Kingdom"))[0]?.proposed ?? "").not.toMatch(/^(?:yes|no)$/i);
    const asks = field("Do you require visa sponsorship to work in the UK?", { kind: "text" });
    expect(buildReview([asks], indian, job("London, United Kingdom"), [], rights)[0]?.proposed).toBe("Yes");
  });
});

describe("languages, family book and offices elsewhere (2026-12-13)", () => {
  const speaks = { id: "l", question: "languages", answer: "English, Hindi", category: "OTHER", key: "languages", items: ["English", "Hindi"] } as BankEntry;
  it("answers a language from the saved languages", () => {
    expect(ask("Can you work in Dutch to a professional level?", [speaks])).toBe("No");
    expect(ask("Can you speak Hindi?", [speaks])).toBe("Yes");
    expect(ask("Can you work in Dutch to a professional level?", [])).toBeUndefined();
    expect(ask("Can you work in a fast-paced environment?", [speaks])).not.toBe("No");
  });
  it("answers the UAE family book from the nationality", () => {
    expect(ask("Do you currently hold a valid UAE Family Book?", [keyed("nationality", "Indian")])).toBe("No");
  });
  it("answers No to an office elsewhere for a candidate who won't relocate, and leaves it otherwise", () => {
    const label = "Are you able to work from our Berlin office at least 2 days per week?";
    expect(ask(label, [...inAustin, keyed("relocation-willing", "No")])).toBe("No");
    expect(ask(label, [...inAustin, keyed("relocation-willing", "Yes")])).toBeUndefined();
  });
});

describe("a currency list beside the salary (Keka, 2026-12-13)", () => {
  const amount = field("Expected Salary", { clues: { name: "expectedSalary.amount", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" } });
  const currency = (current: string) => field("Expected Salary", { id: "c", kind: "select", current,
    options: [{ id: "inr", label: "INR" }, { id: "usd", label: "USD" }],
    clues: { name: "expectedSalary.currency", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" } });
  const bank = [keyed("salary-expectation", "120000"), keyed("salary-currency", "USD")];
  it("fills the amount when the currency matches, and keeps the form's currency", () => {
    const [money, unit] = buildReview([amount, currency("USD")], bank);
    expect(money?.proposed).toBe("120000");
    expect(unit?.status).toBe("kept");
  });
  it("never takes a country list in three-letter codes for a currency list", () => {
    const country = field("Country", { kind: "select", options: [{ id: "u", label: "USA" }, { id: "i", label: "IND" }] });
    const [row] = buildReview([country, field("Country", { id: "c2" })], [keyed("address-country", "United States")]);
    expect(row?.status).not.toBe("kept");
  });

  it("leaves the amount when the form asks in another currency", () => {
    const [money] = buildReview([amount, currency("INR")], bank);
    expect(money?.status).toBe("manual");
    expect(money?.reason).toContain("INR");
  });
});

describe("fixes from the two-candidate run (2026-12-13)", () => {
  it.each([
    ["Have you ever been employed by or affiliated with Lifeshape?", "former-employee"],
    ["Are you legally authorized to work for any employer in the US?", "work-authorization"],
    ["What language(s) are you fluent in?", "languages"],
    ["What is your notice period to your current employer?", "notice-period"],
  ])("reads %s", (label, type) => {
    expect(typeOf(field(label, { kind: "select" }))).toBe(type);
  });

  it("offers Other after the answer for where the job was found, on a list that loads when opened", () => {
    const [row] = buildReview([field("How did you hear about us?", { kind: "combobox" })], [], { source: "extension" } as never);
    if (row?.write?.type === "choice") expect(row.write.also).toEqual(expect.arrayContaining(["Other", "Others"]));
  });

  it("picks Others on a list that spells it so", () => {
    const options = ["Linkedin", "Meesho Job Site", "Naukri", "Others"].map((label) => ({ id: label, label }));
    const bank = [{ id: "r", question: "How did you hear about us?", answer: "Job board", category: "OTHER", key: "benchq:referral-source" } as BankEntry];
    expect(buildReview([field("How did you get to know about this role?", { kind: "select", options })], bank)[0]?.proposed).toBe("Others");
  });

  it("picks a list's not-a-veteran option for a candidate who never served", () => {
    const options = ["Yes, I am a veteran", "No, I am not a veteran", "I don't wish to answer"].map((label) => ({ id: label, label }));
    const bank = [keyed("veteran-status", "I am not a protected veteran"), keyed("military-service", "No military service")];
    expect(buildReview([field("Veteran Status", { kind: "select", options })], bank)[0]?.proposed).toBe("No, I am not a veteran");
  });

  it("keeps the veteran list for the BDE when military service isn't saved", () => {
    const options = ["Yes, I am a veteran", "No, I am not a veteran"].map((label) => ({ id: label, label }));
    expect(buildReview([field("Veteran Status", { kind: "select", options })], [keyed("veteran-status", "I am not a protected veteran")])[0]?.proposed).not.toBe("No, I am not a veteran");
  });
});

describe("second batch (2026-12-13)", () => {
  it("answers enrolled from a graduation date in any form", () => {
    expect(ask("Are you currently enrolled at a university?", [keyed("graduation-year", "05/2015")])).toBe("No");
  });
  it("answers which position with the job's title", () => {
    expect(buildReview([field("Which position(s) are you applying for?")], [], { title: "Data Engineer", company: "Acme" } as never)[0]?.proposed).toBe("Data Engineer");
  });
  it("picks Other on a status list that doesn't name the visa, never for a citizen", () => {
    const options = ["US citizen", "LPR Status", "Other"].map((label) => ({ id: label, label }));
    const status = field("Please confirm your citizenship status.", { kind: "select", options });
    expect(buildReview([status], [keyed("work-auth-status", "H-1B")])[0]?.proposed).toBe("Other");
    expect(buildReview([status], [keyed("work-auth-status", "US Citizen")])[0]?.proposed).not.toBe("Other");
  });
  it("picks a school list's Other and writes the school in the specify box", () => {
    const options = ["Aalborg University", "Aalto University", "Other (Specify)"].map((label) => ({ id: label, label }));
    const rows = buildReview([field("Which university did you last attend?", { kind: "select", options }), field("Other University", { id: "o" })],
      [keyed("education-school", "Muffakham Jah College of Engineering")]);
    expect(rows.map((row) => row.proposed)).toEqual(["Other (Specify)", "Muffakham Jah College of Engineering"]);
  });
});

describe("third batch (2026-12-13)", () => {
  const yesNo = [{ id: "y", label: "Yes" }, { id: "n", label: "No" }];
  const indian = [keyed("nationality", "Indian")];
  const job = (location: string) => ({ title: "Engineer", company: "Acme", location }) as never;
  it("reads the job's country from a city alone, a company suffix or a bracketed country", () => {
    const nl = field("Do you need visa sponsorship to work in the Netherlands (for now and in the future)?", { kind: "select", options: yesNo });
    expect(buildReview([nl], indian, job("Amsterdam"), [], rights)[0]?.proposed).toBe("Yes");
    const uk = field("Will you now or in the future require sponsorship to work in the UK?", { kind: "select", options: yesNo });
    expect(buildReview([uk], indian, job("London, United Kingdom - Deliveroo"), [], rights)[0]?.proposed).toBe("Yes");
    expect(buildReview([uk], indian, job("Cardiff, London or Remote (UK)"), [], rights)[0]?.proposed).toBe("Yes");
  });
  it("offers the catch-all Yes of a visa list for an H-1B holder", () => {
    const bank = [keyed("visa-sponsorship", "Yes"), keyed("work-auth-status", "H-1B")];
    const [row] = buildReview([field("Will you now or in the future require sponsorship for a visa to remain in your current role?", { kind: "combobox" })], bank);
    if (row?.write?.type === "choice") expect(row.write.also).toContain("Yes, but not one of the visas listed here");
  });
  it("tries the not-a-veteran wordings on a veteran list that loads when opened", () => {
    const bank = [keyed("veteran-status", "I am not a protected veteran"), keyed("military-service", "No military service")];
    const [row] = buildReview([field("Veteran Status (please select one)", { kind: "combobox" })], bank);
    if (row?.write?.type === "choice") expect(row.write.also).toContain("No, I am not a veteran");
  });
});

describe("relocation and on-site from the candidate's place and preferences (2026-12-14)", () => {
  const chicago = [keyed("address-city", "Chicago"), keyed("address-region", "Illinois"), keyed("address-country", "United States"),
    keyed("onsite-work", "Yes"), keyed("relocation-willing", "No")];
  const prefers = (...places: string[]) => ({ id: "p", question: "preferred-locations", answer: places.join(", "), category: "OTHER",
    key: "preferred-locations", items: places }) as BankEntry;

  it("says No to another state's city for a candidate who won't relocate, never Yes for the whole US", () => {
    expect(ask("Are you willing to relocate to Tempe, Arizona?", chicago)).toBe("No");
    expect(ask("Are you based in Tempe, Arizona or willing to relocate?", chicago)).toBe("No");
    expect(ask("Are you based in Austin, TX?", chicago)).toBe("No");
    expect(ask("Are you based in Chicago, Illinois?", chicago)).toBe("Yes");
    expect(ask("Are you based in the US?", chicago)).toBe("Yes");
    expect(ask("Are you based in Springfield, Illinois?", chicago)).toBeUndefined();
  });

  it("puts the preferred locations first, matched by city or whole state, never by a first word", () => {
    expect(ask("Are you willing to relocate to Dallas, Texas?", [...chicago, prefers("Dallas, TX")])).toBe("Yes");
    expect(ask("Are you willing to relocate to Newark, NJ?", [...chicago, prefers("New Jersey")])).toBe("Yes");
    expect(ask("Are you willing to relocate to New Orleans?", [...chicago.filter((entry) => entry.key !== "relocation-willing"), prefers("New Jersey", "New York, NY")])).toBeUndefined();
  });

  it("answers on-site in a named place from where the candidate is and wants to be", () => {
    expect(ask("Are you able to work 5 days on-site in Tempe, Arizona for this position?", chicago)).toBe("No");
    expect(ask("Are you willing to work on-site in Chicago 3 days a week?", chicago)).toBe("Yes");
    expect(ask("Are you able to work on-site in Dallas 3 days a week?", [...chicago, prefers("Dallas, TX")])).toBe("Yes");
    expect(ask("Are you able to work five days a week in the office at our office in Amsterdam?", chicago)).toBe("No");
    expect(ask("Are you able to work from our Berlin office 2 days a week?", chicago)).toBe("No");
  });

  it("answers living near an office only by country, or the candidate's own city", () => {
    expect(ask("Do you live within 80 km of the PagerDuty London office (2-3 Eldon Street London EC2M 7LS)?", chicago)).toBe("No");
    expect(ask("Do you live within 50 miles of our Chicago office?", chicago)).toBe("Yes");
    expect(ask("Do you live within 50 miles of our Denver office?", chicago)).toBeUndefined();
  });
});

describe("a notice period in days on a list of periods (2026-12-14)", () => {
  const days15 = [keyed("notice-period-days", "15")];
  const periods = ["Immediate", "30 days", "60 days", "90 days"].map((label) => ({ id: label, label }));
  it("takes the shortest period that covers the days, never Immediate", () => {
    const listed = field("What is your current notice period with your employer?", { kind: "select", options: periods });
    expect(buildReview([listed], days15)[0]?.proposed).toBe("30 days");
    const ranges = ["0-15 days", "16-30 days", "More than 30 days"].map((label) => ({ id: label, label }));
    expect(buildReview([field("Notice period", { kind: "select", options: ranges })], days15)[0]?.proposed).toBe("0-15 days");
    expect(buildReview([field("Notice period", { kind: "select", options: periods })], [keyed("notice-period-days", "0")])[0]?.proposed).toBe("Immediate");
  });

  it("gives the days to a list the page loads on opening, and leaves a Yes or No question alone", () => {
    const opened = field("What is your notice period to your current employer?", { kind: "combobox" });
    expect(buildReview([opened], days15)[0]?.write).toMatchObject({ type: "choice", days: 15 });
    const serving = field("Are you currently serving notice period", { kind: "select", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] });
    expect(buildReview([serving], days15)[0]?.proposed).not.toBe("30 days");
  });
});

describe("answers from saved facts, not the AI's run-to-run variation (2026-12-14)", () => {
  const john = [...inAustin, keyed("current-company", "UNFI"), keyed("work-auth-status", "H-1B"), keyed("government-work", "No"),
    keyed("salary-range-min", "90000"), keyed("salary-range-max", "110000"), keyed("salary-currency", "USD"),
    keyed("relocation-willing", "No"), keyed("onsite-work", "Yes")];

  it("reads the question after a statement before it", () => {
    expect(ask("Our team works in a hybrid model. Are you able to work from our Berlin office at least 2 days per week?", john)).toBe("No");
  });

  it("answers a current employer by name, never a kind of employer", () => {
    expect(ask("Are you currently an employee at Dataiku?", john)).toBe("No");
    expect(ask("Are you a current employee with Amazon or any Amazon subsidiary (outside of Twitch)?", john)).toBe("No");
    expect(ask("Are you currently employed by UNFI?", john)).toBeUndefined();
    expect(ask("Are you currently employed by a staffing agency?", john)).toBeUndefined();
  });

  it("says Yes to a past H-1B only for a candidate on one now", () => {
    const asked = "Have you held H-1B status, or had an H-1B petition approved on your behalf, within the preceding 6 years?";
    expect(ask(asked, john)).toBe("Yes");
    expect(ask(asked, [...inAustin, keyed("work-auth-status", "US Citizen")])).toBeUndefined();
  });

  it("says No to acting as a government employee only for a candidate who never worked for one", () => {
    const asked = "Have you been involved in procurement or contract award activities involving Zscaler as a government employee or official?";
    expect(ask(asked, john)).toBe("No");
    expect(ask(asked, [...inAustin, keyed("government-work", "Yes")])).toBeUndefined();
    expect(ask("Has anyone in your family acted as a government official?", john)).toBeUndefined();
  });

  it("writes a pay range from the saved lowest and highest, in a text box only", () => {
    expect(generalAnswer(field("What is your expected compensation range?", { kind: "textarea" }), john, undefined, null, [])).toBe("$90,000 - $110,000");
    expect(generalAnswer(field("What is your expected compensation range?", { kind: "combobox" }), john, undefined, null, [])).toBeUndefined();
    expect(ask("What is your expected monthly salary range?", john)).toBeUndefined();
  });

  it("writes the whole saved address for a mailing address", () => {
    const home = [keyed("address-line1", "100 Main St"), keyed("address-city", "Austin"), keyed("address-region", "TX"),
      keyed("address-postal", "78701"), keyed("address-country", "United States")];
    expect(ask("What is your primary mailing address?", home)).toBe("100 Main St, Austin, TX 78701, United States");
    // "Home Address" keeps the street, as it did before (Zscaler asks the city and state apart).
    expect(ask("Home Address", home)).toBeUndefined();
    expect(buildReview([field("Home Address")], home)[0]?.proposed).toBe("100 Main St");
  });

  it("answers working from a city named alone, never from home", () => {
    expect(ask("Are you open to work from Noida?", john)).toBe("No");
    expect(ask("Are you open to work from home?", john)).toBeUndefined();
  });

  it("knows a desired annual pay and the country the candidate works from", () => {
    expect(typeOf(field("What is your desired annual compensation (OTE)?"))).toBe("salary-expectation");
    expect(typeOf(field("Which country do you intend to work from?", { kind: "combobox" }))).toBe("address-country");
  });

  it("uses the saved non-compete when the question names the employer it would restrict", () => {
    const bank = [{ id: "nc", question: "Are you bound by a non-compete agreement?", answer: "No", category: "OTHER", key: "non-compete" } as BankEntry];
    const ask2 = (label: string) => buildReview([field(label, { kind: "combobox" })], bank)[0]?.proposed;
    expect(ask2("Are you subject to a non-competition agreement or other agreement that would preclude or restrict your employment at Amazon?")).toBe("No");
    expect(ask2("Are you currently bound by any agreements with a current or former employer that may restrict your ability to work for Scale AI?")).toBe("No");
  });

  it("adds the country to a City, Country location in a text box", () => {
    const bank = [keyed("benchq:location", "Chicago, Illinois")];
    expect(buildReview([field("What is your current location (City & Country)?")], bank)[0]?.proposed).toBe("Chicago, Illinois, United States");
    expect(buildReview([field("What is your current location?")], bank)[0]?.proposed).toBe("Chicago, Illinois");
  });
});

describe("lists the rules couldn't fill before (2026-12-14)", () => {
  const onH1b = [keyed("work-auth-status", "H-1B")];
  const list = (label: string, labels: string[], overrides: Partial<TabField> = {}) =>
    field(label, { kind: "select", options: labels.map((option, index) => ({ id: `o${index}`, label: option })), ...overrides });

  it("leaves an Indian CTC box to the BDE unless it says dollars", () => {
    const pay = [keyed("salary-expectation", "93600"), keyed("current-pay", "110000")];
    expect(buildReview([field("Expected CTC")], pay)[0]?.proposed ?? null).not.toBe("93600");
    expect(buildReview([field("Current CTC with breakup")], pay)[0]?.proposed ?? null).not.toBe("110000");
    expect(buildReview([field("What is your expected annual salary?")], pay)[0]?.proposed).toBe("93600");
  });

  it("takes a status list's lettered Other for a visa holder, and tries Other on a list that loads on opening", () => {
    const status = ["(a) U.S. citizen or national of the United States", "(b) U.S. lawful permanent resident", "(f) Other (please explain)"];
    const known = typeOf(list("What is your current work authorization status?", status));
    expect(known).not.toBeNull();
    expect(buildReview([list("What is your current work authorization status?", status)], onH1b)[0]?.proposed).toBe("(f) Other (please explain)");
    const opened = buildReview([field("What is your current work authorization status?", { kind: "combobox" })], onH1b)[0];
    expect(opened?.write).toMatchObject({ type: "choice", value: "H-1B" });
    expect(opened?.write?.type === "choice" ? opened.write.also : []).toContain("Other");
  });

  it("acknowledges a required list whose one option acknowledges, and nothing else", () => {
    expect(buildReview([list("Massachusetts Notification", ["Acknowledge/Confirm"])], [])[0]?.proposed).toBe("Acknowledge/Confirm");
    expect(buildReview([list("Massachusetts Notification", ["Acknowledge/Confirm"], { required: false })], [])[0]?.status).toBe("manual");
    expect(buildReview([list("Salary disclosure", ["Yes", "No"])], [])[0]?.status).toBe("manual");
  });
});

describe("more answers from saved facts instead of the AI (2026-12-14)", () => {
  const john = [...inAustin, keyed("current-company", "UNFI"), keyed("government-work", "No"), keyed("relocation-willing", "No"), keyed("onsite-work", "Yes")];
  const prefers = (...places: string[]) => ({ id: "p", question: "preferred-locations", answer: places.join(", "), category: "OTHER",
    key: "preferred-locations", items: places }) as BankEntry;
  const chicago = [keyed("address-city", "Chicago"), keyed("address-region", "Illinois"), keyed("address-country", "United States"),
    keyed("onsite-work", "Yes"), keyed("relocation-willing", "No")];

  it("reads an office named with a short city name, a way of working, an HQ or 'our office in'", () => {
    expect(ask("Are you able to work hybrid in our NYC office 3 days a week?", [...john, prefers("New Jersey", "New York, NY")])).toBe("Yes");
    expect(ask("Are you able to work hybrid in our NYC office 3 days a week?", john)).toBe("No");
    expect(ask("Will you be able to work from our office in Amsterdam 3 times per week?", john)).toBe("No");
    expect(ask("Are you able to work from our Foster City, CA HQ 3 days a week?", chicago)).toBe("No");
    expect(ask("Are you able to work from our Chicago office 3 days a week?", chicago)).toBe("Yes");
  });

  it("answers working at a named company from the saved current employer", () => {
    expect(ask("Are you currently working at New Relic?", john)).toBe("No");
    expect(ask("Do you currently work for UNFI?", john)).toBeUndefined();
  });

  it("says No to working for any government for a candidate who never did, never for clients or family", () => {
    const asked = "Do you currently work for or have you ever worked for a U.S. government entity?";
    expect(ask(asked, john)).toBe("No");
    expect(ask(asked, [...inAustin, keyed("government-work", "Yes")])).toBeUndefined();
    expect(ask("Have you worked with government agencies as clients?", john)).toBeUndefined();
    expect(ask("Has anyone in your family worked for a government agency?", john)).toBeUndefined();
  });

  it("gives the start month and year from the earliest start", () => {
    const starts = [keyed("start-date", "2099-03-15")];
    expect(ask("Start date month", starts)).toBe("March");
    expect(ask("Start date year", starts)).toBe("2099");
    expect(ask("Start date month", [])).toBeUndefined();
  });

  it("knows the school a candidate graduated from", () => {
    expect(typeOf(field("Which University are you graduating from?", { kind: "combobox" }))).toBe("education-school");
  });
});

describe("the question part of a label (2026-12-14)", () => {
  it("never splits inside U.S. or D.C.", () => {
    const bank = [...inAustin, keyed("government-work", "No"), keyed("relocation-willing", "No"), keyed("onsite-work", "Yes")];
    expect(ask("Do you currently work for or have you ever worked for a U.S. government entity?", bank)).toBe("No");
    expect(ask("We follow U.S. export law. Do you currently work for or have you ever worked for a U.S. government entity?", bank)).toBe("No");
  });
});

describe("what the 17-form check found (2026-12-14)", () => {
  const chicago = [keyed("address-city", "Chicago"), keyed("address-region", "Illinois"), keyed("address-country", "United States"),
    keyed("onsite-work", "Yes"), keyed("relocation-willing", "No")];
  const prefersNy = { id: "p", question: "preferred-locations", answer: "New York, NY", category: "OTHER", key: "preferred-locations",
    items: ["New York, NY"] } as BankEntry;

  it("answers commuting into a named office, and never Yes from a preference when it asks where they are now", () => {
    const asked = "This position is based in NYC. Are you located in the tri-state area and able to commute into the NYC office 2x a week?";
    expect(ask(asked, chicago)).toBe("No");
    expect(ask(asked, [...chicago, prefersNy])).toBe("No");
    expect(ask("Are you able to commute to our NYC office 3 days a week?", [...chicago, prefersNy])).toBe("Yes");
  });

  it("answers relocating near an office after an if-not clause", () => {
    expect(ask("If not currently in the Bay Area, are you willing to relocate near our Foster City, CA Office?", chicago)).toBe("No");
    expect(ask("Are you willing to relocate near our Chicago office?", chicago)).toBe("Yes");
  });

  it("picks the notice bucket when the saved notice period is in words", () => {
    const days15 = [keyed("notice-period-days", "15 days")];
    const opened = field("How long is the official notice period?", { kind: "combobox" });
    expect(buildReview([opened], days15)[0]?.write).toMatchObject({ type: "choice", days: 15 });
    const listed = field("How long is the official notice period?", { kind: "select",
      options: ["Immediate joiner", "30 days", "45 days", "60 days", "90 days"].map((label, index) => ({ id: `o${index}`, label })) });
    expect(buildReview([listed], days15)[0]?.proposed).toBe("30 days");
  });
});

describe("preferred places as the live bank keeps them (2026-12-14)", () => {
  const john = [...inAustin, keyed("relocation-willing", "No"), keyed("onsite-work", "Yes"),
    keyed("preferred-locations", "New Jersey; New York, NY")];

  it("reads preferred places from the answer split by semicolons, with no list", () => {
    expect(ask("Are you able to work hybrid in our NYC office 3 days a week?", john)).toBe("Yes");
    expect(ask("Are you willing to relocate to Newark, NJ?", john)).toBe("Yes");
    expect(ask("Are you willing to relocate to Dallas, TX?", john)).toBe("No");
  });

  it("answers being a resident of a state from the saved address", () => {
    expect(ask("Are you a resident of California?", john)).toBe("No");
    expect(ask("Are you a resident of Texas?", john)).toBe("Yes");
  });
});

describe("the last generic misses (2026-12-14)", () => {
  const chicago = [keyed("address-city", "Chicago"), keyed("address-region", "Illinois"), keyed("address-country", "United States"),
    keyed("onsite-work", "Yes"), keyed("relocation-willing", "No"), keyed("nationality", "Indian")];
  const yesNo = (label: string) => field(label, { kind: "radio", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] });

  it("answers work in a country the question names, from explicit country records", () => {
    expect(buildReview([yesNo("Are you legally authorized to work in South Korea?")], chicago, null, [], rights)[0]?.proposed).toBe("No");
    expect(buildReview([yesNo("Will you now or in the future require visa sponsorship to work in the Netherlands?")], chicago, null, [], rights)[0]?.proposed).toBe("Yes");
    expect(buildReview([yesNo("Are you legally authorized to work in India?")], chicago, null, [], rights)[0]?.proposed).toBe("Yes");
    expect(buildReview([yesNo("Are you a citizen of Iran, Cuba, North Korea or Syria?")], chicago)[0]?.proposed ?? null).not.toBe("No");
  });

  it("reads 'working from our Paris office'", () => {
    expect(ask("Are you okay with frequently working from our Paris office?", chicago)).toBe("No");
  });

  it("answers 'based in X, if not, will you relocate to Y'", () => {
    expect(ask("Are you based in the UAE, if not, will you relocate to Dubai for the Builders Program?", chicago)).toBe("No");
    const dubai = [keyed("address-city", "Dubai"), keyed("address-country", "United Arab Emirates"), keyed("relocation-willing", "No")];
    expect(ask("Are you based in the UAE, if not, will you relocate to Dubai for the Builders Program?", dubai)).toBe("Yes");
  });

  it("takes the office from the sentence before a question that points back at it", () => {
    const asked = "We ask our full-time employees to work out of our San Francisco office at least 3 days a week. Are you able to accommodate that schedule?";
    expect(ask(asked, chicago)).toBe("No");
    const sf = [keyed("address-city", "San Francisco"), keyed("address-region", "California"), keyed("address-country", "United States"), keyed("onsite-work", "Yes")];
    expect(ask(asked, sf)).toBe("Yes");
    expect(ask("Are you able to accommodate that schedule?", chicago)).toBeUndefined();
  });

  it("knows the state of a US city named alone", () => {
    expect(ask("Are you based in Seattle?", chicago)).toBe("No");
    expect(ask("Are you based in Chicago?", chicago)).toBe("Yes");
  });

  it("reads typing a full name to agree as the name", () => {
    expect(typeOf(field("Please Review the NDA and indicate your agreement by typing your full name below"))).toBe("full-name");
  });
});

describe("a job's place with a two-letter country code (2026-12-14)", () => {
  it("reads 'Amsterdam, NL' as the Netherlands, not Newfoundland", () => {
    const yesNo = [{ id: "y", label: "Yes" }, { id: "n", label: "No" }];
    const sponsor = field("Will you now or in the future require visa sponsorship to work in the Netherlands?", { kind: "select", options: yesNo });
    const job = (location: string) => ({ title: "Engineer", company: "Acme", location }) as never;
    expect(buildReview([sponsor], [keyed("nationality", "Indian")], job("Amsterdam, NL"), [], rights)[0]?.proposed).toBe("Yes");
    expect(buildReview([sponsor], [keyed("nationality", "Indian")], job("St. John's, NL"))[0]?.status).toBe("manual");
  });

  it("keeps Indiana for US cities with IN, and reads an Indian city with IN as India", () => {
    const yesNo = [{ id: "y", label: "Yes" }, { id: "n", label: "No" }];
    const india = field("Will you require visa sponsorship to work in India?", { kind: "select", options: yesNo });
    const job = (location: string) => ({ title: "Engineer", company: "Acme", location }) as never;
    const indian = [keyed("nationality", "Indian")];
    expect(buildReview([india], indian, job("Hyderabad, IN"), [], rights)[0]?.proposed).toBe("No");
    // Indiana is the US: a question about India on a US job stays the BDE's (2026-12-13), as before.
    expect(buildReview([india], indian, job("Indianapolis, IN"))[0]?.status).toBe("manual");
    expect(buildReview([india], indian, job("Warsaw, IN"))[0]?.status).toBe("manual");
  });
});

it("never infers work rights from nationality, preserves partial and country-specific answers", () => {
  const ask = (q: string) => buildReview([field(q)], [keyed("nationality","Indian")], null, [], rights)[0];
  expect(ask("Are you legally authorized to work in Canada?")?.status).toBe("manual");
  expect(ask("Do you require sponsorship now in the Netherlands?")?.status).toBe("manual");
  expect(ask("Will you require sponsorship in the future in the Netherlands?")?.proposed).toBe("Yes");
  expect(ask("Are you authorized to work in India or Canada?")?.status).toBe("manual");
});

it("uses explicit pay periods, office limits, strongest language and test scores", () => {
  const facts = [keyed("office-days","3"),keyed("sat-score","1340"),keyed("strongest-language","Java")];
  const history = {education:[],work:[],pay:[{country:"IN",currency:"INR",period:"Annual CTC",expected:1500000,current:1200000,fixed:1000000,variable:200000}]};
  const run = (question:string) => buildReview([field(question)],facts,{company:"Example",title:"Engineer",location:"India"},[],history)[0]?.proposed;
  expect(run("Expected CTC (LPA)")).toBe("15");
  expect(run("Current CTC")).toBe("1200000");
  expect(run("Current CTC split into fixed, variable and stocks")).toBeUndefined();
  expect(run("Expected monthly salary")).toBeUndefined();
  expect(run("Can you work five days in the office?")).toBe("No");
  expect(run("What is your strongest coding language?")).toBe("Java");
  expect(run("SAT Score")).toBe("1340");
});

it("uses local sponsorship rather than work eligibility for permit support", () => {
  const job = {title:"Engineer", company:"Example", location:"Bangalore, IND"} as never;
  const q = field("Do you now or in the future require a visa or right to work support?");
  expect(buildReview([q], [keyed("visa-sponsorship","Yes")], job, [], rights)[0]?.proposed).toBe("No");
  const selected = field("Do you have the right to work in any of the locations you selected?");
  expect(buildReview([selected], [], job, [], rights)[0]?.proposed).toBeUndefined();
  const other = field("If you selected Other please tell us how you found the role.");
  expect(buildReview([other], [], job, [], rights)[0]?.isUnsaved).toBe(true);
});

it("distinguishes work authorization from authorization without sponsorship", () => {
  const q = field("Are you legally authorized to work in the United States without sponsorship?");
  const test = (record: Record<string, unknown>, question = q) =>
    buildReview([question], [], null, [], { education: [], work: [], rights: [{ country: "US", ...record }] })[0];
  expect(test({ authorized: true, now: true, transfer: true })?.proposed).toBe("No");
  expect(test({ authorized: true, now: false, future: true })?.proposed).toBe("Yes");
  expect(test({ authorized: true, now: false, future: true },
    field("Are you legally authorized to work in the United States without sponsorship now or in the future?"))?.proposed).toBe("No");
  expect(test({ authorized: true })?.status).toBe("manual");
  expect(test({ authorized: true, now: false, transfer: true })?.status).toBe("manual");
  expect(test({ authorized: true, now: true }, { ...q, kind: "combobox" })?.write)
    .toMatchObject({ type: "choice", value: "No", binaryOnly: true });
  expect(test({ authorized: true, now: true }, { ...q, kind: "radio", options: [{ id: "no", label: "No, I am not authorized" }] })?.status).toBe("manual");
});

it("matches the scoped work authorization statement after the employer options are known", () => {
  const values = [
    "I am authorized to work for any employer in the country in which this position is based.",
    "I require/will require Lyft's sponsorship to obtain work authorization in the country in which this position is based (e.g. H-1B, TN, etc.)",
    "My status to work in the country in which this position is based is unknown.",
  ];
  const prompt = field("Work Authorization", { kind: "combobox", choiceMode: "load-on-open",
    options: values.map((label, index) => ({ id: String(index), label })) });
  const job = { title: "Engineer", company: "Example", location: "San Francisco, CA" };
  const sponsored = { education: [], work: [], rights: [{ country: "US", authorized: true, now: true, future: true, transfer: true }] };
  expect(buildReview([prompt], [], job, [], sponsored)[0]?.write).toMatchObject({ type: "choice", value: values[1], binaryOnly: true });
  expect(buildReview([{ ...prompt, options: [] }], [], job, [], sponsored)[0]?.status).toBe("manual");
  expect(buildReview([prompt], [], { ...job, location: "Toronto, Canada" }, [], sponsored)[0]?.status).toBe("manual");
  const open = { ...sponsored, rights: [{ country: "US", authorized: true, now: false, future: false }] };
  expect(buildReview([prompt], [], job, [], open)[0]?.proposed).toBe(values[0]);
});

it("keeps a named relocation question manual unless there is a specific location answer", () => {
  const prompt = field("Are you currently based in the Los Angeles area or willing to relocate to the Los Angeles area?");
  const bank = [...inAustin, keyed("relocation-willing", "Yes"), keyed("preferred-locations", "Austin", ["Austin"])];
  expect(buildReview([prompt], bank)[0]).toMatchObject({ status: "manual", isUnsaved: true });
  const prefersLosAngeles = [...bank.slice(0, -1), keyed("preferred-locations", "Los Angeles", ["Los Angeles"])];
  expect(buildReview([prompt], prefersLosAngeles)[0]?.proposed).toBe("Yes");
});

it("explains the scoped citizenship catch-all only after the form confirms the selection", () => {
  const other = "6) Other (please explain)";
  const prompt = field("Citizenship Status", { kind: "combobox", formId: "application", options: [
    { id: "national", label: "1) U.S. citizen or national of the United States" },
    { id: "other", label: other },
  ] });
  const next = field('If "Other", please explain', { id: "explain", formId: "application" });
  const bank = [keyed("work-auth-status", "H-1B")];
  const history = { education: [], work: [], rights: [{ country: "US", citizen: false }] };
  expect(buildReview([prompt, next], bank, null, [], history).map(row => row.proposed)).toEqual([other, undefined]);
  expect(buildReview([{ ...prompt, current: other }, next], bank, null, [], history)[1]?.proposed).toBe("H-1B");
  expect(buildReview([{ ...prompt, current: other }, { ...next, clues: { ...next.clues, sectionHeading: "Earlier question" } }],
    bank, null, [], history)[1]?.proposed).toBe("H-1B");
  expect(buildReview([{ ...prompt, current: other }, { ...next, formId: "other" }], bank, null, [], history)[1]?.proposed).toBeUndefined();
  expect(buildReview([{ ...prompt, current: other }, { ...next, current: "Already explained" }], bank, null, [], history)[1]?.proposed).not.toBe("H-1B");
});

it("answers backend language only from scoped experience or an explicit saved answer", () => {
  const prompt = field("Do you have hands on experience with any of the programming language? If yes, which backend programming language?");
  const bank = [keyed("strongest-language", "C#")];
  const skills = [{ name: "C#", aliases: ["c sharp"], years: null, professional: false, professional_years: null }];
  const work = { education: [], work: [{ title: ".NET developer", bullets: ["Maintained production applications."] }] };
  expect(buildReview([prompt], bank, null, skills, work)[0]).toMatchObject({ status: "manual", isUnsaved: true });
  const backed = { ...work, work: [{ ...work.work[0], bullets: ["Built billing REST APIs using C# and Azure."] }] };
  expect(buildReview([prompt], bank, null, skills, backed)[0]?.proposed).toBe("Yes — C#");
  const projects = { ...work, projects: [{ name: "Payments backend", technologies: "C#, Azure" }] };
  expect(buildReview([prompt], bank, null, skills, projects)[0]?.proposed).toBe("Yes — C#");
  const saved = { id: "saved", question: prompt.label, answer: "Yes, Python", category: "EXPERIENCE" };
  expect(buildReview([prompt], [...bank, saved], null, skills, work)[0]?.proposed).toBe("Yes, Python");
});

it("keeps a named hybrid schedule manual without evidence for the office location", () => {
  const prompt = field("This role requires you to be in office 3 days a week (Location - Bangalore), are you willing to visit office on Hybrid basis?");
  const bank = [...inAustin, keyed("relocation-willing", "Yes"), keyed("office-days", "3"), keyed("work-settings", "Hybrid", ["Hybrid"])];
  expect(buildReview([prompt], bank)[0]).toMatchObject({ status: "manual", isUnsaved: true });
  const prefersBangalore = [...bank, keyed("preferred-locations", "Bangalore", ["Bangalore"])];
  expect(buildReview([prompt], prefersBangalore)[0]?.proposed).toBe("Yes");
});
