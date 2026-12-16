import { describe, expect, it } from "vitest";
import { locationOption, locationSearch, optionFor, pickOneReason, polarity, US_STATES, withStateComma } from "./options";

it("chooses the first equivalent city option while leaving genuinely different places unresolved", () => {
  const a = { id: "abbreviated", label: "Dallas, TX, USA" };
  const b = { id: "full", label: "Dallas, Texas, United States" };
  expect(locationOption("Dallas", [a, b]).id).toBe(a.id);
  expect(locationOption("Dallas", [b, a]).id).toBe(b.id);
  expect(locationOption("Dallas", [a, b, { id: "other", label: "Dallas, Oregon, US" }]).id).toBeNull();
  expect(locationOption("Dallas, Texas", [{ id: "weak", label: "Dallas" }, b, a]).id).toBe(b.id);
});

it("matches abbreviated regions and uniquely named cities without choosing between distinct cities", () => {
  const places = [{ id: "tx", label: "Dallas, Texas, United States" }, { id: "or", label: "Dallas, OR, USA" }];
  expect(locationOption("Dallas, TX", places).id).toBe("tx");
  expect(locationOption("Dallas", places).reason).toContain("More than one");
  expect(locationOption("Dallas", places.slice(0, 1)).id).toBe("tx");
  expect(locationOption("Dallas, CA", places).id).toBeNull();
  expect(locationOption("Dallas, TX", [{ id: "city", label: "Dallas" }]).id).toBe("city");
  expect(locationOption("Toronto ON", [{ id: "on", label: "Toronto, Ontario, Canada" }]).id).toBe("on");
  expect(optionFor("TS", [{ id: "ts", label: "Telangana" }])).toBe("ts");
});
import type { FieldOption } from "./types";

const options = (...labels: string[]): FieldOption[] => labels.map((label, index) => ({ id: `o${index}`, label }));

it("chooses the first identical city-only option but leaves different places ambiguous", () => {
  expect(locationOption("Dallas", options("Dallas", "Dallas")).id).toBe("o0");
  expect(locationOption("Dallas, TX", options("Dallas", "Dallas")).id).toBe("o0");
  expect(locationOption("Dallas", options("Dallas, TX", "Dallas, OR")).id).toBeNull();
});

it("picks the first Baltimore option with the saved state, including equivalent abbreviations", () => {
  const places = options("Baltimore, Ohio, United States", "Baltimore, MD, USA", "Baltimore, Maryland", "Baltimore, Maryland, United States");
  expect(locationOption("Baltimore,Maryland", places).id).toBe("o1");
  expect(locationOption("Baltimore, Maryland, US", places).id).toBe("o1");
  expect(locationOption("Baltimore", places).id).toBeNull();
  expect(locationOption("Baltimore, Maryland", options("Baltimore, Maryland, USA", "Baltimore, Maryland, Canada")).id).toBeNull();
});

it.each(Object.entries(US_STATES))("takes the first verified city match for %s (%s)", (code, region) => {
  const other = code === "or" ? "IL" : "OR";
  expect(locationOption(`Springfield,${region}`, options(`Springfield, ${other}`, `Springfield, ${code.toUpperCase()}, USA`, `Springfield, ${region}`)).id).toBe("o1");
});

it.each([
  ["Seattle WA USA", "Seattle, Washington, United States", "Seattle"],
  ["Los Angeles (CA)", "Los Angeles, California, U.S.", "Los Angeles"],
  ["St. Louis – Missouri", "Saint Louis, MO", "St. Louis"],
  ["Miami, FL, 33101, USA", "Miami Florida", "Miami"],
  ["Boston MA 02108-1234", "Boston, Massachusetts", "Boston"],
  ["Washington District of Columbia", "Washington, DC, US", "Washington"],
])("matches %s and searches with its city", (saved, label, city) => {
  expect(locationOption(saved, options(label)).id).toBe("o0");
  expect(locationSearch(saved)).toBe(city);
});

