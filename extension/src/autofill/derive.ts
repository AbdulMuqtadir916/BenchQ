import type { EngineFieldType } from "../engine/field-types";
import { getCountries, parsePhoneNumberFromString } from "libphonenumber-js/max";
import { callingCodeIn, callingCodeOf, CANADA_REGIONS, countryNamed, INDIA_REGIONS, isCallingCode, isKnownRegion } from "./countries";
import { CHOICE_KINDS, minimumYears, yearsInALine } from "./match";
import { isUsState, usStateCode, withStateComma, withUsLocationSeparators } from "./options";
import { canonical, normalize } from "./text";
import type { BankEntry, ScannedField } from "./types";

/** Answers the bank holds inside other answers: the city, state, ZIP code, country or street of a saved address or
 * location, a location from an address, the first, middle, last or preferred name in a full name, the full name from its
 * parts, a phone number's calling code, and a start date from a notice period. */

type Derived = { answer: string; source?: BankEntry };
type Saved = (type: EngineFieldType) => BankEntry | undefined;
type Asked = Pick<ScannedField, "label" | "kind"> & {
  clues?: Pick<ScannedField["clues"], "placeholder" | "className">;
  maxLength?: number | null;
};

/** A number written as international: "+44 …", "0044 …", "(+91) …". */
const INTERNATIONAL = /^\(?\s*(?:\+|00)/;
/** Countries whose numbers keep a leading 0 with the calling code: Italy ("+39 06 6982 1234"), San Marino, the
 * Vatican and Côte d'Ivoire. Elsewhere a leading 0 is the trunk prefix, dialled only at home, and goes. */
const KEEPS_LEADING_ZERO = new Set(["39", "378", "379", "225"]);
/** How long a country's own numbers run, where it's past ten digits: Brazil's area code and mobile ("55 99999 1234", a
 * Porto Alegre number whose area code is also Brazil's calling code), China's mobiles, Italy's, Indonesia's and
 * Finland's longest, and Germany's and Austria's, which may run to 13 ("4921 12345678" is a German number, not +49).
 * Ten elsewhere. */
const LONGEST_NATIONAL: Record<string, number> = { "55": 11, "86": 11, "49": 13, "39": 11, "62": 12, "358": 12, "43": 13 };
const SLASH_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A US ZIP code, with or without its four extra digits, a six-digit PIN code or a Canadian postal code ("M5H 2N2"),
 * ending a part of an address. */
const POSTAL = /(?:^|\s)(\d{5}(?:-\d{4})?|\d{6}|[A-Za-z]\d[A-Za-z] ?\d[A-Za-z]\d|[A-Za-z]{1,2}\d[A-Za-z\d]? \d[A-Za-z]{2})$/;
const ONLY_WORDS = /^[a-z .]*$/i;
const UNIT_LABEL = /\b(apt|apartment|flat|unit|suite|floor|building|box)\b/i;
/** A note a saved location carries: "Dallas, TX (open to relocate)". */
const ASIDE = /\([^)]*\)/g;
/** Saved locations that aren't a place. */
const NOT_A_PLACE = /\b(remote|anywhere|any where|open to|relocat\w*|flexible|nationwide|multiple|various|any location|work from home|wfh)\b/i;
/** A form that asks for the whole international number in so many words. */
const WANTS_CODE = /\b(country code|with code|international|incl\w* (the )?(country )?code|e 164)\b/;
/** A label that asks for the number with its code in so many words, not without it (#148's review). */
export const asksForCode = (label: string) => {
  const asks = normalize(label);
  return WANTS_CODE.test(asks) && !WITHOUT.test(asks);
};
/** A WhatsApp number is the international one, though the form may not say so. */
const WHATSAPP = /\bwhatsapp\b/;
const WITHOUT = /\b(without|excluding|exclude)\b/;
/** A phone widget that reads the country from the number it's given: intl-tel-input, react-phone-number-input. */
const PHONE_WIDGET = /\b(?:iti__tel-input|PhoneInputInput|intl-tel-input)\b/;
/** A form asking for the street alone: "Address line 1", "Street address". */
const STREET_ONLY = /\b(line 1|line one|address 1|street)\b/;
/** A form asking for a profile's user name, not its address. */
const HANDLE = /\b(user ?name|handle|user id)\b/;
const PROFILE_URL = /^(https?:\/\/)?[\w.-]+\.[a-z]{2,}\/\S+$/i;
const IMMEDIATE = /^(immediate(ly)?|asap|right away|now|available now)\b/i;
const NOTICE = /\b(\d+|one|two|three|four|five|six|eight|ten|twelve|fifteen|thirty|sixty|ninety)\s*(day|week|month)s?\b/i;
const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, ten: 10, twelve: 12, fifteen: 15, thirty: 30, sixty: 60, ninety: 90,
};
const DAYS_IN: Record<string, number> = { day: 1, week: 7, month: 30 };

