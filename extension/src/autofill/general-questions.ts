import { authorizedIn, sponsorshipIn } from "./authorization";
import { canonical } from "./text";
import type { BankEntry, TabField } from "./types";
import type { HistoryRecords } from "./resume-answers";
import type { SkillFact } from "./skills";
import { countryIn, isoDate } from "./derive";
import { US_STATES } from "./options";

export const namedRelocationAlternative = /^are you (?:currently )?based in (?:the )?([a-z][a-z .'-]{1,40}?) or (?:ready|willing|open|able) to (?:re ?locate|move)(?: (there|to (?:the )?\1))?$/;
export const namedHybridSchedule = /\brequires? (?:you )?to be in (?:the )?office ([1-7]) days? (?:a|per) week location ([a-z][a-z .'-]{1,40}) are you willing to (?:visit|attend)(?: the)? office on (?:a )?hybrid basis$/;

/** "work from our Berlin office", "working out of the NYC HQ": the place before "office" (2026-12-14). */
const OFFICE_AT = /\b(?:work(?:ing)?|be)(?: (?:hybrid|on ?site|in person|in office|full time|part time))? (?:from|in|at|out of) (?:our |the )?(?!(?:our|the|your|an?|one)\b)([a-z][a-z .'-]{1,30}?) (?:office|hq|headquarters|hub)\b/;

/** A company's name without its legal ending, to compare two names (2026-12-14). */
const companyCore = (name: string) => canonical(name)
  .replace(/\b(?:inc|llc|ltd|corp|corporation|co|company|limited|plc|gmbh|pvt|private|technologies|technology|solutions)\b/g, "").replace(/\s+/g, " ").trim();

/** Cities forms name, by country: enough to tell that a candidate elsewhere isn't based there (2026-12-13). */
export const CITY_COUNTRY: Record<string, string> = Object.fromEntries([
  ["India", "bangalore bengaluru hyderabad pune chennai mumbai delhi new delhi gurgaon gurugram noida kolkata ahmedabad kochi"],
  ["United Arab Emirates", "dubai abu dhabi sharjah"], ["Saudi Arabia", "riyadh jeddah dammam"], ["Qatar", "doha"],
  ["Bahrain", "manama"], ["Oman", "muscat"], ["Kuwait", "kuwait city"], ["United Kingdom", "london manchester edinburgh"],
  ["France", "paris lyon"], ["Germany", "berlin munich hamburg frankfurt"], ["Netherlands", "amsterdam rotterdam"],
  ["Spain", "madrid barcelona"], ["Ireland", "dublin"], ["Portugal", "lisbon"], ["Poland", "warsaw krakow"], ["Singapore", "singapore"],
].flatMap(([country, cities]) => (cities as string).split(/ (?=[a-z])/).reduce<string[]>((all, word) => {
  // Two-word cities ("abu dhabi", "new delhi", "kuwait city") are kept whole.
  const last = all.at(-1);
  return last && ["abu", "new", "kuwait"].includes(last) ? [...all.slice(0, -1), `${last} ${word}`] : [...all, word];
}, []).map((city) => [city, country as string])));

const sameCountry = (left: string, right: string) => canonical(countryIn(left) ?? left) === canonical(countryIn(right) ?? right);
const stateName = (place: string) => US_STATES[place] ?? (Object.values(US_STATES).includes(place) ? place : null);

/** Whether a place is one of the candidate's preferred locations: the same city ("Dallas" for "Dallas, TX"), or a city
 * in a preferred state ("Newark, NJ" for "New Jersey"). Never by a first word alone: "New York" isn't "New Orleans". */
/** US cities forms name without their state, by state: "our San Francisco office" is in California (2026-12-14). */
const US_CITY_STATE: Record<string, string> = Object.fromEntries(Object.entries({
  california: "san francisco|los angeles|san diego|san jose|oakland|palo alto|mountain view|menlo park|redwood city|san mateo|sunnyvale|santa clara|foster city|south san francisco|irvine|santa monica|hawthorne",
  washington: "seattle|bellevue|redmond", texas: "austin|dallas|houston|san antonio|plano|irving", massachusetts: "boston|cambridge",
  illinois: "chicago", colorado: "denver|boulder", georgia: "atlanta", florida: "miami|tampa|orlando", arizona: "phoenix|tempe|scottsdale",
  "new york": "new york|brooklyn", oregon: "portland", utah: "salt lake city|lehi", pennsylvania: "philadelphia|pittsburgh",
  "north carolina": "raleigh|charlotte|durham", tennessee: "nashville", minnesota: "minneapolis", michigan: "detroit", virginia: "arlington|reston",
  "district of columbia": "washington dc|washington d c",
}).flatMap(([state, cities]) => cities.split("|").map((city) => [city, state])));

/** What forms call a city for short (2026-12-14). */
const CITY_ALIASES: Record<string, string> = { nyc: "new york", "new york city": "new york", sf: "san francisco", dc: "washington" };
const placeName = (place: string) => { const name = canonical(place).replace(/^the /, ""); return CITY_ALIASES[name] ?? name; };

function inPreferred(place: string, items: readonly string[]): boolean {
  const wanted = placeName(place);
  const wantedState = stateName(wanted) ?? stateAtEnd(wanted);
  return items.some((item) => {
    const whole = canonical(item);
    const state = stateName(whole);
    if (state) return wantedState === state;
    const city = canonical(item.split(",")[0] ?? item);
    return Boolean(city) && (wanted === city || wanted.startsWith(`${city} `));
  });
}

/** Two-letter state codes that are also words, so "… in" or "… or" never reads as Indiana or Oregon. */
const WORD_CODES = new Set(["in", "or", "me", "hi", "ok", "oh", "de", "id"]);
/** The US state a place ends with, after at least one word of its own: "tempe arizona", "austin tx". */
function stateAtEnd(place: string): string | null {
  const words = place.split(" ");
  for (let count = Math.min(3, words.length - 1); count >= 1; count -= 1) {
    const tail = words.slice(-count).join(" ");
    if (count === 1 && WORD_CODES.has(tail)) continue;
    const state = stateName(tail);
    if (state) return state;
  }
  return null;
}

/** "Are you based in <place>?" from the saved address: Yes when it's the saved city, state or country; No when it's a
 * country, a US state or a known city elsewhere; else nothing (the BDE or AI decides). */
function placeAnswer(place: string, saved: (key: string) => string | undefined): "Yes" | "No" | null {
  const wanted = placeName(place);
  const [city, region, country] = ["address-city", "address-region", "address-country"].map((key) => canonical(saved(key) ?? ""));
  if (!city && !region && !country) return null;
  if (city && (wanted === city || wanted.startsWith(`${city} `))) return "Yes";
  const state = stateName(wanted);
  if (state) return region ? (stateName(region) === state ? "Yes" : "No") : null;
  // A city in a US state ("Tempe, Arizona") is somewhere else when the state isn't the candidate's; in their state, only
  // the BDE knows. It once counted as the whole US and answered Yes for anyone there (2026-12-14).
  const inState = stateAtEnd(wanted) ?? (US_CITY_STATE[wanted] ? stateName(US_CITY_STATE[wanted]!) : null);
  if (inState) return region ? (stateName(region) === inState ? null : "No") : null;
  const named = CITY_COUNTRY[wanted] ?? countryIn(place);
  if (named && country) return sameCountry(named, country) ? (CITY_COUNTRY[wanted] ? null : "Yes") : "No";
  return null;
}

/** Language names, so "Can you work in a fast-paced team?" is never read as a language question. */
const LANGUAGES = new Set(("english hindi telugu tamil kannada marathi bengali gujarati punjabi urdu malayalam odia spanish french german " +
  "dutch portuguese italian arabic mandarin chinese cantonese japanese korean russian polish swedish norwegian danish finnish turkish " +
  "hebrew greek czech hungarian romanian ukrainian vietnamese thai indonesian malay tagalog filipino swahili farsi persian").split(" "));

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** The candidate's earliest start, as a UTC time: the saved date while it's ahead, else today plus the notice period. */
function earliestStart(saved: (key: string) => string | undefined, now = new Date()): number | null {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const start = isoDate(saved("start-date") ?? "");
  const notice = saved("notice-period-days")?.trim() ?? "";
  const days = /^immediate/i.test(notice) ? 0 : /^(\d+)/.exec(notice) ? Number(/^(\d+)/.exec(notice)![1]) : null;
  const fromStart = start ? Date.parse(start) : null;
  const earliest = fromStart !== null && fromStart >= today ? fromStart : days !== null ? today + days * 86_400_000 : fromStart;
  return earliest === null || !Number.isFinite(earliest) ? null : earliest;
}

/** "Would you be available to join in June?": the candidate's earliest start (the saved date, else today plus the
 * notice period) against that month's last day. */
function joinAnswer(month: string, year: string | undefined, saved: (key: string) => string | undefined, now = new Date()): "Yes" | "No" | null {
  const earliest = earliestStart(saved, now);
  if (earliest === null) return null;
  const index = MONTHS.indexOf(month);
  const asked = year ? Number(year) : index < now.getMonth() ? now.getFullYear() + 1 : now.getFullYear();
  return earliest <= Date.UTC(asked, index + 1, 0) ? "Yes" : "No";
}

/** Undefined means ordinary matching may continue. Null reserves this question for a scoped, explicit answer. */
export function generalAnswer(
  field: TabField,
  bank: BankEntry[],
  history: HistoryRecords | undefined,
  company: string | null | undefined,
  skills: SkillFact[],
): string | null | undefined {
  const label = canonical(field.label);
  const saved = (key: string) =>
    bank.find((entry) => entry.key === key)?.answer;
  const status = canonical(saved("work-auth-status") ?? "");
  // "Have you worked at <company>?": Yes when the résumé's work history names that company, so a saved general No
  // can't contradict the résumé; otherwise the saved answer decides (2026-12-13).
  if (/\b(?:worked|been employed|employed)\b.*\b(?:at|for|with|by)\b/.test(label)) {
    const named = (history?.work ?? []).some((record) => {
      const company = canonical(String(record.company ?? ""))
        .replace(/\b(?:inc|llc|ltd|corp|corporation|co|company|limited|plc|gmbh|pvt|private)\b/g, "").replace(/\s+/g, " ").trim();
      return company.length >= 3 && ` ${label} `.includes(` ${company} `);
    });
    if (named) return "Yes";
  }
  // "Can you work in Dutch to a professional level?": from the saved languages (2026-12-13).
  const askedLanguage = /^(?:can|are) you (?:able to )?(?:work|speak|communicate|write|read and write|converse) (?:fluently )?(?:in )?([a-z]+)\b/.exec(label)?.[1];
  const spoken = (bank.find((entry) => entry.key === "languages")?.items ?? []).map((item) => canonical(item));
  if (askedLanguage && LANGUAGES.has(askedLanguage) && spoken.length) return spoken.some((item) => item.split(" ")[0] === askedLanguage) ? "Yes" : "No";
  // "Do you hold a valid UAE Family Book?": only Emiratis do (2026-12-13).
  if (/\bfamily book\b/.test(label)) {
    const nationality = canonical(saved("nationality") ?? "");
    if (nationality) return /\b(?:emirati|uae|united arab emirates)\b/.test(nationality) ? undefined : "No";
  }
  // The question itself, after a statement before it ("Our team works in a hybrid model. Are you able to work from our
  // Berlin office…?"), 2026-12-14.
  // A sentence ends after a word, never inside "U.S." or "D.C.", and the next one starts with a capital.
  const question = canonical(field.label.split(/(?<=[A-Za-z]{2}[.!?])\s+(?=[A-Z"“(])/).filter((part) => part.trim().endsWith("?")).at(-1) ?? field.label);
  // "Are you currently an employee at Dataiku?": No when the saved current employer is another company (2026-12-14).
  const employer = (/^are you (?:currently |now )?(?:an? )?(?:current )?(?:employee|employed|working) (?:at|of|with|by|for) (?:the )?([a-z0-9][a-z0-9 &'-]{1,40}?)(?: or any [a-z0-9 &'-]+)?$/.exec(question)
    ?? /^do you (?:currently |now )?work (?:at|for) (?:the )?([a-z0-9][a-z0-9 &'-]{1,40}?)(?: or any [a-z0-9 &'-]+)?$/.exec(question))?.[1];
  const currentEmployer = companyCore(saved("current-company") ?? "");
  // "…employed by an agency?" names a kind of employer, not one: the BDE's.
  const kindOfEmployer = /^(?:a|an|any|another|the)\b|\b(?:agenc\w+|firms?|compan\w+|employers?|organi[sz]ations?|government|staffing|vendors?|clients?|contractors?|consultan\w+|competitors?|subsidiar\w+|affiliates?|startups?)\b/;
  if (employer && currentEmployer && companyCore(employer).length >= 2 && !kindOfEmployer.test(employer)) {
    const asked = companyCore(employer);
    if (!asked.startsWith(currentEmployer) && !currentEmployer.startsWith(asked)) return "No";
  }
  // "Have you held H-1B status … within the preceding 6 years?": Yes for a candidate on an H-1B now (2026-12-14).
  if (/^(?:have|did) you\b.*\bh 1 ?b (?:status|visa|petition)\b/.test(question) && /\bh 1 ?b\b/.test(status)) return "Yes";
  // "…involving Zscaler as a government employee or official?": never one, so No (2026-12-14). A family's is the BDE's.
  if (/\bas an? (?:government|public) (?:employee|official|servant|officer)\b/.test(label) && !/\b(?:family|relatives?|household|spouse|parents?|siblings?|children)\b/.test(label)
    && /^(?:no|false)$/.test(canonical(saved("government-work") ?? ""))) return "No";
  // "Do you currently work for or have you ever worked for a U.S. government entity?": No for a candidate who never
  // worked for one, whatever country it names (2026-12-14). Working with one as a client isn't asked.
  if (/\b(?:work(?:ed|ing)?|employed|employee) (?:for|by|at|of) (?:an? |any |the )?(?:[a-z]+ ){0,3}government\b/.test(question)
    && !/\b(?:family|relatives?|household|spouse|parents?|siblings?|children)\b/.test(label)
    && /^(?:no|false)$/.test(canonical(saved("government-work") ?? ""))) return "No";
  // "Start date month" | "Start date year": from the earliest start (2026-12-14).
  const startPart = /^(?:earliest |expected |desired |preferred |available |availability )?start(?:ing)? date (month|year)$/.exec(question)?.[1];
  if (startPart) {
    const earliest = earliestStart((key) => saved(key));
    if (earliest !== null) {
      const date = new Date(earliest);
      const month = MONTHS[date.getUTCMonth()]!;
      return startPart === "month" ? month[0]!.toUpperCase() + month.slice(1) : String(date.getUTCFullYear());
    }
  }
  // "What is your expected compensation range?" in a text box: the saved lowest and highest, in the saved currency
  // (2026-12-14). A month, an hour or another currency named stays with the BDE.
  if ((field.kind === "text" || field.kind === "textarea") && /\b(?:salary|compensation|pay|ctc) range\b/.test(question) && /\b(?:expect\w*|desired?|looking for|target)\b/.test(question)
    && !/\b(?:month\w*|hour\w*|per hour|inr|lakhs?|lpa|ctc|eur|euros?|gbp|aed|sar|cad|aud|sgd)\b/.test(question)) {
    const low = Number(saved("salary-range-min")), high = Number(saved("salary-range-max"));
    const currency = (saved("salary-currency") ?? "USD").trim().toUpperCase();
    const money = (amount: number) => amount.toLocaleString("en-US");
    if (low > 0 && high >= low) return currency === "USD" ? `$${money(low)} - $${money(high)}` : `${money(low)} - ${money(high)} ${currency}`;
  }
  // "What is your primary mailing address?" in a text box: the whole saved address (2026-12-14). "Home address" stays the
  // street, as before: forms that ask it ask the city and state apart.
  if ((field.kind === "text" || field.kind === "textarea") && /^(?:what is |(?:please )?(?:provide|enter|share|fill out) )?(?:your )?(?:primary |permanent |current )?(?:mailing|postal|residence) address$/.test(question)) {
    const street = (saved("address-line1") ?? "").trim();
    if (/\bresidence address$/.test(question) && street.split(",").length < 3
      && !["address-city", "address-country"].every(key => saved(key)?.trim())) return;
    const place = [saved("address-city"), [saved("address-region"), saved("address-postal")].filter(Boolean).join(" "), saved("address-country")]
      .map((part) => String(part ?? "").trim()).filter(Boolean);
    if (street && street.split(",").length >= 3) return street;
    if (street && place.length >= 2) return [street, street.includes(",") ? "" : (saved("address-line2") ?? "").trim(), ...place].filter(Boolean).join(", ");
  }
  // Working on site somewhere named ("from our Berlin office", "5 days on-site in Tempe, Arizona", "in the office at our
  // office in Amsterdam"): Yes where the candidate lives or wants to work, when they work on site; No somewhere else when
  // they won't relocate; else the BDE's (2026-12-14, the candidate's preferred locations first).
  // Preferred places come as one answer split by ";" ("Dallas, TX; New Jersey"): the bank keeps "Dallas, TX" whole and
  // gives no list (resume-answers' PLACE_LISTS, 2026-12-14).
  const preferredEntry = bank.find((entry) => entry.key === "preferred-locations");
  const preferred = preferredEntry?.items ?? (preferredEntry?.answer ?? "").split(";").map((place) => place.trim()).filter(Boolean);
  const wontMove = /^(?:no|false)$/.test(canonical(saved("relocation-willing") ?? ""));
  const hybrid = namedHybridSchedule.exec(label);
  if (hybrid) {
    const [, days, place] = hybrid;
    const settings = bank.find(entry => entry.key === "work-settings")?.items ?? [];
    const capacity = saved("office-days");
    if (capacity && Number(capacity) < Number(days)) return "No";
    const here = placeAnswer(place!, saved);
    if (here === "No" && wontMove && !inPreferred(place!, preferred)) return "No";
    if (capacity && Number(capacity) >= Number(days) && settings.some(setting => canonical(setting) === "hybrid")
      && (here === "Yes" || inPreferred(place!, preferred))) return "Yes";
    return null;
  }
  // A question that also asks where the candidate is now ("Are you located in the tri-state area and able to commute…")
  // never takes a preferred place for a Yes (2026-12-14).
  const asksWhereNow = /\b(?:located|based|live|living|reside|residing)\b/.test(question);
  const onSiteIn = (place: string): "Yes" | "No" | undefined => {
    const here = placeAnswer(place, (key) => saved(key));
    if (here === "Yes" || (!asksWhereNow && inPreferred(place, preferred))) return /^(?:yes|true)$/.test(canonical(saved("onsite-work") ?? "")) ? "Yes" : undefined;
    return here === "No" && wontMove ? "No" : undefined;
  };
  // "We ask our employees to work out of our San Francisco office 3 days a week. Are you able to accommodate that
  // schedule?": a question pointing back at the sentence before it takes the office named there (2026-12-14).
  if (/^(?:are you|would you be|will you be|can you|could you)\b.*\b(?:this|that|these|such)(?: (?:schedule|requirement|arrangement|policy|expectation|model|setup))?$/.test(question)
    && question !== label) {
    const before = OFFICE_AT.exec(label)?.[1];
    const answer = before ? onSiteIn(before) : undefined;
    if (answer) return answer;
  }
  // "Are you based in the UAE, if not, will you relocate to Dubai…?": Yes when they're there or want to go; No when
  // they're elsewhere and won't relocate (2026-12-14).
  const basedOrMove = /^are you (?:currently )?(?:based|located|living) in (?:the )?([a-z][a-z .'-]{1,30}?) if not (?:will|would|are|can) you (?:be (?:willing|open|able) to )?(?:re ?locate|move) to (?:the )?([a-z][a-z .'-]{1,30}?)(?: for .*)?$/.exec(question);
  if (basedOrMove) {
    const here = placeAnswer(basedOrMove[1]!, (key) => saved(key));
    if (here === "Yes" || placeAnswer(basedOrMove[2]!, (key) => saved(key)) === "Yes" || inPreferred(basedOrMove[2]!, preferred)) return "Yes";
    if (here === "No" && wontMove) return "No";
  }
  if (/^(?:are|can|could|would|will|do) you\b/.test(question) && /\b(?:work|working|be|based|commute|commuting)\b/.test(question)) {
    const office = OFFICE_AT.exec(question)?.[1]
      ?? /\boffice in (?:the )?([a-z][a-z .'-]{1,30}?)(?= (?:for|per|each|every|\d+|times?|days?|or|and|with)\b|$)/.exec(question)?.[1]
      ?? /\b(?:on ?site|in person) (?:in|at) (?:our |the )?([a-z][a-z .'-]{1,30}?)(?= (?:for|per|each|every|\d+|times?|days?|or|and|with)\b|$)/.exec(question)?.[1]
      // "Are you open to work from Noida?": a place named alone, as the whole end of the question.
      ?? /^are you (?:open|willing|able|ready|happy) to work (?:from|in|at) ([a-z][a-z .'-]{1,30}?)$/.exec(question)?.[1]
      // "…able to commute into the NYC office 2x a week?"
      ?? /\bcommut\w* (?:in)?to (?:the |our )?(?!(?:our|the|your|an?|one)\b)([a-z][a-z .'-]{1,30}?) (?:office|hq|headquarters|campus|hub)\b/.exec(question)?.[1];
    const answer = office ? onSiteIn(office) : undefined;
    if (answer) return answer;
  }
  // "Do you live within 80 km of our London office?": No only for an office in another country; Yes in their own city.
  const near = /^do you (?:currently )?live within \d+ ?(?:km|kms|kilometers|kilometres|miles?|mi)\b[^?]*?\b(?:of|from) (?:the |our )?([a-z][a-z .'-]{1,40}?) office\b/.exec(label)?.[1];
  if (near) {
    const words = near.split(" ");
    for (const count of [1, 2]) {
      const place = words.slice(-count).join(" ");
      if (placeAnswer(place, (key) => saved(key)) === "Yes") return "Yes";
      const where = CITY_COUNTRY[place] ?? countryIn(place);
      const home = saved("address-country");
      if (where && home && !sameCountry(where, home)) return "No";
    }
  }
  // "Are you currently enrolled at a university?": No when the saved graduation year has passed (2026-12-13).
  if (/^are you (?:currently )?(?:enrolled|studying|a (?:current )?student)\b/.test(label)) {
    const year = Number(/\b(?:19|20)\d{2}\b/.exec(String(saved("graduation-year") ?? ""))?.[0] ?? NaN);
    if (year > 1950 && year < new Date().getFullYear()) return "No";
  }
  // Where the candidate is, wants to go, and when they can start, from saved facts (2026-12-13).
  const either = namedRelocationAlternative.exec(label);
  const based = either ? null : /^(?:are you )?(?:currently )?(?:based|located|living|residing|resident|an? (?:current )?resident) (?:in|out of|at|of) (?:the )?((?:(?! or )[a-z .'-]){1,40}?)$/.exec(label);
  if (based?.[1]) return placeAnswer(based[1], (key) => saved(key)) ?? undefined;
  // "If not currently in the Bay Area, are you willing to relocate near our Foster City, CA Office?" reads from its
  // question; near an office is the office's place (2026-12-14).
  const relocate = /^(?:are you )?(?:willing|open|ready|able|happy|prepared) to (?:re ?locate|move) to (?:the )?([a-z][a-z .'-]{1,40}?)$/.exec(label)
    ?? /^(?:are you )?(?:willing|open|ready|able|happy|prepared) to (?:re ?locate|move) (?:to|near|closer to) (?:our |the )?(?!(?:our|the|your|an?|one)\b)([a-z][a-z .'-]{1,40}?)(?: (?:office|hq|headquarters|campus|hub))?$/
      .exec(question.replace(/^if (?:not|you are not|you re not)\b.*?\b(?=(?:are|would|will|can|could) you\b)/, ""));
  if (either?.[1] || relocate?.[1]) {
    const place = (either?.[1] ?? relocate?.[1])!;
    if (placeAnswer(place, (key) => saved(key)) === "Yes") return "Yes";
    const destinations = bank.find(e => e.key === "relocation-cities");
    if (destinations && inPreferred(place, destinations.items ?? destinations.answer.split(";"))) return "Yes";
    // A preferred location is where they'd go even when they won't relocate in general (2026-12-14).
    if (inPreferred(place, preferred)) return "Yes";
    const willing = canonical(saved("relocation-willing") ?? "");
    if (/^(?:no|false)$/.test(willing)) return "No";
    if (either?.[2]) return null;
    return either && /^(?:yes|true)$/.test(willing) ? "Yes" : undefined;
  }
  const join = /^(?:if (?:you are )?(?:successful|selected|hired) )?(?:would|will|are|can) you (?:be )?(?:available|able) to (?:join|start)(?: (?:in|by|from))? (january|february|march|april|may|june|july|august|september|october|november|december)(?: (\d{4}))?$/.exec(label);
  if (join?.[1]) return joinAnswer(join[1], join[2], (key) => saved(key)) ?? undefined;
  const credentials =
    /^(?:do you have|have you earned) (?:an? |the )?([^?!]+?) (?:certification|certificate)[?!.]*$/i.exec(
      field.label.trim(),
    );
  if (
    credentials?.[1] &&
    !/\b(?:valid|current|active|expired|equivalent|and|or)\b/i.test(
      credentials[1],
    )
  ) {
    const name = canonical(credentials[1]);
    const certificates =
      bank.find((entry) => entry.key === "certifications")?.items ?? [];
    return certificates.some(
      (certificate) =>
        canonical(certificate).replace(
          / (?:certification|certificate)$/,
          "",
        ) === name,
    )
      ? "Yes"
      : null;
  }
  const language =
    /^(?:do you speak|are you fluent in|are you proficient in) ([a-z]+(?: (?:and|or) [a-z]+)*)$/.exec(
      label,
    );
  if (language?.[1]) {
    const entries =
      bank.find((entry) => entry.key === "languages")?.items ?? [];
    const proficiency = label.startsWith("are you fluent")
      ? /^(?:fluent|native)$/
      : label.startsWith("are you proficient")
        ? /^(?:fluent|native|proficient)$/
        : null;
    const has = (wanted: string) =>
      entries.some((answer) => {
        const fact = /^([\p{L} -]+?)(?:\s*\(([^)]+)\))?$/u.exec(answer.trim());
        return (
          fact !== null &&
          canonical(fact[1] ?? "") === wanted &&
          (!proficiency || proficiency.test(canonical(fact[2] ?? "")))
        );
      });
    const wanted = language[1];
    const and = wanted.includes(" and ");
    const or = wanted.includes(" or ");
    if (and && or) return null;
    return (
      or ? wanted.split(" or ").some(has) : wanted.split(" and ").every(has)
    )
      ? "Yes"
      : null;
  }
  if (/\bveterans? preference\b/.test(label)) return null;
  if (
    /\b(arrests?|arrested|pending charges|probation|expunged|sealed|pleaded|pled|deferred adjudication|juvenile)\b/.test(
      label,
    )
  )
    return null;
  if (/\b(?:total compensation|total remuneration)\b/.test(label)) return null;
  if (
    /\bpublic trust\b/.test(canonical(saved("security-clearance") ?? "")) &&
    /\bclearance\b/.test(label)
  )
    return null;
  const travelThreshold =
    /^(?:are you willing|can you|are you able) to travel up to (\d{1,3})(?: percent)?$/.exec(
      label,
    );
  if (travelThreshold) {
    const max = /^(?:up to |yes,? )?(\d{1,3})\s*%$/i.exec(
      saved("willing-to-travel") ?? "",
    );
    const required = Number(travelThreshold[1]);
    return required <= 100 && max && Number(max[1]) <= 100
      ? Number(max[1]) >= required
        ? "Yes"
        : "No"
      : null;
  }
  if (/^are you a (?:lawful |legal )?permanent resident$/.test(label))
    return /^(?:green card(?: holder)?|permanent resident|gc)$/.test(status)
      ? "Yes"
      : null;
  if (/^are you (?:eligible|authorized) to work for any employer$/.test(label))
    return /^(?:us citizen|usc|green card(?: holder)?|permanent resident|gc)$/.test(
      status,
    )
      ? "Yes"
      : null;
  if (/^are you authorized to work without sponsorship$/.test(label)) {
    const auth = authorizedIn(saved("benchq:work-authorized") ?? "");
    const needs = sponsorshipIn(saved("visa-sponsorship") ?? "");
    return auth === true && needs === false
      ? "Yes"
      : auth === false
        ? "No"
        : null;
  }
  if (/^are you willing to work on a w 2 basis$/.test(label))
    return /\bw[- ]?2\b/i.test(saved("employment-types") ?? "") ? "Yes" : null;
  if (
    /^(?:what percentage of travel are you willing to undertake|how much can you travel)$/.test(
      label,
    )
  ) {
    const travel = saved("willing-to-travel")?.trim();
    return travel && /^\d{1,3}(?:\s*[-–]\s*\d{1,3})?\s*%$/.test(travel)
      ? travel
      : null;
  }
  if (
    /^(?:are you available to start immediately|can you start within two weeks)$/.test(
      label,
    )
  ) {
    const start = isoDate(saved("start-date") ?? "");
    const today = new Date();
    const midnight = Date.UTC(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
    );
    const notice = /^(\d+) days?$/.exec(saved("notice-period-days") ?? "")?.[1];
    const startDays = start ? (Date.parse(start) - midnight) / 86400000 : null;
    const noticeDays = notice
      ? Number(notice)
      : saved("notice-period-days") === "Immediately"
        ? 0
        : null;
    if (
      startDays !== null &&
      noticeDays !== null &&
      noticeDays > Math.max(startDays, 0)
    )
      return null;
    const days = startDays ?? noticeDays;
    return days == null
      ? null
      : days <= (label.endsWith("immediately") ? 0 : 14)
        ? "Yes"
        : "No";
  }
  // "What is your current employment status?": the list's employed option when the résumé shows a current job (2026-12-13).
  if (/^(?:what is )?(?:your )?(?:current )?employment status$/.test(label) && history?.work.some((record) => record.current === true)) {
    const employed = field.options.filter(({ label: option }) => /^(?:employed|currently employed|working)\b/.test(canonical(option)));
    return field.options.length ? (employed.length === 1 ? employed[0]!.label : undefined) : "Employed";
  }
  if (label === "are you currently employed")
    return history?.work.some((record) => record.current === true)
      ? "Yes"
      : null;
  if (
    /^have you (?:ever )?worked (?:for|at) (?:this company|us) before$/.test(
      label,
    )
  )
    return company &&
      history?.work.some(
        (record) =>
          typeof record.company === "string" &&
          canonical(record.company) === canonical(company),
      )
      ? "Yes"
      : null;
  if (label === "which technologies have you used") {
    if (field.kind !== "checkbox") return null;
    const matches = field.options.filter((opt) =>
      skills.some((s) =>
        [s.name, ...s.aliases].some(
          (n) => n.toLowerCase() === opt.label.trim().toLowerCase(),
        ),
      ),
    );
    return matches.length ? matches.map((opt) => opt.label).join(", ") : null;
  }
  if (
    /^(?:are you fluent in|can you read and write|are you bilingual|what is your sex|what time zone|is your clearance active|primary and secondary nationality|do you have a conflict of interest|were you referred by an employee)\b/.test(
      label,
    )
  )
    return null;
  return undefined;
}