describe("polarity", () => {
  it.each(["Yes", "yes", "Y", "true", "Yes.", "Yes, I am authorized", "Yes - on my H1B", "Yes (H1B)", "Yes I am", "I am authorized", "I do"])(
    "reads %s as yes", (text) => { expect(polarity(text)).toBe("yes"); });

  it.each(["No", "no", "N", "false", "No.", "No, thanks", "No, I will not", "I am not authorized", "I do not", "I don't", "I will not need it"])(
    "reads %s as no", (text) => { expect(polarity(text)).toBe("no"); });

  it.each(["N/A", "Not applicable", "No preference", "Yesterday", "Maybe", "Norway", "H1B", "Two weeks", "", "I don't wish to answer", "I do not want to answer", "Decline to self identify"])(
    "reads %s as neither", (text) => { expect(polarity(text)).toBeNull(); });
});

describe("optionFor", () => {
  it("matches a place whose country the list spells out, as Lever's location list does", () => {
    const lever = [{ id: "a", label: "Baltimore County, Maryland, United States" }, { id: "b", label: "Baltimore, Maryland, United States" },
      { id: "c", label: "Baltimore, Ohio, United States" }];
    expect(optionFor("Baltimore, MD, USA", lever)).toBe("b");
    expect(optionFor("Baltimore, MD", lever)).toBe("b");
    expect(optionFor("Atlanta, GA, USA", [{ id: "a", label: "Atlanta, Georgia, United States" }])).toBe("a");
    expect(optionFor("Hyderabad, India", [{ id: "a", label: "Hyderabad, Sindh, Pakistan" }, { id: "b", label: "Hyderabad, Telangana, India" }])).toBe("b");
    // A US state names the United States: never another country's Hyderabad.
    expect(optionFor("Hyderabad, India", [{ id: "a", label: "Hyderabad, Texas" }])).toBeNull();
  });

  it("reads a state code as the address's own country writes it, and IND as India", () => {
    const lookup = [{ id: "a", label: "Hyderabad, Sindh, Pakistan" }, { id: "b", label: "Hyderabad, Telangana, IND" },
      { id: "c", label: "Secunderabad, Telangana, IND" }];
    expect(optionFor("Hyderabad, TS, India", lookup)).toBe("b");
    expect(optionFor("Hyderabad, TG, India", lookup)).toBe("b");
    expect(optionFor("Bengaluru, KA, India", [{ id: "a", label: "Bengaluru, Karnataka, India" }])).toBe("a");
    expect(optionFor("Toronto, ON, Canada", [{ id: "a", label: "Toronto, Ontario, Canada" }, { id: "b", label: "Toronto, Ohio, United States" }])).toBe("a");
    // Without a country, a code that's no US state is still India's or Canada's.
    expect(optionFor("Hyderabad, TS", lookup)).toBe("b");
    // In the US, "OR" is Oregon as ever, never Odisha.
    const portland = [{ id: "a", label: "Portland, Maine, United States" }, { id: "b", label: "Portland, Oregon, United States" }];
    expect(optionFor("Portland, OR, USA", portland)).toBe("b");
  });

  it("takes the city alone when the state is written otherwise, only if one option in that country names it", () => {
    expect(optionFor("Hyderabad, Telangana, India", [{ id: "a", label: "Hyderabad, IND" }, { id: "b", label: "Hyderabad, Sindh, Pakistan" }])).toBe("a");
    // Two cities of that name in the country: the state has to tell them apart, so nothing is picked.
    expect(optionFor("Aurangabad, XX, India", [{ id: "a", label: "Aurangabad, Maharashtra, India" }, { id: "b", label: "Aurangabad, Bihar, India" }])).toBeNull();
    // Never a city in another country, or one whose country can't be read.
    expect(optionFor("Hyderabad, XX, India", [{ id: "a", label: "Hyderabad, Sindh, Pakistan" }, { id: "b", label: "Hyderabad, Somewhere" }])).toBeNull();
  });

  it("picks the option the answer names", () => {
    expect(optionFor("Two weeks", options("One week", "Two weeks"))).toBe("o1");
  });

  it("ignores case, punctuation and spacing", () => {
    expect(optionFor("Full-time", options("Part time", "Full time"))).toBe("o1");
    expect(optionFor("H-1B", options("OPT", "H1B"))).toBe("o1");
  });

  it("reads every spelling of the country the same way", () => {
    expect(optionFor("US", options("Canada", "United States of America"))).toBe("o1");
    expect(optionFor("United States", options("USA", "Mexico"))).toBe("o0");
  });

  it("reads a US state's code and name as the same answer", () => {
    expect(optionFor("TX", options("California", "Texas"))).toBe("o1");
    expect(optionFor("Texas", options("CA", "TX"))).toBe("o1");
  });

  it("maps a yes or no answer to the option that says the same", () => {
    expect(optionFor("Yes, I am authorized to work in the US", options("Yes", "No"))).toBe("o0");
    expect(optionFor("No", options("Yes, I need sponsorship", "No, I do not need sponsorship"))).toBe("o1");
  });

  it("won't guess between two options that say the same", () => {
    expect(optionFor("Yes", options("Yes, now", "Yes, later", "No"))).toBeNull();
    expect(optionFor("Same", options("Same", "same"))).toBeNull();
    expect(optionFor("h-1b", options("OPT", "H1B", "H 1B."))).toBeNull();
  });

  it("won't force a yes or no onto options that don't have one", () => {
    expect(optionFor("Yes", options("Red", "Blue"))).toBeNull();
  });

  it("knows answers that say the same thing in other words", () => {
    expect(optionFor("Green card holder", options("US Citizen", "Permanent Resident"))).toBe("o1");
    expect(optionFor("Female", options("Man", "Woman"))).toBe("o1");
    expect(optionFor("Male", options("Woman", "Man"))).toBe("o1");
    expect(optionFor("Black", options("White", "Black or African American"))).toBe("o1");
    expect(optionFor("Prefer not to say", options("Yes", "No", "I don't wish to answer"))).toBe("o2");
  });

  it("finds a number in a list of ranges", () => {
    const ranges = options("1-2 years", "3-5 years", "6-8 years", "9+");
    expect(optionFor("4", ranges)).toBe("o1");
    expect(optionFor("12", ranges)).toBe("o3");
    expect(optionFor("Plenty", ranges)).toBeNull();
  });

  it("takes the plain word over a qualified one", () => {
    expect(optionFor("Female", options("Cis-woman", "Woman", "Transgender woman"))).toBe("o1");
    expect(optionFor("Female", options("Cis-woman", "Transgender woman"))).toBeNull();
    expect(optionFor("Asian", options("West Asian", "Central Asian", "White"))).toBeNull();
    expect(optionFor("West Asian", options("Middle Eastern", "East Asian", "Central Asian"))).toBeNull();
    expect(optionFor("West Asian", options("Middle Eastern", "West Asian", "Central Asian"))).toBe("o1");
    expect(optionFor("Yes, I have a disability (or previously had a disability)", options("Yes, I have a disability", "No"))).toBeNull();
    expect(optionFor("I previously had a disability", options("I currently have a disability", "I had a disability in the past only"))).toBe("o1");
    expect(optionFor("I previously had a disability", options("Yes, I have a disability or previously had a disability", "No"))).toBe("o0");
    expect(optionFor("I have a disability or previously had a disability", options("I had a disability in the past only", "I currently have a disability"))).toBeNull();
    expect(optionFor("Male", options("Trans man", "Man, male or masculine"))).toBe("o1");
  });

  it("reads other ways of saying yes and no", () => {
    expect(optionFor("Yes", options("I am not a veteran", "I identify as a veteran", "I don't wish to answer"))).toBe("o1");
    expect(optionFor("No", options("Blindness", "None of these apply"))).toBe("o1");
  });

  it("doesn't take declining for a no", () => {
    expect(optionFor("No", options("I don't wish to answer", "I am not a protected veteran"))).toBe("o1");
    expect(optionFor("No", options("I do not want to answer", "No, I do not have a disability"))).toBe("o1");
  });

  it("picks a country from a list with dial codes", () => {
    const countries = options("Uruguay +598", "United States +1", "U.S. Virgin Islands +1340", "Canada +1");
    expect(optionFor("US", countries)).toBe("o1");
    expect(optionFor("Canada", countries)).toBe("o3");
  });

  it("uses the state to pick a city from a lookup", () => {
    const cities = options("Phoenix, Arizona, United States", "Phoenix, Oregon, United States");
    expect(optionFor("Phoenix, AZ", cities)).toBe("o0");
    expect(optionFor("Phoenix", cities)).toBeNull();
  });

  it("picks the city itself when a lookup lists places around it", () => {
    const cities = options("Dallas County, Texas, United States", "Dallas, Dallas County, Texas, United States", "Dallas, Texas, United States", "Dallas, Oregon, United States");
    expect(optionFor("Dallas, TX", cities)).toBe("o2");
  });

  it("leaves a lookup where nothing is the city itself", () => {
    expect(optionFor("Dallas, TX", options("Dallas County, Texas", "North Dallas, Texas"))).toBeNull();
  });

  it("picks a state however a list dresses it", () => {
    expect(optionFor("TX", options("(US) Alabama", "(US) Texas"))).toBe("o1");
  });

  it("matches an answer inside an option, or an option inside an answer", () => {
    expect(optionFor("H1B", options("H1B visa holder", "OPT"))).toBe("o0");
    expect(optionFor("I hold an H1B visa", options("H1B", "OPT"))).toBe("o0");
  });

  it("gives up when nothing fits", () => {
    expect(optionFor("Purple", options("Red", "Blue"))).toBeNull();
    expect(optionFor("Anything", [])).toBeNull();
  });
});

