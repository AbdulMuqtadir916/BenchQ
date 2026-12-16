import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildReview, withHistory } from "./review";
import { answersFromResume } from "./resume-answers";
import type { BankEntry, ReviewRow, TabField } from "./types";

const field = (label: string, overrides: Partial<TabField> = {}): TabField => ({
  id: "f0", frameId: 0, pageUrl: "https://jobs.example.test/apply", kind: "text", label, hints: "", autocomplete: "",
  required: false, current: "", options: [], maxLength: null, inAccountForm: false,
  clues: { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "", className: "", dataAttrs: "" },
  ...overrides,
});

const entry = (question: string, answer: string): BankEntry => ({ id: question, question, answer, category: "OTHER" });

const review = (one: TabField, bank: BankEntry[] = []): ReviewRow => buildReview([one], bank)[0]!;

const yesNo = [{ id: "o0", label: "Yes" }, { id: "o1", label: "No" }];
const location = entry("Current location", "Dallas, TX");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 5, 12));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("where an answer comes from", () => {
  it("proposes a bank answer and says where it came from", () => {
    const row = review(field("Notice period"), [entry("Notice period", " Two weeks ")]);
    expect(row).toMatchObject({ status: "ready", proposed: "Two weeks", write: { type: "text", value: "Two weeks" }, source: { question: "Notice period" } });
  });

  it("finds a bank entry by what it asks for, however it's worded", () => {
    expect(review(field("Postal code"), [entry("ZIP code", "75001")])).toMatchObject({ status: "ready", proposed: "75001", source: { question: "ZIP code" } });
    expect(review(field("Email"), [entry("Email address", "a@example.test")]).proposed).toBe("a@example.test");
  });

  it("finds a close wording of a bank question", () => {
    const row = review(field("Why do you want to join our company"), [entry("Why do you want to join our company today", "Great team")]);
    expect(row).toMatchObject({ status: "ready", proposed: "Great team" });
  });

  it("lists a question with no answer for manual entry", () => {
    expect(review(field("Why Acme?"))).toMatchObject({ status: "manual", reason: "No answer in the bank." });
    expect(review(field("Phone"))).toMatchObject({ status: "manual", reason: "No answer in the bank." });
  });

  it("shows both answers when two saved answers fit", () => {
    const row = review(field("Notice period"), [entry("Notice period", "Two weeks"), entry("Your notice period", "A month")]);
    expect(row).toMatchObject({ status: "manual", alternatives: ["Two weeks", "A month"] });
    expect(row.write).toBeUndefined();
  });

  it("shows both answers when two bank entries of one type disagree", () => {
    const row = review(field("Postal code"), [entry("ZIP code", "75001"), entry("Postcode", "75002")]);
    expect(row).toMatchObject({ status: "manual", alternatives: ["75001", "75002"] });
  });

  it("doesn't give a free-form answer to a field that merely shares a word", () => {
    const bank = [entry("Are you open to onsite or hybrid work?", "Yes"), entry("Why are you interested in this role?", "I like it")];
    expect(review(field("Other Website"), bank).status).toBe("manual");
    expect(review(field("Current Title"), bank).status).toBe("manual");
  });
});