/** A part of a place without the postal code after it: "OH 43215" is "OH". */
const withoutPostal = (part: string) => part.replace(POSTAL, "").trim();

/** A place without its note, and with the comma a US state was written without: "Dallas TX" is "Dallas, TX". */
const withoutNotes = (text: string) => withStateComma(withUsLocationSeparators(text.trim().replace(/[\r\n;]+/g, ", "))
  .replace(ASIDE, " ").replace(/\s+/g, " ").trim());

function regionCountry(text: string, postal = ""): string | null {
  const region = canonical(text);
  const places = [
    isUsState(region) ? "United States" : null,
    Object.hasOwn(CANADA_REGIONS, region) || Object.values(CANADA_REGIONS).includes(region) ? "Canada" : null,
    Object.hasOwn(INDIA_REGIONS, region) || Object.values(INDIA_REGIONS).includes(region) ? "India" : null,
  ].filter(Boolean);
  if (places.length === 1) return places[0]!;
  const fromPostal = /^\d{5}(?:-\d{4})?$/.test(postal) ? "United States" : /^\d{6}$/.test(postal) ? "India" : null;
  return fromPostal && places.includes(fromPostal) ? fromPostal : null;
}

/** A place without its postal code, which has a field of its own, or a note: "Columbus, OH 43215" is "Columbus, OH". */
const placeWithoutPostal = (place: string) => withoutNotes(place).split(",").map((part) => withoutPostal(part.trim())).filter(Boolean).join(", ");

type Place = { city: string; region: string; country?: string };

/** The country the last part of a place names: "India", "USA". */
const countryEnding = (parts: string[]) => (parts.length > 0 ? countryNamed(parts.at(-1)!) : null);

/** A saved location read as a place: "Dallas, TX", "Dallas, Texas", "Hyderabad, Telangana" or "Hyderabad, Telangana,
 * India". A country after the city, like "Hyderabad, India", is no state; one part alone could be a city, a state or a
 * country, so it gives nothing; and "Remote" or "Anywhere in US" is no place. */
function placeOf(location: string): Place | null {
  const text = withoutNotes(location);
  if (!text || NOT_A_PLACE.test(text)) return null;
  const parts = text.split(",").map((part) => withoutPostal(part.trim())).filter(Boolean);
  const country = parts.length > 1 ? countryEnding(parts) : null;
  const [city, region = ""] = country ? parts.slice(0, -1) : parts;
  if (!city || (!region && !country)) return null;
  return { city, region, country: country ?? undefined };
}

type AddressParts = Place & { street: string; postal: string; country: string };

/** A whole saved address read from its end: "Flat 302, Sai Residency, Hyderabad, Telangana 500081, India" is its
 * country (when the last part names one), the postal code (in the state's part, the city's, or a part of its own), the
 * state, the city, then the street. Read only when its state is plain to see: a US state, an Indian state or a Canadian
 * province (`isKnownRegion`), or a part with the postal code. An address with no state, like "10 Downing St, Flat A,
 * London, UK", isn't split at all, so "Flat A" is never taken for its city nor cut from its street (#148's review).
 * Fewer parts than a street, a city and a state make no address to read: "Dallas, TX" is a location (`placeOf`). */