describe("a race a form splits into groups", () => {
  const split = options("Black or of African descent", "East Asian", "South Asian", "Southeast Asian", "White");

  it("fills the group the candidate saved", () => {
    expect(optionFor("South Asian", split)).toBe("o2");
  });

  it("won't narrow a broader answer down, because that would be a guess", () => {
    expect(optionFor("Asian", split)).toBeNull();
  });

  it("won't swap one group for another", () => {
    expect(optionFor("South Asian", options("East Asian", "Southeast Asian", "White"))).toBeNull();
  });

  it("fills the broader option when a form doesn't split it", () => {
    expect(optionFor("South Asian", options("Asian", "White"))).toBe("o0");
    expect(optionFor("Southeast Asian", options("White (Not Hispanic or Latino)", "Asian (Not Hispanic or Latino)"))).toBe("o1");
  });

  it("isn't fooled by words that only look alike", () => {
    expect(optionFor("Asian", options("Caucasian", "Black"))).toBeNull();
    expect(optionFor("Indian", options("American Indian or Alaska Native", "White"))).toBeNull();
  });
});

describe("pickOneReason", () => {
  it("names the options an answer fits", () => {
    expect(pickOneReason("Asian", options("East Asian", "South Asian", "Southeast Asian", "White")))
      .toBe("This answer fits East Asian, South Asian and Southeast Asian. Pick the right one yourself.");
  });

  it("says nothing when one option fits, or none, or too many to read", () => {
    expect(pickOneReason("Asian", options("Asian", "White"))).toBeNull();
    expect(pickOneReason("Purple", options("Red", "Blue"))).toBeNull();
    expect(pickOneReason("Engineer", options("A Engineer", "B Engineer", "C Engineer", "D Engineer", "E Engineer"))).toBeNull();
  });
});