describe("answers the bank holds inside another", () => {
  it("splits a two-part full name", () => {
    const bank = [entry("Full name", "Meera Krishnan")];
    expect(review(field("First name"), bank)).toMatchObject({ proposed: "Meera", source: { question: "Full name" } });
    expect(review(field("Last name"), bank).proposed).toBe("Krishnan");
  });

  it("splits a longer name at its first and last words, the words between being the middle name (Q6)", () => {
    const bank = [entry("Full name", "Sai Kiran Reddy")];
    expect(review(field("First name"), bank).proposed).toBe("Sai");
    expect(review(field("Last name"), bank).proposed).toBe("Reddy");
    expect(review(field("Middle name"), bank).proposed).toBe("Kiran");
  });

  it("splits around a saved middle name, and a saved first name still wins (Q6)", () => {
    const bank = [entry("Full name", "Mohammed Arbazuddin Khan Qureshi"), entry("Middle name", "arbazuddin")];
    expect(review(field("First name"), bank).proposed).toBe("Mohammed");
    expect(review(field("Last name"), bank).proposed).toBe("Khan Qureshi");
    expect(review(field("First name"), [entry("Full name", "Sai Kiran Reddy"), entry("First name", "Sai Kiran")]).proposed).toBe("Sai Kiran");
  });

  it("keeps a suffix with the last name, and an initial at the end as the last name", () => {
    expect(review(field("Last name"), [entry("Full name", "Martin Luther King Jr.")]).proposed).toBe("King Jr.");
    expect(review(field("Middle name"), [entry("Full name", "Martin Luther King Jr.")]).proposed).toBe("Luther");
    expect(review(field("Last name"), [entry("Full name", "Ravi Kumar V")]).proposed).toBe("V");
  });

  it("finds a saved middle name wherever it leaves a first and a last name, though it comes earlier too (#148's review)", () => {
    const lee = [entry("Full name", "Lee Ann Lee Wong"), entry("Middle name", "Lee")];
    expect([review(field("First name"), lee).proposed, review(field("Last name"), lee).proposed]).toEqual(["Lee Ann", "Wong"]);
  });

  it("gives no answer of the candidate's to a field about someone else, by its own label (#148's review)", () => {
    const saved = [entry("Phone", "+91 98765 43210"), entry("Full name", "Meera Krishnan")];
    for (const label of ["Next of kin mobile (international format)", "Emergency contact phone", "Father's name", "Reference's phone number"]) {
      const row = review(field(label), saved);
      expect(row.status, label).toBe("manual");
      expect(row.write, label).toBeUndefined();
    }
    // An example in the label isn't who it's about: this is the candidate's own title.
    expect(review(field("Current job title (e.g. Engineering Manager)"), [entry("Current job title", "QA Lead")]).proposed).toBe("QA Lead");
  });

  it("reads a box for the country code as one, whatever its label, when the page says so (#148's review)", () => {
    const phone = [entry("Phone", "+91 98765 43210")];
    expect(review(field("International phone country code"), phone).proposed).toBe("+91");
    expect(review(field("International phone", { autocomplete: "tel-country-code" }), phone).proposed).toBe("+91");
  });

  it("splits a full name of any number of words, and one word is a first name alone", () => {
    const named = (name: string, label: string) => review(field(label), [entry("Full name", name)]);
    expect(named("Madonna", "First name").proposed).toBe("Madonna");
    expect(named("Madonna", "Last name").status).toBe("manual");
    // The last name first, then the first name and the middle ones.
    expect(named("Reddy, Sai Kiran", "First name").proposed).toBe("Sai");
    expect(named("Reddy, Sai Kiran", "Middle name").proposed).toBe("Kiran");
    expect(named("Reddy, Sai Kiran", "Last name").proposed).toBe("Reddy");
    expect(named("Mohammed Abdul Arbaz Qureshi", "First name").proposed).toBe("Mohammed");
    expect(named("Mohammed Abdul Arbaz Qureshi", "Middle name").proposed).toBe("Abdul Arbaz");
    expect(named("Mohammed Abdul Arbaz Qureshi", "Last name").proposed).toBe("Qureshi");
    // A title and credentials aren't the name; a suffix after a comma stays with the last name; particles start it.
    expect(named("Dr. Meera Krishnan, PhD", "First name").proposed).toBe("Meera");
    expect(named("Dr. Meera Krishnan, PhD", "Last name").proposed).toBe("Krishnan");
    expect(named("Martin Luther King, Jr.", "Last name").proposed).toBe("King Jr.");
    expect(named("Ludwig van Beethoven", "Last name").proposed).toBe("van Beethoven");
    expect(named("Juan Carlos de la Cruz", "Last name").proposed).toBe("de la Cruz");
    expect(named("Juan Carlos de la Cruz", "Preferred name").proposed).toBe("Juan");
    // A label that asks for the whole preferred name gets the whole name (#148's review).
    expect(named("Meera Devi Krishnan", "Preferred full name").proposed).toBe("Meera Devi Krishnan");
    expect(named("Meera Devi Krishnan", "Preferred first and last name").proposed).toBe("Meera Devi Krishnan");
    expect(named("Meera Devi Krishnan", "Preferred first name").proposed).toBe("Meera");
    expect(named("Meera Devi Krishnan", "Preferred last name").proposed).toBe("Krishnan");
  });

  it("reads a phone number's calling code however the résumé writes it, for any country", () => {
    const code = (phone: string, home: BankEntry[] = []) => review(field("Phone country code"), [entry("Phone", phone), ...home]).proposed;
    const number = (phone: string, home: BankEntry[] = []) => review(field("Phone"), [entry("Phone", phone), ...home]).proposed;
    for (const [phone, dial, local] of [
      ["+91 98765 43210", "+91", "98765 43210"], ["+919876543210", "+91", "9876543210"],
      ["0091 98765 43210", "+91", "98765 43210"], ["(+91) 98765-43210", "+91", "98765-43210"],
      ["+44 20 7946 0958", "+44", "20 7946 0958"], ["+447946095800", "+44", "7946095800"], ["+44 (0)20 7946 0958", "+44", "20 7946 0958"],
      ["+971 50 123 4567", "+971", "50 123 4567"], ["+971501234567", "+971", "501234567"], ["+65 6123 4567", "+65", "6123 4567"],
      ["+880 1712-345678", "+880", "1712-345678"], ["+1 (214) 555-0167", "+1", "(214) 555-0167"],
    ] as const) {
      expect(code(phone), phone).toBe(dial);
      expect(number(phone), phone).toBe(local);
    }
    // Written without "+", digits say a code only with the candidate's home country to read it by (#148's review).
    const india = [entry("Current location", "Hyderabad, Telangana, India")];
    expect([code("91 98765 43210", india), number("91 98765 43210", india)]).toEqual(["+91", "98765 43210"]);
    expect([code("919876543210", india), number("919876543210", india)]).toEqual(["+91", "9876543210"]);
    expect([code("1 214 555 0167", [location]), number("12145550167", [location])]).toEqual(["United States +1", "2145550167"]);
    expect(number("91 98765 43210")).toBe("91 98765 43210");
    expect(review(field("Phone country code"), [entry("Phone", "91 98765 43210")]).status).toBe("manual");
    // A Brazilian number whose area code is Brazil's calling code stays whole; one long enough to carry the code doesn't.
    const brazil = [entry("Current location", "Porto Alegre, Brazil")];
    expect(number("55 99999 1234", brazil)).toBe("55 99999 1234");
    expect([code("55 55 99999 1234", brazil), number("55 55 99999 1234", brazil)]).toEqual(["+55", "55 99999 1234"]);
    // German numbers run to 13 digits: "4921 12345678" is one of them; written with "+49" the code is plain.
    const germany = [entry("Current location", "Berlin, Germany")];
    expect(number("4921 12345678", germany)).toBe("4921 12345678");
    expect([code("+49 30 12345678", germany), number("+49 30 12345678", germany)]).toEqual(["+49", "30 12345678"]);
    // "61912345678" is a Brasília mobile, never Australia's +61; "212 555 0167" a New York number, never Morocco's +212.
    expect(number("61912345678")).toBe("61912345678");
    expect(review(field("Phone country code"), [entry("Phone", "61912345678")]).status).toBe("manual");
    expect(number("212 555 0167")).toBe("212 555 0167");
    expect(review(field("Phone country code"), [entry("Phone", "212 555 0167")]).status).toBe("manual");
  });

  it("names +1 for the country the candidate lives in, and leaves it unnamed when that can't be told (#148's review)", () => {
    const code = (phone: string, home: BankEntry[] = []) => review(field("Phone country code"), [entry("Phone", phone), ...home]).proposed;
    expect(code("001 416 555 0100", [entry("Current location", "Toronto, Canada")])).toBe("Canada +1");
    expect(code("+1 214 555 0167", [location])).toBe("United States +1");
    expect(code("+1 214 555 0167")).toBe("+1");
    expect(code("+1 214 555 0167", [entry("Current location", "Hyderabad, India")])).toBe("+1");
  });

  it("writes a phone number the way its field wants it, on every kind of phone field", () => {
    const phone = [entry("Phone", "+91 98765 43210")];
    const wrote = (label: string, overrides: Partial<TabField> = {}, saved = phone) => review(field(label, overrides), saved);
    // A WhatsApp number, a placeholder with a "+", and a widget that reads the country from the number: the whole number.
    expect(wrote("Phone Number (WhatsApp Number)")).toMatchObject({ status: "ready", proposed: "+91 98765 43210" });
    expect(wrote("WhatsApp number", {}, [entry("Phone", "91 98765 43210"), entry("Current location", "Hyderabad, India")]).proposed)
      .toBe("+91 98765 43210");
    expect(wrote("Phone", { clues: { ...field("").clues, placeholder: "+1 201 555 0123" } }).proposed).toBe("+91 98765 43210");
    expect(wrote("Phone", { clues: { ...field("").clues, className: "iti__tel-input" } }).proposed).toBe("+91 98765 43210");
    // A number asked with its code is the whole number, never the code alone.
    for (const label of ["Phone number with country code", "Mobile number (with country code)", "Phone (incl. country code)",
      "Contact number (international format)"]) {
      expect(wrote(label), label).toMatchObject({ status: "ready", proposed: "+91 98765 43210" });
    }
    expect(wrote("Phone country code").proposed).toBe("+91");
    expect(wrote("Phone number (without country code)").proposed).toBe("98765 43210");
    expect(wrote("Contact number").proposed).toBe("98765 43210");
    // A box that only takes a number gets digits: the country's own unless it asks for the code.
    expect(wrote("Phone Number (WhatsApp Number)", { kind: "number" })).toMatchObject({ status: "ready", proposed: "9876543210" });
    expect(wrote("Mobile number with country code", { kind: "number" })).toMatchObject({ status: "ready", proposed: "919876543210" });
    // A length limit gets the first way that fits it.
    expect(wrote("Phone Number (WhatsApp Number)", { maxLength: 10 })).toMatchObject({ status: "ready", proposed: "9876543210" });
    expect(wrote("Phone Number (WhatsApp Number)", { maxLength: 13 })).toMatchObject({ status: "ready", proposed: "+919876543210" });
    expect(wrote("Phone", { maxLength: 10 }, [entry("Phone", "+1 (214) 555-0167")])).toMatchObject({ status: "ready", proposed: "2145550167" });
    // The field from the bug report: a number saved as "+91 …" in a box that takes only a number, or only ten
    // characters, was handed back ("This form wants a number", "this field allows 10"). It's filled now.
    expect(wrote("Phone number", { kind: "number" })).toMatchObject({ status: "ready", proposed: "9876543210" });
    expect(wrote("Phone number", { maxLength: 10 })).toMatchObject({ status: "ready", proposed: "9876543210" });
    expect(wrote("Phone number", { kind: "number" }, [entry("Phone", "9876543210")])).toMatchObject({ status: "ready", proposed: "9876543210" });
    // Every other way goes along, for the page to try when the form refuses the first.
    expect(wrote("Phone number").write).toEqual({ type: "text", value: "98765 43210",
      also: ["9876543210", "+91 98765 43210", "+919876543210", "919876543210"] });
    // Someone else's number isn't the candidate's.
    const emergency = wrote("Emergency contact number (with country code)");
    expect(emergency.status).toBe("manual");
    expect(emergency.write).toBeUndefined();
  });

  it("gives a number saved without its code the home country's, where the field wants the whole number", () => {
    const indian = [entry("Phone", "98765 43210"), entry("Current location", "Hyderabad, Telangana, India")];
    expect(review(field("Phone Number (WhatsApp Number)"), indian)).toMatchObject({ status: "ready", proposed: "+91 98765 43210" });
    expect(review(field("Phone"), indian).proposed).toBe("98765 43210");
    expect(review(field("Phone", { kind: "number" }), indian).proposed).toBe("9876543210");
    const british = [entry("Phone", "07946 095800"), entry("Street address", "10 Downing St, London, Westminster, UK")];
    expect(review(field("Mobile (with country code)"), british).proposed).toBe("+44 7946 095800");
    expect(review(field("Mobile"), british).proposed).toBe("07946 095800");
    // No country to go by: the number as saved, where the code is only inferred; the BDE's, where the label asks for it.
    expect(review(field("WhatsApp number"), [entry("Phone", "98765 43210")]).proposed).toBe("98765 43210");
    expect(review(field("Mobile number (with country code)"), [entry("Phone", "98765 43210")]))
      .toMatchObject({ status: "manual", reason: "This field wants the number with its country code, and the saved number has none." });
    // A leading 0 that's part of the number stays: Italy's "06 8861 1234" (#148's review).
    const roman = [entry("Phone", "06 8861 1234"), entry("Current location", "Rome, Italy")];
    expect(review(field("Phone (with country code)"), roman).proposed).toBe("+39 06 8861 1234");
    // The number as saved, with its trunk 0, is among the ways the page tries where the code was only inferred.
    expect(review(field("WhatsApp number"), british).write).toMatchObject({ value: "+44 7946 095800", also: expect.arrayContaining(["07946 095800"]) });
    expect(review(field("Mobile (with country code)"), british).write).not.toMatchObject({ also: expect.arrayContaining(["07946 095800"]) });
  });

  it("keeps a label's call for the code: none too short for it, and none filled without it (#148's review)", () => {
    const phone = [entry("Phone", "+91 98765 43210")];
    // No way with the code fits ten characters: the box says why, rather than taking the number without its code.
    expect(review(field("Mobile number with country code", { maxLength: 10 }), phone))
      .toMatchObject({ status: "manual", reason: "The answer is 12 characters; this field allows 10." });
    // A field that asks for the code isn't done while it holds the number without it; one that doesn't ask, is.
    expect(review(field("Mobile number with country code", { current: "98765 43210" }), phone))
      .toMatchObject({ status: "ready", proposed: "+91 98765 43210" });
    expect(review(field("Mobile number with country code", { current: "+91 98765 43210" }), phone).status).toBe("same");
    expect(review(field("WhatsApp number", { current: "98765 43210" }), phone).status).toBe("same");
    // A digits-only proposal with the code counts the same way.
    expect(review(field("Mobile number with country code", { maxLength: 12, current: "9876543210" }), phone))
      .toMatchObject({ status: "ready", proposed: "919876543210" });
  });

  it("splits an address only where its state is plain to see, keeping the whole street otherwise (#148's review)", () => {
    const london = [entry("Street address", "10 Downing St, Flat A, London, UK")];
    expect(review(field("City"), london).status).toBe("manual");
    expect(review(field("State"), london).status).toBe("manual");
    expect(review(field("Country"), london).proposed).toBe("United Kingdom");
    expect(review(field("Address line 1"), london).proposed).toBe("10 Downing St, Flat A, London, UK");
    // An Indian state with no PIN, and a Canadian province with its postal code, are states.
    const madhapur = [entry("Street address", "Plot 5, Madhapur, Hyderabad, Telangana, India")];
    expect([review(field("City"), madhapur).proposed, review(field("State"), madhapur).proposed]).toEqual(["Hyderabad", "Telangana"]);
    const toronto = [entry("Street address", "100 Queen St W, Toronto, ON M5H 2N2, Canada")];
    expect([review(field("City"), toronto).proposed, review(field("State"), toronto).proposed, review(field("Postal code"), toronto).proposed])
      .toEqual(["Toronto", "ON", "M5H 2N2"]);
    expect(review(field("Street address"), toronto).proposed).toBe("100 Queen St W");
  });

  it("reads the street, city, state, ZIP and country of a whole saved address", () => {
    const address = [entry("Street address", "Flat 302, Sai Residency, Madhapur, Hyderabad, Telangana 500081, India")];
    expect(review(field("City"), address).proposed).toBe("Hyderabad");
    expect(review(field("State"), address).proposed).toBe("Telangana");
    expect(review(field("ZIP / Postal code"), address).proposed).toBe("500081");
    expect(review(field("Country"), address).proposed).toBe("India");
    expect(review(field("Address line 1"), address).proposed).toBe("Flat 302, Sai Residency, Madhapur");
    expect(review(field("Current location"), address).proposed).toBe("Hyderabad, Telangana");
    expect(review(field("Phone country code"), [...address, entry("Phone", "98765 43210")]).proposed).toBe("+91");
    const us = [entry("Street address", "1234 Elm St, Apt 5, Dallas, TX 75201")];
    expect(review(field("City"), us).proposed).toBe("Dallas");
    expect(review(field("State"), us).proposed).toBe("TX");
    expect(review(field("ZIP code"), us).proposed).toBe("75201");
    expect(review(field("Country"), us).proposed).toBe("United States");
    expect(review(field("Street address"), us).proposed).toBe("1234 Elm St, Apt 5");
    expect(review(field("Address"), us).proposed).toBe("1234 Elm St, Apt 5, Dallas, TX 75201");
    // A saved location still comes first, and a state with no country is a state: "Hyderabad, Telangana".
    expect(review(field("City"), [location, ...us]).source).toMatchObject({ question: "Current location" });
    expect(review(field("State"), [entry("Current location", "Hyderabad, Telangana")]).proposed).toBe("Telangana");
  });

  it("takes a phone's country code from the location's country when the number has none (Q8)", () => {
    const indian = [entry("Phone", "9876543210"), entry("Current location", "Hyderabad, Telangana, India")];
    expect(review(field("Phone country code"), indian).proposed).toBe("+91");
    expect(review(field("Phone country code"), [entry("Phone", "+44 20 7946 0958"), entry("Current location", "Hyderabad, India")]).proposed).toBe("+44");
    expect(review(field("Phone country code"), [entry("Phone", "4165550100"), entry("Current location", "Toronto, Canada")]).proposed).toBe("Canada +1");
  });

  it("takes the city, state and country from a location", () => {
    expect(review(field("City"), [location])).toMatchObject({ proposed: "Dallas", source: { question: "Current location" } });
    expect(review(field("State"), [location]).proposed).toBe("TX");
    expect(review(field("Country", { kind: "combobox" }), [location]).proposed).toBe("United States");
  });

  it("answers a location dropdown that lists countries", () => {
    const options = [{ id: "o0", label: "Canada" }, { id: "o1", label: "United States" }];
    expect(review(field("What is your location?", { kind: "select", options }), [location]))
      .toMatchObject({ status: "ready", proposed: "United States", source: { question: "Current location" }, write: { optionId: "o1" } });
  });

  it("selects the saved country for a generic Location field and leaves an unknown city for review", () => {
    const locationField = field("Location", { kind: "select", options: [{ id: "ca", label: "Canada" }, { id: "us", label: "United States" }] });
    expect(review(locationField, [entry("Current location", "Toronto, Canada")])).toMatchObject({ status: "ready", write: { optionId: "ca" } });
    expect(review(locationField, [entry("Current location", "London")]).status).toBe("manual");
    const shortNames = field("Location", { kind: "select", options: [{ id: "ca", label: "Canada" }, { id: "us", label: "USA" }] });
    expect(review(shortNames, [entry("Current location", "Dallas, TX")])).toMatchObject({ status: "ready", write: { optionId: "us" } });
    const cities = field("Location", { kind: "select", options: [{ id: "to", label: "Toronto, Canada" }, { id: "pa", label: "Paris, France" }] });
    expect(review(cities, [entry("Current location", "Ottawa, Canada")]).status).toBe("manual");
    const namedTwice = field("Location", { kind: "select", options: [{ id: "ca", label: "Canada" }, { id: "us", label: "United States, USA" }] });
    expect(review(namedTwice, [entry("Current location", "Dallas, TX")])).toMatchObject({ status: "ready", write: { optionId: "us" } });
    const boxes = field("Location", { kind: "checkbox", options: [{ id: "us", label: "United States" }, { id: "ca", label: "Canada" }] });
    expect(review(boxes, [entry("Current location", "Dallas, TX")]).status).toBe("ready");
  });

  it("names the country a place ends with, and says nothing of one it can't place", () => {
    expect(review(field("Country"), [entry("Current location", "Hyderabad, India")]).proposed).toBe("India");
    expect(review(field("Country"), [entry("Current location", "London, UK")]).proposed).toBe("United Kingdom");
    expect(review(field("Country"), [entry("Current location", "Dallas")]).status).toBe("manual");
  });

  it("gives a city lookup the state as well", () => {
    expect(review(field("Location (City)", { kind: "combobox" }), [location]).proposed).toBe("Dallas, TX");
    expect(review(field("City", { kind: "combobox" }), [location]).proposed).toBe("Dallas, TX");
  });

  it("answers whether the candidate lives in the US from their location", () => {
    const question = field("Do you live and work in North America?", { kind: "combobox" });
    expect(review(question, [location])).toMatchObject({ status: "ready", proposed: "Yes", source: { question: "Current location" } });
    expect(review(question, [entry("Current location", "Hyderabad, India")]).status).toBe("manual");
  });

  it("fills a field with no label when its name says what it is", () => {
    const unlabelled = field("", { clues: { ...field("").clues, name: "linkedin_url" } });
    expect(review(unlabelled, [entry("LinkedIn profile", "https://linkedin.example.test/in/a")]))
      .toMatchObject({ status: "ready", source: { question: "LinkedIn profile" } });
  });

  it("fills today's date", () => {
    expect(review(field("Today's date")).proposed).toBe("11/05/2026");
    expect(review(field("Today's date", { kind: "date" })).proposed).toBe("2026-11-05");
  });

  it("keeps a start date from being in the past", () => {
    expect(review(field("Start date"), [entry("When can you start?", "01/15/2026")]).proposed).toBe("11/05/2026");
    expect(review(field("Start date"), [entry("When can you start?", "12/01/2026")]).proposed).toBe("12/01/2026");
    expect(review(field("Start date"), [entry("When can you start?", "Immediately")]).proposed).toBe("Immediately");
  });
});