function addressParts(address: string): AddressParts | null {
  const parts = withoutNotes(address).split(",").map((part) => part.trim()).filter(Boolean);
  const country = parts.length > 1 ? countryNamed(withoutPostal(parts.at(-1)!)) ?? "" : "";
  if (country) parts.pop();
  const trailingPostal = parts.at(-1) ?? "";
  const ownPostal = parts.length > 2 && POSTAL.exec(trailingPostal)?.[1] === trailingPostal ? parts.pop()! : "";
  const locality = parts.at(-1) ?? "";
  const localityPostal = POSTAL.exec(locality)?.[1] ?? "";
  const localityWords = withoutPostal(locality);
  const combined = withStateComma(locality).split(",");
  if (combined.length === 1 && (country === "Canada" || country === "India" || ownPostal || localityPostal)) {
    const [, cityWithCode, code] = /^(\p{L}[\p{L} .'’-]+) ([A-Z]{2})$/u.exec(localityWords) ?? [];
    const regionCode = code?.toLowerCase();
    const regions = country === "India" ? INDIA_REGIONS : country === "Canada" ? CANADA_REGIONS : { ...INDIA_REGIONS, ...CANADA_REGIONS };
    if (cityWithCode && regionCode && Object.hasOwn(regions, regionCode)) combined.splice(0, 1, cityWithCode, [code, localityPostal].filter(Boolean).join(" "));
  }
  if (combined.length === 2 && parts.length > 1) parts.splice(parts.length - 1, 1, ...combined);
  // A UK address can name its city and postcode without a region. Require a postcode and an explicit country.
  if (country === "United Kingdom" && parts.length === 2 && (ownPostal || localityPostal) && /^\p{L}[\p{L} .'’-]*$/u.test(localityWords)) {
    return { street: parts.slice(0, -1).join(", "), city: localityWords, region: "", postal: ownPostal || localityPostal, country };
  }
  if (parts.length < 3) return null;
  const regionPart = parts.pop()!;
  const cityPart = parts.pop()!;
  const region = withoutPostal(regionPart);
  const city = withoutPostal(cityPart);
  // A city with digits in it is more of the street: the address doesn't say its city apart.
  if (!region || !city || /\d/.test(city)) return null;
  const postal = ownPostal || POSTAL.exec(regionPart)?.[1] || POSTAL.exec(cityPart)?.[1] || "";
  const isRegion = isUsState(canonical(region)) || isKnownRegion(region) || Boolean(ownPostal || POSTAL.test(regionPart));
  if (!isRegion) return null;
  return { street: parts.join(", "), city, region, postal, country: country || regionCountry(region, postal) || "" };
}

/** The country a saved location or address is in, as a form's country list names it: the country its last part names,
 * else "United States" for a US state. */
export function countryIn(text: string): string | null {
  const address = addressParts(text);
  if (address) return address.country || null;
  const parts = withoutNotes(text).split(",").map((part) => withoutPostal(part.trim())).filter(Boolean);
  const explicit = countryEnding(parts);
  if (explicit && !(parts.length > 1 && isKnownRegion(parts.at(-1)!))) return explicit;
  const place = placeOf(text);
  return place ? regionCountry(place.region, postalCodeIn(text) ?? "") : null;
}

/** The postal code an address or a location ends a part with: "OH 43215", "43215-1234", "Telangana 500081". Never from
 * the first part, where a street number like "12345 Main St" could pass for one, and only alone or after a state. */
function postalCodeIn(text: string): string | null {
  for (const part of withoutNotes(text).split(",").slice(1).map((piece) => piece.trim()).reverse()) {
    const found = POSTAL.exec(part);
    if (!found) continue;
    const prefix = part.slice(0, found.index);
    if (ONLY_WORDS.test(prefix) && !UNIT_LABEL.test(prefix)) return found[1]!;
  }
  return null;
}

/** What follows the first `count` digits of `text`: the separators or bracket after them go, and a "(0)" trunk prefix. */
function afterDigits(text: string, count: number): string {
  let at = 0;
  for (let seen = 0; at < text.length && seen < count; at += 1) {
    if (/\d/.test(text[at]!)) seen += 1;
  }
  return text.slice(at).replace(/^[\s).\-/]+/, "").replace(/^\(0\)\s*/, "").trim();
}

/** A phone number as résumés write it, in any country's way, split into its calling code and the number, which forms
 * often want apart: "+1 (214) 555-0167", "+447946095800", "0044 20 7946 0958", "(+91) 98765-43210", "+44 (0)20 7946
 * 0958". Only a number written with "+" or "00" says its code: digits alone can't, as "61912345678" is a Brasília mobile,
 * not an Australian number (#148's review). One written without is the number as it stands; `withHomeCode` reads the
 * candidate's own country's code at its start. Exported for its tests. */
export function splitPhone(phone: string): { dial: string; number: string } {
  const value = phone.trim();
  const international = INTERNATIONAL.exec(value);
  if (international) {
    const rest = value.slice(international[0].length);
    const code = callingCodeOf(rest.replace(/\D/g, ""));
    return code ? { dial: code, number: afterDigits(rest, code.length) } : { dial: "", number: value };
  }
  return { dial: "", number: value };
}

/** Whether a form wants the whole international number: by its words, or, in a box that takes text, by being a WhatsApp
 * number, by a placeholder that starts with "+", or by a phone widget that reads the country from the number. A box that
 * takes only a number wants the code only when it says so: such boxes are mostly a country's own ten digits. */
function wantsCode({ label, kind, clues }: Asked): boolean {
  const asks = normalize(label);
  if (WITHOUT.test(asks)) return false;
  if (WANTS_CODE.test(asks)) return true;
  return kind !== "number" && (WHATSAPP.test(asks) || (clues?.placeholder ?? "").trim().startsWith("+")
    || PHONE_WIDGET.test(clues?.className ?? ""));
}

/** Every way to write a saved phone number, in the order this field most likely takes them: with its "+" and code first
 * where the form wants the whole number, else the number without its code (the form asks the code apart, or it's the
 * form's own country's); digits alone first where the box takes only a number, as a number box drops a "+" or a space
 * and with it the whole value. A box with a length limit keeps only the ways that fit it, down to the number's own
 * digits: an Indian form's mobile box often takes ten. The first is what's written; the page tries the rest in turn
 * when the form refuses it, as some take only digits, with or without the code (#148). */
export function phoneWays(answer: string, asked: Asked): string[] {
  const { dial, number } = splitPhone(answer);
  const digits = number.replace(/\D/g, "");
  const whole = dial ? [`+${dial} ${number}`, `+${dial}${digits}`, `${dial}${digits}`] : [];
  const local = [number, digits];
  const limit = asked.maxLength ?? null;
  const fits = (way: string) => limit === null || way.length <= limit;
  // A label that asks for the code in so many words gets only the number with it: when none fits the box, the shortest
  // goes, for the box to say why it doesn't fit, and with no code to give, nothing (#148's review). A code the form only
  // seems to want (a WhatsApp number, a "+" placeholder, a phone widget) still falls back to the number without it.
  if (asksForCode(asked.label)) {
    const coded = asked.kind === "number" ? whole.slice(2) : whole;
    const fitting = coded.filter(fits);
    return fitting.length > 0 ? fitting : coded.slice(-1);
  }
  const wanted = wantsCode(asked);
  const ways = asked.kind === "number"
    ? (wanted && dial ? [`${dial}${digits}`, digits] : [digits, ...whole.slice(2)])
    : wanted ? (dial ? [...whole, ...local] : [answer.trim(), digits]) : [...local, ...whole];
  const unique = [...new Set(ways.filter(Boolean))];
  const fitting = unique.filter(fits);
  return fitting.length > 0 ? fitting : unique.slice(0, 1);
}

const phoneFor = (answer: string, asked: Asked) => phoneWays(answer, asked)[0] ?? answer;

/** A date as a date control takes it. */
export function isoDate(value: string): string | null {
  if (ISO_DATE.test(value)) return value;
  const [, month, day, year] = SLASH_DATE.exec(value) ?? [];
  return year ? `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}` : null;
}

/** The date `days` from today, the way US forms write it. */
function dateIn(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}/${date.getFullYear()}`;
}

const today = () => dateIn(0);

/** The days a notice period runs: "2 weeks" is 14, "Immediately" is none. */
export function noticeDays(notice: string): number | null {
  if (IMMEDIATE.test(notice.trim())) return 0;
  const [, count, unit] = NOTICE.exec(notice) ?? [];
  if (!count || !unit) return null;
  return (WORD_NUMBERS[count.toLowerCase()] ?? Number(count)) * DAYS_IN[unit.toLowerCase()]!;
}

/** The user name a profile's address ends with: "https://github.com/tarun" is "tarun". */
function profileHandle(url: string): string {
  try {
    const parts = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).pathname.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? url;
  } catch {
    return url;
  }
}

/** A bank answer as this field wants it: a phone number as `phoneFor` writes it, a location without its ZIP code or a
 * note (a city lookup wouldn't find it), the street alone where a form asks the street of a whole saved address, a
 * profile's user name where one is asked for, and a start date that hasn't passed. A date box can't take "Immediately",
 * so it takes today. */
export function shaped(type: EngineFieldType | null, answer: string, asked: Asked): string {
  const { label, kind } = asked;
  const asks = normalize(label);
  if (kind === "url" && /^(?:www\.)?(?:linkedin\.com\/in\/|github\.com\/)[\w%-]/i.test(answer.trim())) return "https://" + answer.trim();
  if (type === "notice-period" && kind === "number" && !/\b(weeks?|months?)\b/.test(asks)) {
    const days = noticeDays(answer);
    if (days !== null) return String(days);
  }
  if (type === "phone") return phoneFor(answer, asked);
  if (type === "middle-name" && /\bmiddle initial\b/.test(asks)) return Array.from(answer.trim())[0] ?? "";
  if (type === "city-state") {
    const place = placeWithoutPostal(answer);
    // "Location (City, Country)" in a text box: the country goes after the place when it isn't there (2026-12-14).
    const parts = place.split(",").map((part) => part.trim()).filter(Boolean);
    const country = (kind === "text" || kind === "textarea") && /\bcountry\b/.test(asks) && parts.length > 1 && !countryNamed(parts.at(-1)!)
      ? countryIn(place) : null;
    return country ? `${place}, ${country}` : place;
  }
  if (type === "address-region") return regionAsAsked(answer, asked);
  if (type === "address-line1" && STREET_ONLY.test(asks)) return addressParts(answer)?.street || answer;
  if (HANDLE.test(asks) && PROFILE_URL.test(answer.trim())) return profileHandle(answer.trim());
  if (type !== "start-date") return answer;
  // "Immediately" or "2 weeks notice" in a date box: the date it comes to.
  const notice = kind === "date" && !isoDate(answer.trim()) ? noticeDays(answer) : null;
  if (notice !== null) return dateIn(notice);
  const date = isoDate(answer);
  return date && date < isoDate(today())! ? today() : answer;
}

/** A US state as the box takes it: its two-letter code where the box is too short for the name or asks for a code ("State
 * code", a two-character box), else as saved. */
function regionAsAsked(answer: string, { label, maxLength }: Asked): string {
  const saved = answer.trim();
  const code = usStateCode(canonical(saved));
  if (!code) return answer;
  const wantsCode = /\b(code|abbreviation|abbrev|abbr)\b/.test(normalize(label))
    || (maxLength !== null && maxLength !== undefined && maxLength >= 2 && maxLength < saved.length);
  return wantsCode ? code.toUpperCase() : answer;
}

export function inTheUs(location: string): boolean {
  const [, region = "", country] = withoutNotes(location).split(",").map((part) => canonical(withoutPostal(part)));
  if (country) return country === "us";
  return region === "us" || isUsState(region);
}

/** The country a saved location or address is in, and its calling code: "Hyderabad, Telangana, India" is India, 91. */
function homeCountry(saved: Saved): { country: string; code: string; source: BankEntry } | null {
  for (const source of [saved("address-country"), saved("city-state"), saved("address-line1")]) {
    const country = source ? countryIn(source.answer) : null;
    const code = country ? callingCodeIn(country) : null;
    if (country && code && source) return { country, code, source };
  }
  return null;
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const dialingRegions = new Map(getCountries().map(region => {
  const name = regionNames.of(region) ?? region;
  return [normalize(countryNamed(name) ?? name), region] as const;
}));

function homeNumber(value: string, home: NonNullable<ReturnType<typeof homeCountry>>) {
  const region = dialingRegions.get(normalize(home.country));
  if (!region) return undefined;
  const number = parsePhoneNumberFromString(value, { defaultCountry: region, extract: false });
  return number?.country === region && number.isValid() ? number : undefined;
}

function separateCode(saved: Saved) {
  const source = saved("phone-country-code");
  const code = /^(?:\+|00)?(\d{1,3})$/.exec(source?.answer.trim() ?? "")?.[1];
  return source && code && isCallingCode(code) ? { code, source } : null;
}

/** A saved number read with the candidate's home country: digits that start with its calling code and run longer than a
 * country's own number (more than ten) are that code and the number, the "+" left out: "91 98765 43210" or
 * "919876543210" with an Indian address is "+91 98765 43210". Only then: without a home country to say so, digits keep
 * no code (#148's review). And where the field wants the whole number, one saved with no code gets the home country's:
 * "98765 43210" in a WhatsApp box is "+91 98765 43210". Its leading 0 goes, as the trunk prefix it is in most countries
 * ("07946 095800" in the UK is "+44 7946 095800"), but stays where it's part of the number: Italy's "06 6982 1234" is
 * "+39 06 6982 1234". Any other field gets the number as saved. */
export function withHomeCode(answer: string, asked: Asked, saved: Saved): string {
  const value = answer.trim();
  if (INTERNATIONAL.test(value)) return answer;
  const separate = separateCode(saved);
  if (separate) return wantsCode(asked) ? `+${separate.code} ${value}` : answer;
  const home = homeCountry(saved);
  if (!home) return answer;
  const number = homeNumber(value, home);
  if (!number) return answer;
  const digits = value.replace(/\D/g, "");
  // Longer than any of the country's own numbers, or it's one of them, its area code perhaps the calling code's digits.
  if (digits.length > (LONGEST_NATIONAL[home.code] ?? 10) && digits.startsWith(home.code)) {
    return `+${home.code} ${afterDigits(value, home.code.length)}`;
  }
  if (!wantsCode(asked)) return answer;
  return `+${home.code} ${KEEPS_LEADING_ZERO.has(home.code) ? value : value.replace(/^0/, "")}`;
}

/** A phone's calling code: the number's own, in any country's (`splitPhone`), else that of the country a saved location
 * or address is in, for a number saved without one (Q8): "Hyderabad, Telangana, India" is +91. +1 is shared, so it's
 * named for the country the candidate lives in when that's one of them ("Canada +1"). */
function phoneCountry(saved: Saved): Derived | null {
  const phone = saved("phone");
  const home = homeCountry(saved);
  const value = phone?.answer.trim() ?? "";
  if (INTERNATIONAL.test(value)) {
    const { dial } = splitPhone(value);
    return dial ? { answer: dial === "1" && home?.code === dial ? `${home.country} +1` : `+${dial}`, source: phone } : null;
  }
  const separate = separateCode(saved);
  if (separate) return { answer: `+${separate.code}`, source: separate.source };
  if (!home || !homeNumber(value, home)) return null;
  return { answer: home.code === "1" ? `${home.country} +1` : `+${home.code}`, source: home.source };
}

/** "Do you have at least 5 years of experience?", from the candidate's total. */
function minimumExperience(label: string, saved: Saved): Derived | null {
  return againstTotal(minimumYears(label), saved);
}

/** "Do you have 5+ years of experience in AWS?" Experience in a line of work is the BDE's to judge. But too few years in
 * total is too few in any line, so only that "No" is worked out, never a "Yes" (2026-12-11). */
export function shortOfYears({ label, kind }: Asked, saved: Saved): Derived | null {
  const derived = CHOICE_KINDS.has(kind) ? againstTotal(yearsInALine(label), saved) : null;
  return derived?.answer === "No" ? derived : null;
}

/** "Yes" or "No" as the candidate's total years compare with the years asked. */
function againstTotal(threshold: ReturnType<typeof minimumYears>, saved: Saved): Derived | null {
  const years = saved("years-experience");
  const total = years?.answer.trim() ?? "";
  const held = /^\d+(?:\.\d+)?(?:\s+years?)?$/i.test(total) ? Number.parseFloat(total) : NaN;
  if (!years || !Number.isFinite(held) || !threshold) return null;
  if (threshold.strict && held === threshold.years && years.mayBeRoundedDown) return null;
  const meetsThreshold = threshold.strict ? held > threshold.years : held >= threshold.years;
  return { answer: meetsThreshold ? "Yes" : "No", source: years };
}

/** A name's suffix, which goes with the last name: "King Jr.". Not "V": a name can end with an initial ("Ravi Kumar V"). */
const NAME_SUFFIX = /^(jr|sr|ii|iii|iv)\.?$/i;
/** A title before a name: "Dr. Meera Krishnan". */
const NAME_TITLE = /^(mr|mrs|ms|miss|mx|dr|prof|sir)\.?$/i;
/** Credentials after a name: "Meera Krishnan, PhD". */
const CREDENTIAL = /^(ph\.?\s?d|m\.?d|mba|msc|bsc|pmp|cpa|cfa|esq|dds|rn)\.?$/i;
/** Words that begin a last name of several: "van Beethoven", "de la Cruz", "bin Rashid". */
const NAME_PARTICLE = /^(de|del|della|da|das|dos|di|du|van|von|der|den|le|la|bin|binti|ibn|al|el)$/;

/** Where `part`'s words sit, in order, inside `words` (any case), at `from` or later and ending before `before`, else
 * -1: the first place that fits, though the same words come earlier too ("Lee Ann Lee Wong" with "Lee" saved as the
 * middle name, from 1, is 2: #148's review). */
function indexOfWords(words: string[], part: string[], from = 0, before = words.length): number {
  const [all, wanted] = [words.map((word) => word.toLowerCase()), part.map((word) => word.toLowerCase())];
  for (let at = from; at + wanted.length <= before; at += 1) {
    if (wanted.every((word, index) => all[at + index] === word)) return at;
  }
  return -1;
}

/** A name's words without a title before them: "Dr. Meera Krishnan" is "Meera Krishnan". */
const withoutTitle = (words: string[]) => {
  const at = words.findIndex((word) => !NAME_TITLE.test(word));
  return at < 0 ? [] : words.slice(at);
};
const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean);

/** A saved full name in the parts a form's First, Middle and Last name boxes take, however many words it has (Q6): the
 * first word and the last, the words between being the middle name, unless a saved middle name says where the first
 * name ends and the last begins ("Mohammed Arbazuddin Qureshi" with "Arbazuddin" saved). A last name keeps the particles
 * before it ("van Beethoven") and a suffix after it ("King Jr."); a title before the name and credentials after a comma
 * aren't the name ("Dr. Meera Krishnan, PhD"). With a comma, the last name comes first: "Krishnan, Meera Devi". One word
 * is a first name alone: a form's last name is then left to the BDE. */
function nameParts(saved: Saved): { first: string; middle: string; last: string; source: BankEntry } | null {
  const full = saved("full-name");
  if (!full) return null;
  const pieces = full.answer.split(",").map((part) => part.trim()).filter(Boolean);
  // After a comma: credentials go, a suffix joins the name ("Martin Luther King, Jr.").
  let suffix = "";
  while (pieces.length > 1 && wordsOf(pieces.at(-1)!).every((word) => CREDENTIAL.test(word) || NAME_SUFFIX.test(word))) {
    const suffixes = wordsOf(pieces.pop()!).filter((word) => NAME_SUFFIX.test(word));
    suffix = [...suffixes, suffix].filter(Boolean).join(" ");
  }
  if (pieces.length > 2 || pieces.length === 0) return null;
  if (pieces.length === 2) {
    const [last, rest] = [pieces[0]!, withoutTitle(wordsOf(pieces[1]!))];
    if (rest.length === 0) return null;
    return { first: rest[0]!, middle: rest.slice(1).join(" "), last: [last, suffix].filter(Boolean).join(" "), source: full };
  }
  const words = [...withoutTitle(wordsOf(pieces[0]!)), ...wordsOf(suffix)];
  if (words.length === 0) return null;
  if (words.length === 1) return { first: words[0]!, middle: "", last: "", source: full };
  const middle = wordsOf(saved("middle-name")?.answer ?? "");
  // Only where it leaves a first name before it and a last name after it.
  const at = middle.length > 0 ? indexOfWords(words, middle, 1, words.length - 1) : -1;
  if (at > 0) {
    return { first: words.slice(0, at).join(" "), middle: words.slice(at, at + middle.length).join(" "),
      last: words.slice(at + middle.length).join(" "), source: full };
  }
  let tail = words.length > 2 && NAME_SUFFIX.test(words.at(-1)!) ? 2 : 1;
  while (words.length - tail > 1 && NAME_PARTICLE.test(words[words.length - tail - 1]!)) tail += 1;
  return { first: words[0]!, middle: words.slice(1, -tail).join(" "), last: words.slice(-tail).join(" "), source: full };
}

/** A first or last name from a saved full name (`nameParts`), when it has one. */
function namePart(type: "first-name" | "last-name", saved: Saved): Derived | null {
  const parts = nameParts(saved);
  const answer = type === "first-name" ? parts?.first : parts?.last;
  return parts && answer ? { answer, source: parts.source } : null;
}

/** The middle name inside a saved full name of three words or more, when none is saved on its own (Q6). */
function middleName(saved: Saved): Derived | null {
  const parts = nameParts(saved);
  return parts?.middle ? { answer: parts.middle, source: parts.source } : null;
}

/** The whole name from its saved parts, when no whole name is saved: "Tarun" and "Bose" make "Tarun Bose". */
function fullName(saved: Saved): Derived | null {
  const first = saved("first-name");
  const last = saved("last-name");
  if (!first || !last) return null;
  const parts = [first, saved("middle-name"), last].map((part) => part?.answer.trim() ?? "").filter(Boolean);
  return { answer: parts.join(" "), source: first };
}

/** The ZIP or PIN code a saved street address or location ends with, when none is saved on its own. */
function postalCode(saved: Saved): Derived | null {
  for (const type of ["address-line1", "city-state"] as const) {
    const source = saved(type);
    if (!source) continue;
    const code = (type === "address-line1" ? addressParts(source.answer)?.postal : null) || postalCodeIn(source.answer);
    if (code) return { answer: code, source };
  }
  return null;
}

/** A saved start date that has passed, with a notice period saved: the date the notice comes to from today (2026-12-11). */
export function startAfterPassed(saved: Saved): Derived | null {
  const start = saved("start-date");
  const date = start ? isoDate(start.answer.trim()) : null;
  return date && date < isoDate(today())! ? startFromNotice(saved) : null;
}

/** A date box asking when the candidate can start, from their notice period: today plus the notice. */
function startFromNotice(saved: Saved): Derived | null {
  const notice = saved("notice-period");
  const days = noticeDays(notice?.answer ?? "");
  return notice && days !== null ? { answer: dateIn(days), source: notice } : null;
}

/** The city and state of the saved location, else of the saved address (`addressParts`). */
function placeIn(saved: Saved): { place: Place; source: BankEntry } | null {
  const location = saved("city-state");
  const fromLocation = location ? placeOf(location.answer) : null;
  if (fromLocation && location) return { place: fromLocation, source: location };
  const address = saved("address-line1");
  const fromAddress = address ? addressParts(address.answer) : null;
  return fromAddress && address ? { place: fromAddress, source: address } : null;
}

/** The country of the saved location, else of the saved address (`countryIn`), else the saved country itself. */
function countryOf(saved: Saved): { country: string; source: BankEntry } | null {
  const own = saved("address-country");
  const explicit = own ? countryNamed(own.answer.trim()) : null;
  if (explicit && own) return { country: explicit, source: own };
  for (const source of [saved("city-state"), saved("address-line1")]) {
    const country = source ? countryIn(source.answer) : null;
    if (country && source) return { country, source };
  }
  const region = saved("address-region");
  const country = region ? regionCountry(region.answer, saved("address-postal")?.answer) : null;
  return country && region ? { country, source: region } : null;
}

/** A label that asks for a whole preferred name: "Preferred full name", "Preferred first and last name". */
const WHOLE_NAME = /\b(full name|first and last)\b/;

/** A preferred name, when none is saved, in the shape the label asks for (#148's review): the whole name ("Preferred
 * full name"), saved or built from its parts; the last name ("Preferred last name"); else the first name, saved or in
 * the full name. */
function preferredName(label: string, saved: Saved): Derived | null {
  const asks = normalize(label);
  if (WHOLE_NAME.test(asks)) {
    const full = saved("full-name");
    return full ? { answer: full.answer.trim(), source: full } : fullName(saved);
  }
  const part = /\blast name\b/.test(asks) ? "last-name" : "first-name";
  const own = saved(part);
  return own ? { answer: own.answer.trim(), source: own } : namePart(part, saved);
}

export function derivedAnswer(type: EngineFieldType, { label, kind }: Asked, saved: Saved): Derived | null {
  const found = placeIn(saved);
  const fromPlace = (answer: string) => (found && answer ? { answer, source: found.source } : null);
  const country = countryOf(saved);
  switch (type) {
    case "first-name":
    case "last-name": return namePart(type, saved);
    case "middle-name": return middleName(saved);
    case "full-name": return fullName(saved);
    case "preferred-name": return preferredName(label, saved);
    // A city lookup lists every Springfield: the state is what picks one.
    case "address-city": return fromPlace(found && kind === "combobox" && found.place.region ? `${found.place.city}, ${found.place.region}` : found?.place.city ?? "");
    case "address-region": return fromPlace(found?.place.region ?? "");
    case "address-postal": return postalCode(saved);
    case "address-country": return country ? { answer: country.country, source: country.source } : null;
    // Where the candidate lives, from the saved address when no location is saved: "Hyderabad, Telangana".
    case "city-state": {
      const city = saved("address-city");
      if (city) return { answer: [city.answer, saved("address-region")?.answer, saved("address-country")?.answer].filter(Boolean).join(", "), source: city };
      return fromPlace(found ? [found.place.city, found.place.region || found.place.country].filter(Boolean).join(", ") : "");
    }
    // Only a yes: "Do you live and work in North America?" is the same question, and a Canadian's answer to it isn't no.
    case "lives-in-us": return country?.country === "United States" ? { answer: "Yes", source: country.source } : null;
    case "phone-country-code": return phoneCountry(saved);
    case "minimum-experience": return minimumExperience(label, saved);
    case "start-date": return kind === "date" ? startFromNotice(saved) : null;
    case "todays-date": return { answer: today() };
    default: return null;
  }
}