describe("US places", () => {
  it("adds the comma a US state was written without", () => {
    expect(withStateComma("Dallas TX")).toBe("Dallas, TX");
    expect(withStateComma("Salt Lake City Utah 84101")).toBe("Salt Lake City, Utah 84101");
    expect(withStateComma("New York NY")).toBe("New York, NY");
    expect(withStateComma("Washington DC")).toBe("Washington, DC");
    expect(withStateComma("Dallas TX, USA")).toBe("Dallas, TX, USA");
    expect(withStateComma("1234 Elm St, Dallas TX 75201")).toBe("1234 Elm St, Dallas, TX 75201");
    // A state alone, a city that ends in no state, and a code in lower case (a word like "or") stay as they are.
    for (const place of ["West Virginia", "New York", "Kansas City", "Virginia Beach", "Dallas, TX", "Portland or"]) {
      expect(withStateComma(place)).toBe(place);
    }
  });

  it("picks the US state however the list writes it", () => {
    const coded = options("VA - Virginia", "WV - West Virginia", "TX - Texas");
    expect(optionFor("Virginia", coded)).toBe("o0");
    expect(optionFor("West Virginia", coded)).toBe("o1");
    expect(optionFor("VA", coded)).toBe("o0");
    expect(optionFor("Texas", options("Texas (TX)", "Utah (UT)"))).toBe("o0");
    expect(optionFor("TX", options("United States", "Texas, US", "Utah, US"))).toBe("o1");
    // Washington the state is never Washington DC.
    expect(optionFor("WA", options("DC - Washington DC", "WA - Washington"))).toBe("o1");
  });

  it("picks the country under any of its names", () => {
    expect(optionFor("United States", options("Canada", "US", "UK"))).toBe("o1");
    expect(optionFor("United States", options("Canada", "U.S.A."))).toBe("o1");
    expect(optionFor("USA", options("United States of America", "United States Minor Outlying Islands"))).toBe("o0");
  });

  it("finds a US city in a lookup however either side writes it", () => {
    expect(optionFor("Dallas, Texas", options("Dallas, GA, USA", "Dallas, TX, USA"))).toBe("o1");
    expect(optionFor("Dallas TX", options("Dallas, Georgia, United States", "Dallas County, Texas, United States", "Dallas, Texas, United States"))).toBe("o2");
    expect(optionFor("St. Louis, MO", options("St. Louis Park, Minnesota, United States", "Saint Louis, Missouri, United States"))).toBe("o1");
    expect(optionFor("Ft. Lauderdale, FL", options("Fort Lauderdale, Florida, United States"))).toBe("o0");
    expect(optionFor("Salt Lake City Utah", options("South Salt Lake, Utah, United States", "Salt Lake City, Utah, United States"))).toBe("o1");
    // A city's own words are never read as states: "La" isn't Louisiana, nor "De" Delaware.
    expect(optionFor("La Jolla, CA", options("La Jolla, California, United States"))).toBe("o0");
    expect(optionFor("De Pere, WI", options("De Pere, Wisconsin, United States"))).toBe("o0");
    // Without the state, two Dallases stay with the BDE.
    expect(optionFor("Dallas", options("Dallas, Texas, United States", "Dallas, Georgia, United States"))).toBeNull();
  });
});