describe("the phone number", () => {
  it.each([
    ["+1 (214) 555-0167", "(214) 555-0167"], ["+1-214-555-0167", "214-555-0167"], ["+12145550167", "2145550167"],
    ["(214) 555-0167", "(214) 555-0167"], ["+91 98765 43210", "98765 43210"],
    ["+919876543210", "9876543210"],
  ])("goes into the field without its country code: %s", (saved, number) => {
    expect(review(field("Phone", { kind: "tel" }), [entry("Phone number", saved)]).proposed).toBe(number);
  });

  it.each(["6025550189", "(602) 555-0189", "602-555-0189", "+1 602 555 0189"])("reads a phone showing %s as already filled", (current) => {
    expect(review(field("Phone", { kind: "tel", current }), [entry("Phone number", "6025550189")]).status).toBe("same");
  });

  describe("its country dropdown", () => {
    const dropdown = (current = "") => field("Phone country code", { kind: "combobox", current });

    it("takes the code from the saved number", () => {
      expect(review(dropdown(), [entry("Phone number", "+91 98765 43210")]).proposed).toBe("+91");
      expect(review(dropdown(), [entry("Phone number", "+1 214 555 0167"), location]).proposed).toBe("United States +1");
      // A US number saved without its "+" reads by the candidate's home country (#148's review).
      expect(review(field("Phone", { kind: "tel" }), [entry("Phone number", "12145550167"), location]).proposed).toBe("2145550167");
    });

    it("falls back on where the candidate lives", () => {
      expect(review(dropdown(), [entry("Phone number", "2145550167"), location]).proposed).toBe("United States +1");
    });

    it.each([
      ["+91 9876543210", "US", "+91"],
      ["9876543210", "India", "+91"],
      ["+44 7700900123", "India", "+44"],
      ["4045550123", "US", "United States +1"],
      ["9876543210", "Unknown", undefined],
      ["9876543210", "US", undefined],
    ])("reads %s with address country %s", (phone, country, expected) => {
      const bank = [entry("Phone number", phone), { ...entry("Country", country), key: "address-country" }];
      expect(review(dropdown(), bank).proposed).toBe(expected);
    });

    it("takes a separate saved code before the address fallback, after the number's own code", () => {
      const separate = { ...entry("Phone country code", "+44"), key: "phone-country-code" };
      const saved = [location, separate];
      expect(review(dropdown(), [entry("Phone number", "2145550167"), ...saved]).proposed).toBe("+44");
      expect(review(dropdown(), [entry("Phone number", "+91 9876543210"), ...saved]).proposed).toBe("+91");
    });

    it("reconciles a displayed code only when a saved number supports it", () => {
      const saved = [entry("Phone number", "2145550167"), location];
      expect(review(dropdown("+1"), saved).status).toBe("same");
      expect(review(dropdown("+91"), saved)).toMatchObject({ status: "ready", proposed: "United States +1" });
      expect(review(dropdown("+91"), [location]).write).toBeUndefined();
    });
  });
});

