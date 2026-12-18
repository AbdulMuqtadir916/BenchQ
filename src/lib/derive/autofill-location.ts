import type { AutofillChange, AutofillEntry } from "../schemas/resume-autofill";
import { editChange, resetChange } from "./autofill";
import { COUNTRIES } from "./autofill-fields";

export const LOCATION_KEYS = ["address-country", "address-region", "address-city"] as const;
export type LocationKey = typeof LOCATION_KEYS[number];
export type LocationDraft = Record<LocationKey, string>;
export type LocationEntries = Record<LocationKey, AutofillEntry>;

export const isLocationKey = (key?: string | null): key is LocationKey => LOCATION_KEYS.some(location => location === key);

export function locationEntries(entries: readonly AutofillEntry[]): LocationEntries | null {
  const country = entries.find(entry => entry.key === "address-country");
  const region = entries.find(entry => entry.key === "address-region");
  const city = entries.find(entry => entry.key === "address-city");
  if (!country || !region || !city) return null;
  return { "address-country": country, "address-region": region, "address-city": city };
}

export const locationDraft = (entries: LocationEntries): LocationDraft => ({
  "address-country": String(entries["address-country"].answer ?? ""),
  "address-region": String(entries["address-region"].answer ?? ""),
  "address-city": String(entries["address-city"].answer ?? ""),
});

const normalized = (text: string) => text.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const ALIASES: Record<string, string> = { usa: "US", america: "US", unitedstatesofamerica: "US", uk: "GB", greatbritain: "GB", uae: "AE" };
const REGION_NAMES: Record<string, Record<string, string>> = {
  CA: { ab: "Alberta", bc: "British Columbia", mb: "Manitoba", nb: "New Brunswick", nl: "Newfoundland and Labrador",
    ns: "Nova Scotia", nt: "Northwest Territories", nu: "Nunavut", on: "Ontario", pe: "Prince Edward Island",
    qc: "Quebec", sk: "Saskatchewan", yt: "Yukon" },
  IN: { ap: "Andhra Pradesh", dl: "Delhi", gj: "Gujarat", hr: "Haryana", ka: "Karnataka", kl: "Kerala",
    mh: "Maharashtra", mp: "Madhya Pradesh", pb: "Punjab", rj: "Rajasthan", tg: "Telangana", ts: "Telangana",
    tn: "Tamil Nadu", up: "Uttar Pradesh", wb: "West Bengal" },
};

export function countryCode(value: string) {
  const key = normalized(value);
  return ALIASES[key] ?? COUNTRIES.find(({ code, name }) => normalized(code) === key || normalized(name) === key)?.code;
}

export function updateLocation(draft: LocationDraft, key: LocationKey, value: string, places: Geography = {}): LocationDraft {
  if (draft[key] === value) return draft;
  const next = { ...draft, [key]: value };
  const previousCountry = countryCode(draft["address-country"]);
  const country = countryCode(next["address-country"]);
  const countryChanged = key === "address-country" && !sameCountry(draft, next);
  const previousRegion = subdivision(places, previousCountry, draft["address-region"]);
  if (countryChanged && previousRegion && country && places[country]
    && !subdivision(places, country, next["address-region"])) {
    next["address-region"] = "";
  }
  const regionChanged = key === "address-region" && !sameRegion(places, draft, next);
  if ((countryChanged || regionChanged) && country && places[country] && cityIsListed(places, draft)
    && (!next["address-region"] || subdivision(places, country, next["address-region"]))
    && !cityIsListed(places, next)) next["address-city"] = "";
  return next;
}

export type Geography = Record<string, { regions: Record<string, string>; cities: Record<string, string[]> }>;

function sameCountry(left: LocationDraft, right: LocationDraft) {
  return normalized(left["address-country"]) === normalized(right["address-country"])
    || Boolean(countryCode(left["address-country"]) && countryCode(left["address-country"]) === countryCode(right["address-country"]));
}

function subdivision(places: Geography, country: string | undefined, region: string) {
  if (!country || !region.trim()) return undefined;
  const raw = normalized(region);
  const name = normalized(REGION_NAMES[country]?.[raw] ?? region);
  return Object.entries(places[country]?.regions ?? {}).find(([code, label]) => normalized(code) === raw || normalized(label) === name)?.[0];
}

function sameRegion(places: Geography, left: LocationDraft, right: LocationDraft) {
  const country = countryCode(left["address-country"]);
  const region = subdivision(places, country, left["address-region"]);
  return normalized(left["address-region"]) === normalized(right["address-region"])
    || Boolean(region && region === subdivision(places, country, right["address-region"]));
}

function cityIsListed(places: Geography, draft: LocationDraft) {
  const name = normalized(draft["address-city"]);
  return Boolean(name && locationOptions(places, draft).cities.some(city => normalized(city) === name));
}

export function locationNeedsReview(original: LocationDraft, draft: LocationDraft, places: Geography) {
  const countryChanged = !sameCountry(original, draft);
  const regionChanged = !sameRegion(places, original, draft);
  return Boolean((countryChanged && draft["address-region"] && !subdivision(places, countryCode(draft["address-country"]), draft["address-region"]))
    || ((countryChanged || regionChanged) && draft["address-city"] && !cityIsListed(places, draft)));
}

export function locationOptions(places: Geography, draft: LocationDraft) {
  const code = countryCode(draft["address-country"]);
  const place = code ? places[code] : undefined;
  const selectedRegion = draft["address-region"];
  const regions = Object.entries(place?.regions ?? {});
  const region = subdivision(places, code, selectedRegion);
  const cities = selectedRegion ? (region ? place?.cities[region] ?? [] : []) : Object.values(place?.cities ?? {}).flat();
  return {
    regions: regions.map(([, label]) => label).sort((a, b) => a.localeCompare(b)),
    cities: [...new Set(cities)].sort((a, b) => a.localeCompare(b)),
  };
}

export function locationChange(entries: LocationEntries, draft: LocationDraft, onlyThis: boolean): { change: AutofillChange } | { error: string } {
  const old = locationDraft(entries);
  const change: AutofillChange = { edit: {}, built: {}, answered: {}, reset: [], add: {}, remove: [], onlyThis };
  for (const key of LOCATION_KEYS) {
    const entry = entries[key];
    const value = draft[key].trim();
    if (value === old[key]) continue;
    const built = entry.kind === "EDITED" ? entry.built : entry.answer;
    if (!value && built != null) {
      return { error: `Choose a compatible answer for “${entry.question}” before saving the location.` };
    }
    const part = value ? editChange(entry, value, onlyThis) : resetChange(entry, onlyThis);
    Object.assign(change.edit, part.edit);
    Object.assign(change.built, part.built);
    Object.assign(change.answered!, part.answered);
    change.reset.push(...part.reset);
  }
  return { change: guardLocationChange(change, LOCATION_KEYS.map(key => entries[key])) };
}

/** Supply dependency snapshots without adding writes or replacing a draft's older comparison values. */
export function guardLocationChange(change: AutofillChange, entries: readonly AutofillEntry[]): AutofillChange {
  if (![...Object.keys(change.edit), ...change.reset].some(isLocationKey)) return change;
  const built = { ...change.built };
  const answered = { ...change.answered };
  for (const entry of entries) {
    if (!isLocationKey(entry.key)) continue;
    const snapshot = editChange(entry, entry.answer, change.onlyThis);
    if (!(entry.key in built)) Object.assign(built, snapshot.built);
    if (!(entry.key in answered)) Object.assign(answered, snapshot.answered);
  }
  return { ...change, built, answered, locationGuard: true };
}
