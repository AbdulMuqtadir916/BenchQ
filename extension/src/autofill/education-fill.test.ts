import { optionFor as matchGrade } from "./options";
import { describe, expect, it } from "vitest";
import { answersFromResume } from "./resume-answers";
import { buildReview, withHistory } from "./review";
import type { TabField } from "./types";

/** A form's education questions, filled from a résumé's answers as the backend sends them (docs/02 §8.1): the highest
 * degree with its subject, school, year and GPA. The subject and the GPA have no field kind of their own: they're found
 * by the wordings the backend sends with them (`also`, 07 Q35). */

let next = 0;
const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: `f${next++}`, frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
  ...overrides,
});

const fixed = (key: string, question: string, answer: unknown, also: string[] = []) => ({ question, answer, kind: "FIXED", key, also });
const education = [
  fixed("education-degree", "What is your highest degree?", "M.S. Computer Science"),
  fixed("education-field", "What did you study?", "Computer Science",
    ["Field of study", "What is your field of study?", "Major", "What was your major?", "Area of study", "Discipline", "Specialization", "Concentration"]),
  fixed("education-school", "Which school did you attend?", "University of Texas at Dallas"),
  fixed("graduation-year", "What year did you graduate?", 2019),
  fixed("education-grade", "What was your GPA?", "3.8", ["GPA", "What is your GPA?", "Cumulative GPA", "Overall GPA", "Overall result (GPA)", "CGPA"]),
];
const levels = [{ id: "o0", label: "High School" }, { id: "o1", label: "Bachelor's Degree" }, { id: "o2", label: "Master's Degree" }, { id: "o3", label: "Doctorate" }];

const filled = (fields: TabField[]) =>
  buildReview(fields, answersFromResume(education)).map(({ field: { label }, status, proposed }) => [label, status, proposed]);

describe("a form's education questions", () => {
  it("fill from the résumé: the degree's level in a dropdown, the school, the year, the subject and the GPA", () => {
    expect(filled([
      field("Highest level of education", { kind: "select", options: levels }),
      field("School"),
      field("Graduation year"),
      field("Field of study"),
      field("GPA"),
    ])).toEqual([
      ["Highest level of education", "ready", "Master's Degree"],
      ["School", "ready", "University of Texas at Dallas"],
      ["Graduation year", "ready", "2019"],
      ["Field of study", "ready", "Computer Science"],
      ["GPA", "ready", "3.8"],
    ]);
  });

  it("fill however the form words them", () => {
    expect(filled([field("Degree"), field("University"), field("Major"), field("Discipline"), field("Cumulative GPA")])).toEqual([
      ["Degree", "ready", "M.S. Computer Science"],
      ["University", "ready", "University of Texas at Dallas"],
      ["Major", "ready", "Computer Science"],
      ["Discipline", "ready", "Computer Science"],
      ["Cumulative GPA", "ready", "3.8"],
    ]);
  });
});

it("keeps undergraduate and graduate grades separate and respects decimal ranges and scales", () => {
  const history = {work: [], education: [{degree:"B.Tech", grade:"3.8", scale:"4", school:"North"},
    {degree:"MBA", grade:"8.2/10", school:"South"}]};
  const ask = (q:string, options:string[] = []) => buildReview([field(q, options.length
    ? {kind:"select", options:options.map(label => ({id:label,label}))} : {})], [], null, [], history)[0]?.proposed;
  expect(ask("GPA (Undergraduate)", ["3 to 3.49","3.5 to 4"])).toBe("3.5 to 4");
  expect(ask("GPA (Graduate)")).toBe("8.2");
  expect(ask("Graduate GPA on a 4-point scale")).toBeUndefined();
  expect(ask("Undergraduate university")).toBe("North");
  expect(ask("Doctorate GPA")).toBeUndefined();
  expect(ask("Is your undergraduate GPA at least 3.9?")).toBe("No");
});

it("preserves decimal precision when a dynamic GPA list opens", () => {
  const options = ["3.00","3.70","4.00"].map(label => ({id:label,label}));
  expect(matchGrade("3.7", options)).toBe("3.70");
  expect(matchGrade("3.75", options)).toBeNull();
});

it("keeps each GPA with its school when the form repeats education blocks", () => {
  const history = { work: [], education: [
    { school: "University of Texas at Dallas", degree: "M.S. Computer Science", grade: "3.8", scale: "4" },
    { school: "Rice University", degree: "B.S. Computer Science", grade: "3.5", scale: "4" },
  ] };
  const fields = [field("School"), field("GPA"), field("School"), field("GPA")];
  const review = buildReview(fields, answersFromResume(education), null, [], history);
  expect(withHistory(review, history).map(row => row.proposed)).toEqual([
    "University of Texas at Dallas", "3.8", "Rice University", "3.5",
  ]);
});