describe("what stays manual", () => {
  it("agrees to a consent, keeping an answer saved for this very question (2026-12-10)", () => {
    const asked = () => field("I acknowledge the privacy statement", { kind: "combobox" });
    expect(review(asked(), [entry("I acknowledge the privacy statement", "I acknowledge")])).toMatchObject({ status: "ready", proposed: "I acknowledge" });
    expect(review(asked(), [])).toMatchObject({ status: "ready", write: { type: "choice", value: "Yes" }, isDefault: true });
  });

  it("blocks what only the engine recognises", () => {
    const row = review(field("Attach", { clues: { ...field("").clues, name: "job_application[resume]" }, pageUrl: "https://boards.greenhouse.io/acme/jobs/1" }));
    expect(row).toMatchObject({ status: "blocked", reason: "File upload" });
  });

  it("doesn't cut an answer to fit", () => {
    const row = review(field("Notice period", { maxLength: 5 }), [entry("Notice period", "Two weeks")]);
    expect(row).toMatchObject({ status: "manual", proposed: "Two weeks" });
    expect(row.reason).toContain("9 characters");
    expect(row.reason).toContain("allows 5");
  });

  it("leaves controls it can't fill, and fields with no label", () => {
    expect(review(field("Skills", { kind: "custom" }), [entry("Skills", "Java")]).status).toBe("manual");
    expect(review(field("")).reason).toBe("This field has no label.");
  });

  it("leaves a question that appears twice", () => {
    const rows = buildReview([field("Company", { id: "f0" }), field("Company", { id: "f1" }), field("Notice period", { id: "f2" })], [entry("Company", "Acme")]);
    expect(rows.map(({ status }) => status)).toEqual(["manual", "manual", "manual"]);
    expect(rows[0]!.reason).toContain("more than once");
  });
});

describe("dated, scoped experience", () => {
  const etl = "3+ years of experience working with large-scale ETL systems (implementation, strategy, and maintenance), building clean, maintainable code and systems (Python preferred) in a production environment.";
  const answer = (bullets: string[], label = etl) => buildReview([field(label, { kind: "select", options: yesNo })],
    [entry("Years of experience", "10")], null, [], { education: [], work: [{ start: "2014-01", end: "2024-12", bullets }] })[0]!;

  it("answers the full ETL question with qualifying dated scope", () => {
    expect(answer(["Implemented and maintained large-scale production ETL systems from 2020-01 through 2023-12."]))
      .toMatchObject({ status: "ready", proposed: "Yes" });
  });

  it.each([
    ["Implemented ETL systems from 2020-01 through 2023-12."],
    ["Implemented large-scale ETL systems from 2020-01 through 2023-12.", "Maintained production dashboards."],
    ["Implemented large-scale non-production ETL systems from 2020-01 through 2023-12."],
    ["Implemented and maintained large-scale production ETL systems."],
    ["Implemented large-scale production ETL systems from 2020-01 through 2021-12.",
      "Maintained large-scale production ETL systems from 2020-10 through 2022-05."],
  ])("does not borrow qualifiers, overlapping months or overall work dates from %j", (...bullets) => {
    expect(answer(bullets)).toMatchObject({ status: "manual", reason: "No answer in the bank." });
  });

  it("does not treat a threshold or preferred technology as a compound rule", () => {
    const bullets = ["Implemented large-scale production ETL systems from 2020-01 through 2023-12."];
    expect(answer(bullets, "Do you have at least 3 years of experience with large-scale production ETL systems?").proposed).toBe("Yes");
    expect(answer(bullets, "Do you have at least 3 years of experience with large-scale production ETL systems and SAP?").write).toBeUndefined();
  });
});

describe("self-ID questions", () => {
  const gender = [{ id: "o0", label: "Decline To Self Identify" }, { id: "o1", label: "Female" }, { id: "o2", label: "Male" }];

  it("recognises them, and leaves one with no saved answer to the BDE (decided 2026-12-07)", () => {
    const row = review(field("Gender", { kind: "combobox" }));
    expect(row).toMatchObject({ status: "manual", reason: "No answer in the bank.", isUnsaved: true });
    expect(row.isDefault).toBeUndefined();
  });

  it("fills them from the bank alone", () => {
    expect(review(field("Gender", { kind: "select", options: gender }), [entry("Gender", "Female")]))
      .toMatchObject({ status: "ready", write: { type: "option", optionId: "o1" } });
  });

  it("finds the saved answer however the form words it", () => {
    const question = field("What gender identity do you most closely identify with?", { kind: "combobox" });
    expect(review(question, [entry("Gender", "Woman")])).toMatchObject({ status: "ready", proposed: "Woman", source: { question: "Gender" } });
  });

  it("matches the same answer in other words", () => {
    const options = [{ id: "o0", label: "Man" }, { id: "o1", label: "Woman" }, { id: "o2", label: "I don't wish to answer" }];
    expect(review(field("Gender", { kind: "select", options }), [entry("Gender", "Female")]).write).toMatchObject({ optionId: "o1" });
    expect(review(field("Gender", { kind: "select", options }), [entry("Gender", "Decline")]).write).toMatchObject({ optionId: "o2" });
  });

  it("reads veteran answers that don't say yes or no", () => {
    const options = [
      { id: "o0", label: "I don't wish to answer" }, { id: "o1", label: "I identify as one or more of the classifications of a protected veteran" },
      { id: "o2", label: "I am not a protected veteran" },
    ];
    const question = field("Veteran Status", { kind: "select", options });
    expect(review(question, [entry("Are you a protected veteran?", "No")]).write).toMatchObject({ optionId: "o2" });
    expect(review(question, [entry("Are you a protected veteran?", "Yes")]).write).toMatchObject({ optionId: "o1" });
  });

  it("fills a self-ID question the form asks twice", () => {
    const rows = buildReview([field("Gender", { id: "f0", kind: "combobox" }), field("Gender", { id: "f1", kind: "combobox" })], [entry("Gender", "Female")]);
    expect(rows.map(({ status }) => status)).toEqual(["ready", "ready"]);
    expect(new Set(rows.map(({ key }) => key)).size).toBe(2);
  });

  it("keeps one self-ID answer out of another's question", () => {
    const row = review(field("Race", { kind: "combobox" }), [entry("Gender", "Female")]);
    expect(row).toMatchObject({ status: "manual", reason: "No answer in the bank." });
    expect(row.proposed).not.toBe("Female");
  });
});

describe("an answer that fits several options", () => {
  const options = ["East Asian", "South Asian", "Southeast Asian", "White"].map((label, index) => ({ id: `o${index}`, label }));
  const reason = "This answer fits East Asian, South Asian and Southeast Asian. Pick the right one yourself.";

  it("leaves the pick to the BDE and names them, in a dropdown", () => {
    expect(review(field("Race or Ethnicity", { kind: "select", options }), [entry("Race/Ethnicity", "Asian")]))
      .toMatchObject({ status: "manual", reason, source: { answer: "Asian" } });
  });

  it("does the same in a group of checkboxes", () => {
    expect(review(field("Race or Ethnicity", { kind: "checkbox", options }), [entry("Race/Ethnicity", "Asian")]))
      .toMatchObject({ status: "manual", reason });
  });

  it("fills a specific saved answer on the same form", () => {
    expect(review(field("Race or Ethnicity", { kind: "select", options }), [entry("Race/Ethnicity", "South Asian")]))
      .toMatchObject({ status: "ready", proposed: "South Asian" });
  });

  it("counts the group a BDE picked by hand as already filled", () => {
    expect(review(field("Race or Ethnicity", { kind: "combobox", current: "South Asian" }), [entry("Race/Ethnicity", "Asian")]).status).toBe("same");
  });
});

describe("broad questions", () => {
  const bank = [
    entry("How many years of experience do you have?", "5"), entry("Rate your experience with Salesforce", "4"), entry("Hourly rate", "60"),
    entry("Race/Ethnicity", "Asian"), entry("Are you at least 18 years of age?", "Yes"), location,
  ];

  it.each([
    "Rate your experience with Salesforce", "Rate your skills in SQL", "How would you rate your Java skills?",
    "On a scale of 1 to 5, how comfortable are you with AWS?", "How proficient are you in Python?",
    "What is your level of expertise in React?", "Experience level", "Skill level in Apex", "Salesforce experience",
  ])("leaves %s to the BDE, even with a saved answer", (label) => {
    expect(review(field(label, { kind: "combobox" }), bank).status).toBe("manual");
  });

  it.each([
    ["Race or Ethnicity", "Asian"], ["Are you above 18?", "Yes"], ["Age above 18", "Yes"], ["Are you 18 or older?", "Yes"], ["Are you 18+?", "Yes"],
    ["Where are you currently located?", "Dallas, TX"], ["Currently located in", "Dallas, TX"], ["Hourly rate", "60"],
  ])("still fills %s", (label, answer) => {
    expect(review(field(label, { kind: "combobox" }), bank)).toMatchObject({ status: "ready", proposed: answer });
  });
});

describe("questions forms word many ways", () => {
  it("answers them from any saved wording", () => {
    const pronoun = field("What is your preferred pronoun?", { kind: "select", options: [{ id: "o0", label: "She / Her / Hers" }, { id: "o1", label: "He / Him / His" }] });
    expect(review(pronoun, [entry("Pronouns", "she/her")])).toMatchObject({ status: "ready", proposed: "She / Her / Hers", source: { question: "Pronouns" } });
    expect(review(field("Do you require workplace accommodations?", { kind: "combobox" }), [entry("Will you need an accommodation?", "No")]).proposed).toBe("No");
  });

  it("leaves a pronoun question with no saved answer to the BDE, never the gender answer", () => {
    expect(review(field("What is your preferred pronoun?", { kind: "combobox" }), [entry("Gender", "Female")]))
      .toMatchObject({ status: "manual", reason: "No answer in the bank." });
  });

  it.each(["Do you require workplace accommodations?", "Have you ever been convicted of a felony?", "Have you ever worked for Figma before?"])(
    "never answers %s without a saved answer", (label) => {
      const bank = [location, entry("Are you legally authorized to work in the United States?", "Yes"), entry("Gender", "Female")];
      expect(review(field(label, { kind: "combobox" }), bank)).toMatchObject({ status: "manual", reason: "No answer in the bank." });
    });

  it("keeps a yes about accommodations out of the question about doing the job", () => {
    const question = field("Are you able to perform the essential functions of this job, with or without reasonable accommodation?", { kind: "combobox" });
    expect(review(question, [entry("Do you require workplace accommodations?", "No")]).status).toBe("manual");
  });
});