describe("options worded as sentences (Robinhood's form, 2026-12-11)", () => {
  const worked = options("I currently work at Acme as a full-time employee or intern",
    "I have previously worked at Acme in a contractor role", "I have never worked at Acme");
  const service = options("I am on active duty", "I am part of the national guard or on reserve",
    "I have never served in the military", "I identify as a protected veteran", "I don't wish to answer");
  const disability = options("Yes, I have a disability", "No, I don't have a disability", "I don't wish to answer");

  it("reads 'I have never…' as a no", () => {
    expect(polarity("I have never worked at Acme")).toBe("no");
    expect(polarity("I've never served")).toBe("no");
    expect(optionFor("No", worked)).toBe("o2");
  });

  it("takes never served for no military service, and on active duty for active duty", () => {
    expect(optionFor("No military service", service)).toBe("o2");
    expect(optionFor("Active Duty", service)).toBe("o0");
  });

  it("takes a plain no for a saved no that covers the past too, never the other way", () => {
    expect(optionFor("No, I do not have a disability, or have a history/record of having a disability", disability)).toBe("o1");
    expect(optionFor("No, I do not have a disability", options("No, I do not have a disability and have not had one in the past"))).toBeNull();
  });
});

it("matches a notice period saved in days to the same length in weeks or months, never a near one (2026-12-11)", () => {
  const notice = options("Available immediately", "1 week", "2 weeks", "1 month", "2 months", "3 months or more");
  expect([optionFor("7 days", notice), optionFor("14 days", notice), optionFor("30 days", notice)]).toEqual(["o1", "o2", "o3"]);
  expect([optionFor("0 days", notice), optionFor("90 days", notice), optionFor("120 days", notice)]).toEqual(["o0", "o5", "o5"]);
  expect(optionFor("15 days", notice)).toBeNull();
});

it("takes 'None' for a real no in a list of what's held, never for 'No preference' (2026-12-11)", () => {
  const clearance = options("None", "Public Trust", "Secret", "Top Secret", "Other");
  expect([optionFor("No", clearance), optionFor("False", clearance)]).toEqual(["o0", "o0"]);
  expect([optionFor("Yes", clearance), optionFor("No preference", clearance)]).toEqual([null, null]);
  expect(optionFor("No", options("Yes", "No", "None"))).toBe("o1");
});