it("fills split employment dates from their own jobs and never uses availability", () => {
  const jobField = (label: string, id: string, overrides: Partial<TabField> = {}) => {
    const input = field(label, overrides);
    return { ...input, clues: { ...input.clues, id } };
  };
  const fields = [0, 1].flatMap(index => [
    jobField("Company name", `company-name-${index}`),
    jobField("Start date month", `start-date-month-${index}`),
    jobField("Start date year", `start-date-year-${index}`),
    jobField("End date year", `end-date-year-${index}`),
    jobField("Current role", "", { kind: "checkbox" }),
  ]);
  const answers = answersFromResume([
    fixed("current-company", "What is your current company?", "Example Systems"),
    fixed("start-date", "When can you start?", "2027-01-01"),
  ]);
  const history = { education: [], work: [
    { company: "Example Systems", start: "2020-01", current: true },
    { company: "Previous Systems", start: "2018-04", end: "2019-11", current: false },
  ] };
  const base = buildReview(fields, answers, null, [], history);
  expect(base[2]?.proposed).toBeUndefined();
  const resolved = withHistory(base, history);
  expect(resolved.map(row => row.proposed)).toEqual([
    "Example Systems", "January", "2020", undefined, "Checked",
    "Previous Systems", "April", "2018", "2019", undefined,
  ]);
  const populated = fields.map((input, index) => ({
    ...input, current: index === 2 ? "2021" : resolved[index]?.proposed ?? "",
  }));
  const reread = withHistory(buildReview(populated, answers, null, [], history), history);
  expect([reread[1]?.status, reread[2]?.status, reread[4]?.status]).toEqual(["same", "kept", "same"]);
  expect(reread[2]?.write).toBeUndefined();
});

it("uses the school dates when split date controls follow the school", () => {
  const eduField = (label: string, id: string) => {
    const input = field(label);
    return { ...input, clues: { ...input.clues, id } };
  };
  const fields = [eduField("School", "school--0"), eduField("Start date year", "start-year--0"),
    eduField("End date month", "end-month--0"), eduField("End date year", "end-year--0")];
  const history = { work: [], education: [{ school: "Rice University", start: "2018-08", graduation_date: "May 2022" }] };
  const answers = answersFromResume([
    fixed("education-school", "Which school did you attend?", "Rice University"),
    fixed("start-date", "When can you start?", "2027-01-01"),
  ]);
  const review = buildReview(fields, answers, null, [], history);
  expect(withHistory(review, history).map(row => row.proposed)).toEqual(["Rice University", "2018", "May", "2022"]);
});

it("separates numbered employer blocks and uses N/A only in permitted unused fields", () => {
  const fields = [field('Please provide your employment history below. If you have not had 5 employers, please fill what you can and write "N/A" for the remainder of your answers.'),
    ...[1, 2, 3].flatMap(i => [
      field(`${i}. Employer Name`),
      field("Employer Location (City, State, Zip)"),
      field("Employment Start Date (MM/YYYY)"),
      field("Employment End Date (MM/YYYY)"),
      field("Is this your current employer?", { kind: "radio", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] }),
      field("Job Title"),
      field("Summarize the nature of the work performed & job responsibilities"),
      field("Employer Phone Number", { kind: "tel" }),
    ]), field("Please provide professional references below"), field("Job Title")];
  const history = { education: [], work: [
    { company: "Example Systems", start: "2021-01", current: true, location: "Austin, TX", title: "Engineer", bullets: ["Built tests"] },
    { company: "Example Quality Labs", start: "2018-03", end: "2020-12", current: false, location: "Atlanta, GA", title: "Analyst" },
  ] };
  const run = () => withHistory(buildReview(fields, [], null, [], history), history).map(row => row.proposed);
  expect(run().slice(1, 25)).toEqual([
    "Example Systems", "Austin, TX", "01/2021", undefined, "Yes", "Engineer", "Built tests", undefined,
    "Example Quality Labs", "Atlanta, GA", "03/2018", "12/2020", "No", "Analyst", undefined, undefined,
    "N/A", "N/A", undefined, undefined, undefined, "N/A", "N/A", undefined,
  ]);
  fields[0] = field("Please provide employment history");
  expect(run()[17]).toBeUndefined();
  fields[1]!.current = "User-entered employer";
  expect(run()[2]).toBeUndefined();
});

it("does not invent a day for native or explicitly day-specific full dates", () => {
  const fields = [field("1. Employer Name"), field("Employment Start Date", { kind: "month" }),
    field("Employment End Date (MM/DD/YYYY)", { kind: "date" })];
  const history = { education: [], work: [{ company: "Example", start: "2021-01", end: "2022-04", current: false }] };
  expect(withHistory(buildReview(fields, [], null, [], history), history).map(row => row.proposed))
    .toEqual(["Example", "2021-01", undefined]);
});

it("uses only the employer's own saved phone number", () => {
  const phone = field("Employer Phone Number", { kind: "tel" });
  const contextual = { ...phone, clues: { ...phone.clues, sectionHeading: "Employment history" } };
  const answers = answersFromResume([fixed("phone", "What is your phone number?", "+1 555 010 1234")]);
  const history = { education: [], work: [{ company: "Example", employer_phone: "+1 512-555-0190" }] };
  expect(buildReview([phone], answers)[0]?.proposed).toBeUndefined();
  const fields = [field("Company name"), contextual];
  expect(withHistory(buildReview(fields, answers, null, [], history), history)[1]?.proposed).toBe("+1 512-555-0190");
});

it("fills a school's known location and never guesses missing parts", () => {
  const fields = [field("School"), field("Location of Institution (City, State, Country)")];
  const entries = answersFromResume([fixed("education-school", "Which school did you attend?", "Rice University")]);
  const run = (state?: string) => {
    const history = { work: [], education: [{ school: "Rice University", city: "Houston", state, country: "USA" }] };
    return withHistory(buildReview(fields, entries, null, [], history), history)[1]?.proposed;
  };
  expect(run("Texas")).toBe("Houston, Texas, USA");
  expect(run()).toBeUndefined();
});