describe("work authorization", () => {
  const bank = [entry("Are you legally authorized to work in the United States?", "Yes")];

  it("answers it however the form words it", () => {
    const question = field("Are you legally authorized to work in the country where the job is located?", { kind: "combobox" });
    expect(review(question, bank)).toMatchObject({ status: "ready", proposed: "Yes", source: bank[0] });
  });

  it("leaves another country's question alone", () => {
    expect(review(field("Are you authorized to work in Canada?", { kind: "combobox" }), bank).status).toBe("manual");
  });
});

describe("real-form findings (2026-12-11)", () => {
  const yesNo = [{ id: "Yes", label: "Yes" }, { id: "No", label: "No" }];
  const sponsor = answersFromResume([{ key: "visa-sponsorship", question: "Will you now or in the future require visa sponsorship?", answer: true, kind: "FIXED" }]);

  it("reads the immigration petition wording as the sponsorship question", () => {
    const asked = field("Will you now or in the future require our company to file a petition or application for employment - based immigration status on your behalf to begin or continue employment with our company?", { kind: "select", options: yesNo });
    expect(review(asked, sponsor).proposed).toBe("Yes");
  });

  it("answers an hourly salary question with the hourly rate", () => {
    const saved = answersFromResume([{ key: "salary-expectation", question: "What is your expected salary?", answer: 100000, kind: "FIXED" },
      { key: "pay-rate", question: "What is your target hourly rate?", answer: 65, kind: "FIXED" }]);
    expect(review(field("What are your salary expectations? (Hourly rate)"), saved).proposed).toContain("65");
  });

  it("leaves US work answers off a job outside the US, unless the question names the US", () => {
    const asked = field("Are you eligible to work in the country you are applying?", { kind: "radio", options: yesNo });
    const authorized = [entry("Are you authorized to work in the US?", "Yes")];
    const job = { title: "ML Engineer - EMEA Remote", company: "Acme", location: null };
    expect(buildReview([asked], authorized, job)[0]).toMatchObject({ status: "manual", reason: "This job isn't in the US, and the saved answer is about US work." });
    expect(buildReview([asked], authorized, { title: "Engineer", company: "Acme", location: "Austin, TX" })[0]!.proposed).toBe("Yes");
    const us = field("Are you legally authorized to work in the US?", { kind: "radio", options: yesNo });
    expect(buildReview([us], authorized, job)[0]!.proposed).toBe("Yes");
    const both = { title: "Engineer", company: "Acme", location: "New York, NY; Toronto, Canada" };
    expect(buildReview([asked], authorized, both)[0]!.status).toBe("manual");
    const forUs = field("Are you authorized to work for us?", { kind: "radio", options: yesNo });
    expect(buildReview([forUs], authorized, job)[0]!.status).toBe("manual");
  });

  it("leaves a question about the family's government work to the BDE", () => {
    const own = answersFromResume([{ key: "government-work", question: "Have you ever worked for a government agency?", answer: false, kind: "FIXED" }]);
    const asked = field("Are/were you or anyone in your immediate family a government official?", { kind: "select", options: yesNo });
    expect(review(asked, own).status).toBe("manual");
  });

  it("counts a passed start date from the notice period", () => {
    const saved = [entry("When can you start?", "01/15/2026"), entry("Notice period", "7 days")];
    expect(review(field("Start date"), saved).proposed).toBe("11/12/2026");
  });
});

describe("a minimum of experience", () => {
  const years = entry("How many years of experience do you have?", "5");
  const question = (needed: number) => field(`Do you have at least ${needed} years of experience?`, { kind: "combobox" });

  it("answers from the total, whichever way it goes", () => {
    expect(review(question(5), [years])).toMatchObject({ status: "ready", proposed: "Yes", source: years });
    expect(review(question(8), [years])).toMatchObject({ status: "ready", proposed: "No", source: years });
  });

  it.each([
    ["over", "No"], ["more than", "No"], ["at least", "Yes"],
  ])("compares total experience below, at and above the %s boundary", (qualifier, atBoundary) => {
    const asked = field(`Do you have ${qualifier} 5 years of professional experience?`, { kind: "combobox" });
    for (const [total, expected] of [["4.5", "No"], ["5", atBoundary], ["5.5", "Yes"]] as const) {
      const source = entry("How many years of experience do you have?", total);
      expect(review(asked, [source])).toMatchObject({ status: "ready", proposed: expected, source });
    }
  });

  it.each(["Do you have at least 5 years of experience as a Salesforce Engineer?", "Do you have 3+ years of experience in Kubernetes?", "How many years of relevant experience do you have?"])(
    "leaves %s to the BDE", (label) => {
      expect(review(field(label, { kind: "combobox" }), [years, entry("Current job title", "Salesforce Developer")]).status).toBe("manual");
    });

  it("leaves a strict boundary open for a rounded résumé total and honors an exact edit", () => {
    const total = { key: "years-experience", question: years.question, answer: 5 };
    const asked = field("Do you have more than 5 years of experience?", { kind: "combobox" });
    const built = answersFromResume([{ ...total, kind: "FIXED" }]);
    expect(review(asked, built).status).toBe("manual");
    expect(review(question(5), built).proposed).toBe("Yes");
    expect(review(asked, answersFromResume([{ ...total, kind: "EDITED" }])).proposed).toBe("No");
  });

  it("answers No, never Yes, to years in a line of work the total can't cover", () => {
    const yesNo = [{ id: "Yes", label: "Yes" }, { id: "No", label: "No" }];
    const aws = field("Do you have a minimum of 7 years of experience building in AWS (with Terraform)?", { kind: "radio", options: yesNo });
    expect(review(aws, [years])).toMatchObject({ status: "ready", proposed: "No", source: years });
    expect(review(field("Do you have 8+ years of hands-on Salesforce experience?", { kind: "combobox" }), [years]).proposed).toBe("No");
    // Something else may stand in for the years, and a text box asks to hear about them.
    expect(review(field("Do you have 8+ years of Java experience, or a master's degree?", { kind: "combobox" }), [years]).status).toBe("manual");
    expect(review(field("Do you have 8+ years of experience in AWS?"), [years]).status).toBe("manual");
  });

  it("can't answer without a number of years", () => {
    expect(review(question(3), [entry("How many years of experience do you have?", "Plenty")]).status).toBe("manual");
  });
});

describe("explicit professional and availability facts", () => {
  const fixed = (key: string, question: string, answer: unknown) => ({ key, question, answer, kind: "EDITED" });
  const facts = answersFromResume([
    fixed("hours-per-week", "How many hours per week can you work?", 32),
    fixed("years-experience", "Years of experience", 5),
    fixed("languages", "Languages", ["English", "Spanish (fluent)"]),
    fixed("certifications", "Certifications", ["AWS Certified Solutions Architect"]),
  ]);
  it.each([
    ["Do you have exactly 60 months of work experience?", "Yes"],
    ["Do you have less than 5 years of experience?", "No"],
    ["Do you have between 4 and 6 years of experience?", "Yes"],
    ["Are you available to work at least 40 hours per week?", "No"],
    ["Can you work between 24 and 36 hours per week?", "Yes"],
    ["Do you speak English and Spanish?", "Yes"],
    ["Are you fluent in English and Spanish?", undefined],
    ["Are you fluent in English or Spanish?", "Yes"],
    ["Do you have an AWS Certified Solutions Architect certification?", "Yes"],
    ["Do you have an active AWS Certified Solutions Architect certification?", undefined],
  ])("derives %s as %s from the correct saved scope", (question, expected) => {
    expect(review(field(question, { kind: "select", options: yesNo }), facts).proposed).toBe(expected);
  });

  it("evaluates AND and OR skill requirements without treating missing evidence as No", () => {
    const skills = ["Python", "SQL"].map(name => ({ name, aliases: [], professional: true, years: null, professional_years: null }));
    const asks = (label: string) => buildReview([field(label, { kind: "select", options: yesNo })], [], null, skills)[0]!.proposed;
    expect(asks("Do you have experience with Python and SQL?")).toBe("Yes");
    expect(asks("Do you have experience with Python or Ruby?")).toBe("Yes");
    expect(asks("Do you have experience with Python and Ruby?")).toBeUndefined();
  });
});

