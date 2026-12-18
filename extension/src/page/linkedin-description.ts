import { linesOf, UNRELATED } from "./job-details";

const DESCRIPTION = "#job-details, .jobs-description__content, [data-testid='job-description'], [itemprop~='description']";
const HEADING = "h1, h2, h3, h4, [role='heading']";
const ABOUT = /^about the job$/i;
const MORE = /^(?:(?:…|\.{3})\s*more|(?:see|show|read) more(?: (?:about )?the job description)?)$/i;
const NEXT_SECTION = /^(?:benefits found in job post|set alert for similar jobs|similar jobs|use ai to assess how you fit|job search smarter with premium|see how you compare to other applicants)\s*:?$/i;
const TRAILING_ELLIPSIS = /(?:…|\.{3})\s*$/;
const expanded = new WeakSet<HTMLElement>();

function linkedinId(url: string, base?: string) {
  try {
    const link = new URL(url, base);
    if (link.protocol !== "https:" || !/(?:^|\.)linkedin\.com$/i.test(link.hostname)) return null;
    const id = /^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/.exec(link.pathname)?.[1];
    const selected = link.searchParams.get("currentJobId");
    return id && (!selected || selected === id) ? id : null;
  } catch {
    return null;
  }
}

const words = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

/** The supplied fragment is detached. Removing interactive and unrelated elements never changes the preview. */
function textOf(container: Element) {
  container.querySelectorAll(`button, [role='button'], input, ${UNRELATED}`).forEach(el => el.remove());
  const lines = linesOf(container);
  const end = lines.findIndex(line => NEXT_SECTION.test(line) || MORE.test(line));
  return (end < 0 ? lines : lines.slice(0, end)).filter(line => !ABOUT.test(line)).join("\n").trim();
}

type PostingNode = { "@type"?: string | string[]; "@graph"?: unknown; url?: unknown; description?: unknown };

function structuredDescription(doc: Document, url: string, id: string) {
  const descriptions = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (value && typeof value === "object") {
      const item = value as PostingNode;
      if ([item["@type"]].flat().includes("JobPosting") && typeof item.url === "string"
        && linkedinId(item.url, url) === id && typeof item.description === "string") {
        const template = doc.createElement("template");
        template.innerHTML = item.description;
        const section = doc.createElement("div");
        section.append(template.content);
        const description = textOf(section);
        if (description.length >= 50 && !TRAILING_ELLIPSIS.test(description)) descriptions.add(description);
      }
      if (item["@graph"]) visit(item["@graph"]);
    }
  };
  for (const script of doc.querySelectorAll("script[type='application/ld+json']")) {
    try { visit(JSON.parse(script.textContent ?? "")); } catch { /* Optional publisher markup. */ }
  }
  return descriptions.size === 1 ? [...descriptions][0] : undefined;
}

function aboutDescription(doc: Document) {
  const headings = [...doc.querySelectorAll(HEADING)].filter(el => ABOUT.test(words(el.textContent)) && !el.closest(UNRELATED));
  if (headings.length !== 1) return null;
  const heading = headings[0]!;
  // LinkedIn can wrap the heading in a separate row. Climb only through wrappers that contain the heading alone.
  let headingRow = heading;
  while (headingRow.parentElement && words(headingRow.parentElement.textContent) === words(heading.textContent)) {
    headingRow = headingRow.parentElement;
  }
  if (!headingRow.parentElement || headingRow.parentElement.matches("main, [role='main'], body, html")) return null;
  const copy = doc.createElement("div");
  let more: HTMLElement | undefined;
  for (let sibling = headingRow.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
    const label = words(sibling.textContent);
    const sectionTitle = sibling.matches(HEADING) ? sibling : sibling.querySelector(HEADING);
    if (NEXT_SECTION.test(label) || (sectionTitle && NEXT_SECTION.test(words(sectionTitle.textContent)))) break;
    const controls = sibling.matches("button, [role='button']") ? [sibling] : [...sibling.querySelectorAll("button, [role='button']")];
    more = controls.find((el): el is HTMLElement => el instanceof HTMLElement && MORE.test(words(el.textContent))) ?? more;
    copy.append(sibling.cloneNode(true));
    if (more) break;
  }
  const description = textOf(copy);
  return { description, more };
}

/** Reads only a verified LinkedIn listing's description. The Add Job reader has its own entry point. */
export function readLinkedInDescription(doc: Document, url = doc.URL): { url: string; description: string } | null {
  const id = linkedinId(url);
  if (!id) return null;
  const structured = structuredDescription(doc, url, id);
  const section = aboutDescription(doc);
  const marked = !section && [...doc.querySelectorAll(DESCRIPTION)].filter(el => !el.closest(UNRELATED));
  const visible = section?.description || (marked && marked.length === 1 ? textOf(marked[0]!.cloneNode(true) as Element) : "");
  const shortened = TRAILING_ELLIPSIS.test(visible);
  const complete = visible.length >= 50 && !shortened;
  const prefix = words(visible.replace(TRAILING_ELLIPSIS, "")).toLowerCase();
  const continuesTeaser = structured && words(structured).toLowerCase().startsWith(prefix) && words(structured).length > prefix.length;
  const verifiedStructured = !shortened || continuesTeaser ? structured : undefined;
  if (verifiedStructured || complete) {
    const description = verifiedStructured && (!complete || verifiedStructured.length >= visible.length) ? verifiedStructured : visible;
    return { url, description };
  }
  // A toggle by itself is often just a visual clamp. Expand only when the scoped text actually ends in an ellipsis.
  if (section?.more && shortened && !expanded.has(section.more) && !section.more.closest(UNRELATED)) {
    expanded.add(section.more);
    section.more.click();
  }
  return null;
}