describe("a combined military dropdown", () => {
  const question = "Are you a veteran/have you served in the military?";
  const mixed = field(question, { kind: "select", options: ["Active Reserve", "Inactive Reserve", "Other Protected Veteran", "Retired",
    "Unspecified Veteran", "Vietnam Era Veteran", "Vietnam Veteran and Other Protected Veteran", "No military service"]
    .map((label, index) => ({ id: `v${index}`, label })) });
  const protectedNo = { ...entry("What is your veteran status?", "I am not a protected veteran"), key: "veteran-status" };
  const service = (answer: string) => entry("What is your military service status?", answer);

  it("keeps an explicitly saved protected-veteran negative separate from service history", () => {
    expect(review(mixed, [protectedNo])).toMatchObject({ status: "manual", isUnsaved: true });
    expect(review(mixed, [protectedNo]).write).toBeUndefined();
  });

  it("matches the saved campaign-badge category to its equivalent standalone employer option", () => {
    const source = { ...protectedNo, answer: "Active duty wartime or campaign badge veteran" };
    expect(review(mixed, [source])).toMatchObject({ status: "ready", proposed: "Other Protected Veteran", isUnsaved: true });
    const combinedOnly = { ...mixed, options: mixed.options.filter(({ label }) => label !== "Other Protected Veteran") };
    expect(review(combinedOnly, [source]).write).toBeUndefined();
  });

  it("uses the live choices to disambiguate a short Veteran label", () => {
    const label = "Veteran";
    expect(review({ ...mixed, label }, [protectedNo, service("Active Reserve")]).proposed).toBe("Active Reserve");
    const protectedList = field(label, { kind: "select", options: [{ id: "yes", label: "I am a protected veteran" },
      { id: "no", label: protectedNo.answer }] });
    expect(review(protectedList, [protectedNo, service("Active Reserve")]).proposed).toBe(protectedNo.answer);
    expect(review(field(label, { kind: "combobox" }), [protectedNo]).write).toBeUndefined();
  });

  it.each([["Active reservist", "Active Reserve"], ["Inactive reservist", "Inactive Reserve"], ["Never served", "No military service"]])(
    "matches an explicitly saved %s to %s", (answer, expected) => {
      expect(review(mixed, [protectedNo, service(answer)])).toMatchObject({ status: "ready", proposed: expected, isUnsaved: true });
    },
  );

  it("answers from BenchQ's own Military service question, apart from Veteran status (2026-12-10)", () => {
    const keyedService = (answer: string) => ({ ...entry("What is your military service status?", answer), key: "military-service" });
    expect(review(mixed, [keyedService("Inactive Reserve")])).toMatchObject({ status: "ready", proposed: "Inactive Reserve", isUnsaved: true });
    const greenhouse = field("Veteran Status", { kind: "select", options: ["I am not a protected veteran",
      "I identify as one or more of the classifications of protected veteran", "I don't wish to answer"]
      .map((label, index) => ({ id: `g${index}`, label })) });
    // Never served is "not a protected veteran"; other service doesn't say, so the BDE answers it, told what to save.
    expect(review(greenhouse, [keyedService("No military service")]))
      .toMatchObject({ status: "ready", proposed: "I am not a protected veteran", isUnsaved: true });
    expect(review(greenhouse, [keyedService("Inactive Reserve")]))
      .toMatchObject({ status: "manual", isUnsaved: true, reason: expect.stringContaining("save Veteran status") });
    // The saved protected-veteran answer answers it.
    expect(review(greenhouse, [protectedNo, keyedService("Inactive Reserve")]).proposed).toBe("I am not a protected veteran");
    const worded = { ...greenhouse, label: "Protected Veteran Status" };
    expect(review(worded, [keyedService("No military service")]).proposed).toBe("I am not a protected veteran");
    expect(review(worded, [keyedService("Active Reserve")])).toMatchObject({ status: "manual", isUnsaved: true });
    expect(review(worded, [protectedNo, keyedService("Active Reserve")]).proposed).toBe("I am not a protected veteran");
  });

  it("answers a short Veteran Status Yes/No list only when both readings agree (2026-12-10)", () => {
    const asked = field("Veteran Status", { kind: "select", options: [...yesNo, { id: "o2", label: "I don't wish to answer" }] });
    const protectedYes = { ...protectedNo, answer: "I identify as one or more of the classifications of protected veteran" };
    expect(review(asked, [protectedNo, service("No military service")])).toMatchObject({ status: "ready", proposed: "No", isUnsaved: true });
    expect(review(asked, [protectedYes])).toMatchObject({ status: "ready", proposed: "Yes" });
    // Not protected, but served: "No" to one reading, "Yes" to the other.
    expect(review(asked, [protectedNo, service("Veteran")]).write).toBeUndefined();
    // Whether a candidate who isn't protected ever served isn't saved.
    expect(review(asked, [protectedNo]).write).toBeUndefined();
    expect(review(asked, [{ ...protectedNo, answer: "I don't wish to answer" }])).toMatchObject({ proposed: "I don't wish to answer" });
  });

  it("tries both saved answers on a short label's options and fills the one that names an option (2026-12-10)", () => {
    const combined = { ...mixed, label: "Veteran/Military Status" };
    expect(review(combined, [protectedNo, service("Never served")])).toMatchObject({ status: "ready", proposed: "No military service" });
    const protectedList = field("Veteran Status", { kind: "select", options: [{ id: "p0", label: "I am a protected veteran" },
      { id: "p1", label: protectedNo.answer }, { id: "p2", label: "No military service" }] });
    // Each answer names its own option: which the form means is the BDE's call.
    expect(review(protectedList, [protectedNo, service("Never served")])).toMatchObject({ status: "manual" });
    expect(review(protectedList, [protectedNo, service("Never served")]).write).toBeUndefined();
    expect(review(protectedList, [protectedNo])).toMatchObject({ status: "ready", proposed: protectedNo.answer });
  });

  it("answers a military Yes/No question from the saved military status (2026-12-10)", () => {
    const served = field("Have you served in the military?", { kind: "radio", options: yesNo });
    const veteran = field("Are you a veteran?", { kind: "radio", options: yesNo });
    expect(review(served, [service("No military service")])).toMatchObject({ status: "ready", proposed: "No" });
    expect(review(served, [service("Active Reserve")])).toMatchObject({ status: "ready", proposed: "Yes" });
    expect(review(veteran, [service("Retired military")])).toMatchObject({ status: "ready", proposed: "Yes" });
    expect(review(veteran, [service("No military service")])).toMatchObject({ status: "ready", proposed: "No" });
    // Serving now: not a veteran yet, and not "No" either.
    expect(review(veteran, [service("Active duty")]).write).toBeUndefined();
    // The protected-veteran answer never answers a military question.
    expect(review(served, [protectedNo]).write).toBeUndefined();
  });

  it("leaves generic reserve and conflicting explicit answers open", () => {
    expect(review(mixed, [service("Reservist")]).write).toBeUndefined();
    expect(review(mixed, [service("Never served"), entry(question, "Active Reserve")]).write).toBeUndefined();
  });
});

it("never answers a degree requirement from a saved answer: the Education records do (2026-12-10)", () => {
  const asked = "Do you have a Bachelor's degree in computer science or a quant educational field?";
  const choices = { kind: "select", options: yesNo } as const;
  const row = review(field(asked, choices), [entry(asked, "Yes")]);
  expect(row).toMatchObject({ status: "manual", resolution: "missing_answer" });
  expect(row.write).toBeUndefined();
});

describe("how an answer goes into a control", () => {
  it("replaces an existing value, showing both", () => {
    const row = review(field("Notice period", { current: "One month" }), [entry("Notice period", "Two weeks")]);
    expect(row).toMatchObject({ status: "ready", proposed: "Two weeks", field: { current: "One month" } });
  });

  it("has nothing to do when the field already holds the answer", () => {
    expect(review(field("Notice period", { current: "Two weeks " }), [entry("Notice period", "Two weeks")]).status).toBe("same");
  });

  it("fills a number field only with a number", () => {
    expect(review(field("Years of experience", { kind: "number" }), [entry("Years of experience", "8")]).status).toBe("ready");
    expect(review(field("Years of experience", { kind: "number" }), [entry("Years of experience", "About eight")]).status).toBe("manual");
  });

  it("writes a date the way the control takes it", () => {
    const bank = [entry("Start date", "12/01/2026")];
    expect(review(field("Start date"), bank).proposed).toBe("12/01/2026");
    expect(review(field("Start date", { kind: "date" }), bank).proposed).toBe("2026-12-01");
    expect(review(field("Start date", { kind: "date" }), [entry("Start date", "Soon")]).reason).toBe("This form wants a date.");
  });

  it("picks the option a select or radio means", () => {
    for (const kind of ["select", "radio"] as const) {
      const row = review(field("Sponsorship", { kind, options: yesNo }), [entry("Sponsorship", "No, thanks")]);
      expect(row).toMatchObject({ status: "ready", proposed: "No", write: { type: "option", optionId: "o1" } });
    }
  });

  it("recognises an option that's already chosen", () => {
    expect(review(field("Sponsorship", { kind: "radio", options: yesNo, current: "No" }), [entry("Sponsorship", "No")]).status).toBe("same");
  });

  it("shows the answer when it can't choose an option", () => {
    const row = review(field("Sponsorship", { kind: "select", options: yesNo }), [entry("Sponsorship", "It depends")]);
    expect(row).toMatchObject({ status: "manual", proposed: "It depends" });
  });

  it("checks or unchecks a single checkbox by the answer", () => {
    const question = "Willing to relocate";
    const on = review(field(question, { kind: "checkbox" }), [entry(question, "Yes")]);
    expect(on).toMatchObject({ status: "ready", proposed: "Checked", write: { type: "check", checked: true } });
    const off = review(field(question, { kind: "checkbox", current: "Checked" }), [entry(question, "No")]);
    expect(off).toMatchObject({ status: "ready", proposed: "Not checked", write: { type: "check", checked: false } });
    expect(review(field(question, { kind: "checkbox" }), [entry(question, "No")]).status).toBe("same");
    expect(review(field(question, { kind: "checkbox" }), [entry(question, "Sometimes")]).status).toBe("manual");
  });

  describe("a group of checkboxes", () => {
    const options = [{ id: "o0", label: "Email" }, { id: "o1", label: "Phone Call" }, { id: "o2", label: "Text Message" }];
    const group = (current = "") => field("How should we communicate with you?", { kind: "checkbox", options, current });
    const answer = (text: string) => [entry("How should we communicate with you?", text)];

    it("checks the one option it means", () => {
      expect(review(group(), answer("Email"))).toMatchObject({ status: "ready", proposed: "Email", write: { type: "check", checked: true, optionIds: ["o0"] } });
    });

    it.each(["Email, Text Message", "Email and Text Message", "Email; Text Message", "Email / Text Message"])("checks every option in %s", (text) => {
      expect(review(group(), answer(text))).toMatchObject({ proposed: "Email, Text Message", write: { optionIds: ["o0", "o2"] } });
    });

    it("leaves it all when one of them isn't an option", () => {
      expect(review(group(), answer("Email, Carrier Pigeon")).status).toBe("manual");
    });

    it("has nothing to do when they're already checked", () => {
      expect(review(group("Email, Text Message"), answer("Email and Text Message")).status).toBe("same");
    });
  });

  describe("a custom dropdown", () => {
    const dropdown = (label: string, current = "") => field(label, { kind: "combobox", current });

    it("leaves its option to fill time, when its options exist", () => {
      const row = review(dropdown("Do you need sponsorship?"), [entry("Do you need sponsorship?", "Yes")]);
      expect(row).toMatchObject({ status: "ready", proposed: "Yes", write: { type: "choice", value: "Yes" } });
    });

    it.each([
      ["Location (City)", "Dallas, Texas, United States", location],
      ["Country", "United States of America", entry("Country", "US")],
      ["Do you need sponsorship?", "No, I do not", entry("Do you need sponsorship?", "No")],
    ])("reads %s showing %s as already filled", (label, current, saved) => {
      expect(review(dropdown(label, current), [saved]).status).toBe("same");
    });

    it("offers to change a different choice", () => {
      expect(review(dropdown("Location (City)", "Austin, Texas, United States"), [location]).status).toBe("ready");
      expect(review(dropdown("Do you need sponsorship?", "Yes"), [entry("Do you need sponsorship?", "No")]).status).toBe("ready");
    });
  });
});

describe("row keys", () => {
  it("keeps a row's key through a rescan, and apart from its twin", () => {
    const fields = [field("Company", { id: "f0" }), field("Company", { id: "f1" })];
    const first = buildReview(fields, []).map(({ key }) => key);
    const again = buildReview([field("Company", { id: "f7" }), field("Company", { id: "f8" })], []).map(({ key }) => key);
    expect(new Set(first).size).toBe(2);
    expect(again).toEqual(first);
  });

  it("keeps the same question in two frames apart", () => {
    const fields = [field("Company", { frameId: 0 }), field("Company", { frameId: 7 })];
    expect(new Set(buildReview(fields, []).map(({ key }) => key)).size).toBe(2);
  });
});

describe("the sponsorship question", () => {
  const question = "Do you now, or will you in the future, require immigration sponsorship to work at Reddit?";
  const saved = (answer: string) => [entry("Will you now or in the future require sponsorship for employment visa status?", answer)];

  it("answers from the bank, whichever way it goes", () => {
    expect(review(field(question, { kind: "combobox" }), saved("Yes")))
      .toMatchObject({ status: "ready", proposed: "Yes", write: { type: "choice", value: "Yes" }, source: saved("Yes")[0] });
    expect(review(field(question, { kind: "select", options: yesNo }), saved("No")))
      .toMatchObject({ status: "ready", proposed: "No", write: { type: "option", optionId: "o1" } });
  });
});

describe("what stays out of the form saved with an application", () => {
  it.each([
    ["Social security number"], ["Passport number"], ["Date of birth"], ["Credit card number"], ["Bank account number"],
    ["Username"],
  ])("keeps out %s", (label) => {
    expect(review(field(label))).toMatchObject({ status: "blocked", isUnsaved: true });
  });

  it("keeps out a password, and anything on a sign-in form", () => {
    expect(review(field("Choose one", { kind: "password" })).isUnsaved).toBe(true);
    expect(review(field("Email", { inAccountForm: true })).isUnsaved).toBe(true);
  });

  it("keeps out EEO answers, filled or not", () => {
    expect(review(field("Gender"), [entry("Gender", "Female")])).toMatchObject({ status: "ready", isUnsaved: true });
    expect(review(field("Gender"))).toMatchObject({ status: "manual", isUnsaved: true });
    expect(review(field("Veteran status"))).toMatchObject({ isUnsaved: true });
  });

  it("keeps an upload, which is only its file name, and a consent, a form default now", () => {
    expect(review(field("Resume", { kind: "file" }))).toMatchObject({ status: "blocked", reason: "File upload" });
    expect(review(field("Resume", { kind: "file" })).isUnsaved).toBe(false);
    expect(review(field("I agree to the terms", { kind: "checkbox" })).isUnsaved).toBeFalsy();
  });

  it("keeps everything else", () => {
    expect(review(field("Notice period"), [entry("Notice period", "Two weeks")]).isUnsaved).toBeFalsy();
    expect(review(field("Why this company?")).isUnsaved).toBeFalsy();
  });
});

describe("the same answer again", () => {
  it("lists each saved answer once, by what it says", () => {
    const bank = [entry("ZIP code", "75001"), entry("Postcode", "75001."), entry("Zip", "75002")];
    expect(review(field("Postal code"), bank)).toMatchObject({ status: "manual", alternatives: ["75001", "75002"] });
  });

  it("leaves a repeat of an answered question, for another entry, to the BDE", () => {
    const bank = [entry("Phone", "+1 214 555 0167"), entry("Current employer", "Acme")];
    const labels = ["Phone", "Other phone", "Phone 2", "Current employer", "Previous employer", "Employer 2"];
    const rows = buildReview(labels.map((label, index) => field(label, { id: `f${index}` })), bank);
    expect(rows.map(({ status }) => status)).toEqual(["ready", "manual", "manual", "ready", "manual", "manual"]);
    expect(rows[1]).toMatchObject({ reason: "This asks the same thing again, for another entry, so it's yours to fill.", write: undefined });
  });

  it("still fills fields that ask different things with one answer", () => {
    const bank = [entry("Current location", "Dallas, TX")];
    const rows = buildReview([field("City", { id: "a" }), field("Current location", { id: "b" })], bank);
    expect(rows.map(({ status }) => status)).toEqual(["ready", "ready"]);
  });
});

describe("suggestions for a question nothing answers", () => {
  const radio: Partial<TabField> = { kind: "radio", options: yesNo };

  it("offers the candidate's own screening answers worded near enough, never to fill on their own", () => {
    const bank = [entry("Willing to work weekends?", "Yes"), entry("Do you own a car?", "No"), entry("Email", "a@example.test")];
    const row = review(field("Are you available to work on weekends?", radio), bank);
    expect(row).toMatchObject({ status: "manual", reason: "No answer in the bank." });
    expect(row.write).toBeUndefined();
    // An unrelated question isn't offered, however few others there are.
    expect(row.suggestions!.map(({ question }) => question)).toEqual(["Willing to work weekends?"]);
    expect(review(field("Can you support Saturday/Sunday shifts?", radio), bank).suggestions).toBeUndefined();
  });

  it("offers none for a plain field, or for a kind of question BenchQ knows", () => {
    const bank = [entry("Willing to work weekends?", "Yes")];
    expect(review(field("Middle name"), bank).suggestions).toBeUndefined();
    expect(review(field("Are you a protected veteran?", radio), bank).suggestions).toBeUndefined();
  });

  it("offers three at most, the closest wording first", () => {
    const bank = ["Do you smoke?", "Comfortable working on holidays?", "Can you work on bank holidays?", "Willing to work on public holidays?",
      "Happy to work public holidays?"].map((question) => entry(question, "Yes"));
    const offered = review(field("Are you available to work on public holidays?", radio), bank).suggestions!;
    expect(offered.map(({ question }) => question)).toEqual(["Willing to work on public holidays?", "Happy to work public holidays?",
      "Can you work on bank holidays?"]);
  });
});

describe("a school or job block that repeats (#132)", () => {
  const history = { education: [{ school: "Osmania University", degree: "MS" }, { school: "JNTU", degree: "BTech" }], work: [] };

  it("fills the n-th block from the résumé's n-th school, and leaves a block past the last one to the BDE", () => {
    const fields = ["School", "School", "School"].map((label, n) => field(label, { id: `f${n}` }));
    const rows = withHistory(buildReview(fields, [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" }]), history);
    expect(rows.map((row) => [row.status, row.proposed ?? null])).toEqual([["ready", "Osmania University"], ["ready", "JNTU"], ["manual", null]]);
  });

  it("gives a block's fields that block's record when an earlier block lacks one, and a year range its last year", () => {
    // CodeRabbit #129: the third school's degree was the second school's when the second block had no degree field.
    const three = { education: [{ school: "Osmania University", degree: "MS", graduation_date: "2015 – 2017" },
      { school: "JNTU", degree: "BTech", graduation_date: "2011 – 2015" }, { school: "IIT", degree: "PhD", graduation_date: "2018 – 2022" }], work: [] };
    const fields = ["School", "Degree", "School", "School", "Degree", "Graduation year"].map((label, n) => field(label, { id: `f${n}` }));
    const bank = [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" },
      { ...entry("What is your highest degree?", "MS"), key: "education-degree" }, { ...entry("What year did you graduate?", "2017"), key: "graduation-year" }];
    expect(withHistory(buildReview(fields, bank), three).map((row) => row.proposed ?? null))
      .toEqual(["Osmania University", "MS", "JNTU", "IIT", "PhD", "2022"]);
  });

  it("counts each question on a form that asks every school, then every degree (CodeRabbit #129)", () => {
    const fields = ["School", "School", "Degree", "Degree"].map((label, n) => field(label, { id: `g${n}` }));
    const bank = [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" },
      { ...entry("What is your highest degree?", "MS"), key: "education-degree" }];
    expect(withHistory(buildReview(fields, bank), history).map((row) => row.proposed ?? null))
      .toEqual(["Osmania University", "JNTU", "MS", "BTech"]);
  });

  it("never gives a reference's company, asked twice under References, the candidate's employers (PR 129 review)", () => {
    const work = { education: [], work: [{ company: "Acme", title: "Engineer" }, { company: "Globex", title: "Developer" }] };
    const references = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "References", className: "", dataAttrs: "" };
    const fields = [field("Company", { id: "r0", clues: references }), field("Company", { id: "r1", clues: references })];
    const rows = withHistory(buildReview(fields, [{ ...entry("Current company", "Acme"), key: "current-company" }]), work);
    expect(rows.map((row) => [row.status, row.reason, row.proposed ?? null])).toEqual([
      ["manual", "This section asks about someone else, so it's yours to fill.", null],
      ["manual", "This section asks about someone else, so it's yours to fill.", null],
    ]);
  });

  it("keeps the candidate's own Company answer when a reference's Company is on the form too (PR #140 review)", () => {
    const references = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "References", className: "", dataAttrs: "" };
    const fields = [field("Company", { id: "own" }), field("Company", { id: "ref", clues: references })];
    const rows = withHistory(buildReview(fields, [{ ...entry("Current company", "Acme"), key: "current-company" }]), { education: [], work: [] });
    expect(rows.map((row) => [row.status, row.proposed ?? null])).toEqual([["ready", "Acme"], ["manual", null]]);
    expect(rows[1]!.reason).toBe("This section asks about someone else, so it's yours to fill.");
  });

  it("gives a reference's Company no slot, so the candidate's own Company keeps their first employer (PR #140, second review)", () => {
    const references = { name: "", id: "", placeholder: "", ariaLabel: "", nearbyText: "", sectionHeading: "References", className: "", dataAttrs: "" };
    const work = { education: [], work: [{ company: "Acme", title: "Engineer" }, { company: "Globex", title: "Developer" }] };
    const fields = [field("Company", { id: "ref", clues: references }), field("Company", { id: "own" })];
    const rows = withHistory(buildReview(fields, [{ ...entry("Current company", "Acme"), key: "current-company" }]), work);
    expect(rows.map((row) => [row.status, row.proposed ?? null])).toEqual([["manual", null], ["ready", "Acme"]]);
  });

  it("starts from the school the first block already holds, and keeps a row the review held back for another reason", () => {
    const fields = [field("School", { id: "f0", current: "JNTU" }), field("School", { id: "f1" })];
    const bank = [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" }];
    const rows = withHistory(buildReview(fields, bank), history);
    expect(rows.map((row) => row.proposed ?? null)).toEqual(["JNTU", "Osmania University"]);
    const held = { ...rows[1]!, status: "blocked" as const, reason: "A reference's employer." };
    expect(withHistory([{ ...rows[0]!, status: "manual", reason: "This asks the same thing again, for another entry, so it's yours to fill." }, held], history)
      .map((row) => [row.status, row.proposed ?? null])).toEqual([["same", "JNTU"], ["blocked", "Osmania University"]]);
    expect(withHistory([rows[0]!, held], history)[1]).toEqual(held);
  });

  it("counts a block whose row the review held back, so the blocks after it keep their own records", () => {
    const fields = ["School", "School", "School"].map((label, n) => field(label, { id: `f${n}` }));
    const [first, second, third] = buildReview(fields, [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" }]);
    const held = { ...second!, status: "manual" as const, reason: "None of the options is the saved answer." };
    const three = { education: [...history.education, { school: "IIT Bombay", degree: "PhD" }], work: [] };
    const rows = withHistory([first!, held, third!], three);
    expect(rows[1]).toEqual(held);
    expect(rows[2]).toMatchObject({ status: "ready", proposed: "IIT Bombay" });
  });

  it("leaves a first-block answer from another entry to the BDE, so a block never mixes two schools", () => {
    // The page's first school picks the résumé's entry (JNTU, BTech); the bank's degree is another entry's (MS).
    const fields = [field("School", { id: "f0", current: "JNTU" }), field("Degree", { id: "f1" }), field("School", { id: "f2" })];
    const bank = [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" },
      { ...entry("What is your highest degree?", "MS"), key: "education-degree" }];
    const rows = withHistory(buildReview(fields, bank), history);
    expect(rows.map((row) => [row.status, row.proposed ?? null])).toEqual([["same", "JNTU"], ["manual", null], ["ready", "Osmania University"]]);
    expect(rows[1]!.reason).toBe("This block's other answers are from another entry on the résumé.");
  });

  it("keeps a first-block answer from the entry its block picked", () => {
    const fields = [field("School", { id: "f0", current: "JNTU" }), field("Degree", { id: "f1" }), field("School", { id: "f2" })];
    const bank = [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" },
      { ...entry("What is your highest degree?", "BTech"), key: "education-degree" }];
    expect(withHistory(buildReview(fields, bank), history)[1]).toMatchObject({ status: "ready", proposed: "BTech" });
  });

  it("leaves a form with one block as it was", () => {
    const rows = buildReview([field("School")], [{ ...entry("What school did you attend?", "Osmania University"), key: "education-school" }]);
    expect(withHistory(rows, history)).toEqual(rows);
  });
});

describe("self-identification stays out of the saved form (CodeRabbit #129)", () => {
  it("keeps pronouns out, like the EEO questions", () => {
    expect(review(field("Pronouns")).isUnsaved).toBe(true);
  });
});

describe("ATS identity fields", () => {
  const full = entry("Full name", "John Kiran Rao");
  it.each([["Middle Initial", "K"], ["Given name(s)", "John"], ["First and Last Name", "John Kiran Rao"], ["Preferred First Name", "John"]])("shapes %s", (label, answer) => {
    expect(review(field(label), [full]).proposed).toBe(answer);
  });
  it("scopes repeat protection to the owning form", () => {
    const rows = buildReview([field("First Name", { formId: "a" }), field("First Name", { formId: "b" })], [full]);
    expect(rows.map(row => row.status)).toEqual(["ready", "ready"]);
  });
});

it("fills a phone box that shows only its dial code, like ADP's Mobile Number", () => {
  expect(review(field("Mobile Number", { kind: "tel", current: "+1" }), [entry("Phone", "+1 704-555-0299")]).status).toBe("ready");
});

it("fills ADP's Mobile Number, whose name says login, and isn't taken for a sign-in field", () => {
  const row = review(field("Mobile Number", { kind: "tel", current: "+1", hints: "phone login_view_phone" }), [entry("Phone", "+1 704-555-0299")]);
  expect(row.status).toBe("ready");
  expect(review(field("", { hints: "login_username" }), [entry("Phone", "+1 704-555-0299")]).status).toBe("blocked");
});

describe("US locations", () => {
  const keyed = (key: string, question: string, answer: string): BankEntry => ({ id: `key:${key}`, question, answer, category: "OTHER", key });
  const profile = [keyed("address-city", "City", "Dallas"), keyed("address-region", "State", "Texas"),
    keyed("address-country", "Country", "United States"), keyed("benchq:location", "Where do you live?", "Dallas, Texas")];

  it("answers each way a form asks where the candidate lives", () => {
    expect(review(field("Which city do you live in?"), profile).proposed).toBe("Dallas");
    expect(review(field("Which state do you live in?"), profile).proposed).toBe("Texas");
    expect(review(field("Which country do you live in?"), profile).proposed).toBe("United States");
    expect(review(field("Current city"), profile).proposed).toBe("Dallas");
    expect(review(field("State of residence"), profile).proposed).toBe("Texas");
    expect(review(field("In which state do you currently reside?"), profile).proposed).toBe("Texas");
    expect(review(field("Where are you based?"), profile).proposed).toBe("Dallas, Texas");
    // Where they'd like to work is another question.
    expect(review(field("Preferred location"), profile).status).toBe("manual");
  });

  it("writes the state's code where the box takes two characters or asks for a code", () => {
    expect(review(field("State", { maxLength: 2 }), profile)).toMatchObject({ status: "ready", write: { value: "TX" } });
    expect(review(field("State code"), profile).proposed).toBe("TX");
    expect(review(field("State"), profile).proposed).toBe("Texas");
  });

  it("reads a saved location written without its commas", () => {
    const saved = [entry("Current location", "Dallas TX")];
    expect(review(field("City"), saved).proposed).toBe("Dallas");
    expect(review(field("State"), saved).proposed).toBe("TX");
    expect(review(field("Country"), saved).proposed).toBe("United States");
    expect(review(field("Location"), saved).proposed).toBe("Dallas, TX");
    expect(review(field("Zip code"), [entry("Current location", "Salt Lake City Utah 84101")]).proposed).toBe("84101");
  });

  it("knows the candidate lives in the US from the saved country alone", () => {
    const cityOnly = [keyed("address-city", "City", "Dallas"), keyed("address-country", "Country", "United States")];
    const question = field("Are you currently located in the United States?", { kind: "radio", options: yesNo });
    expect(review(question, cityOnly)).toMatchObject({ status: "ready", write: { optionId: "o0" } });
  });
});

it("gives a type-to-search City box the saved state, so it can pick among same-named cities (2026-12-11)", () => {
  const address = [{ ...entry("City", "Dallas"), key: "address-city" }, { ...entry("State", "TX"), key: "address-region" }];
  expect(review(field("City", { kind: "combobox" }), address).proposed).toBe("Dallas, TX");
  expect(review(field("City"), address).proposed).toBe("Dallas");
  expect(review(field("City", { kind: "combobox" }), address.slice(0, 1)).proposed).toBe("Dallas");
});

it("takes the expected salary over a salary range's ends for 'Expected salary' (2026-12-11)", () => {
  // Through the converter, which names the range's ends "Expected salary from" and "to".
  const pay = answersFromResume([
    { key: "salary-expectation", question: "What is your expected annual salary?", answer: 100000, kind: "number" },
    { key: "salary-range-min", question: "What is the lowest annual salary you would accept?", answer: 90000, kind: "number",
      also: ["Expected salary from"] },
    { key: "salary-range-max", question: "What is the highest annual salary you are looking for?", answer: 110000, kind: "number",
      also: ["Expected salary to"] },
  ]);
  expect(review(field("Expected salary"), pay).proposed).toBe("100000");
  expect(review(field("Salary expectations"), pay).proposed).toBe("100000");
  expect(review(field("Expected salary"), pay.filter((one) => one.key !== "salary-expectation")).status).toBe("manual");
  expect(review(field("Expected salary from"), pay).proposed).toBe("90000");
});

it("reads 'Notice period / availability' as the notice period (2026-12-11)", () => {
  const notice = [{ ...entry("What is your notice period in days?", "7 days"), key: "notice-period-days" }];
  expect(review(field("Notice period / availability"), notice).proposed).toBe("7 days");
  expect(review(field("Availability / notice period"), notice).proposed).toBe("7 days");
  expect(review(field("Shift availability"), notice).status).toBe("manual");
});
