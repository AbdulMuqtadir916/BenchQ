import { UNRELATED } from "./job-details";
import { collapse } from "./labels";

/**
 * Whether a page BenchQ has no rule for is still one job's page (2026-12-10): a site that states no JobPosting data
 * and whose link names no job BenchQ knows (Tanla's /job-info/ pages), read by what a job's page has: a description in
 * sections (responsibilities, requirements), facts (location, experience), a way to apply (a button, an upload for a
 * résumé) and the job's title as its heading. This only says whether a page is a job's page; what the job is (title,
 * company, description) stays `readJob`'s reading. Runs in the page.
 */

/** A section a job's description has: what the job is, what it asks, what it gives. */
const SECTION = new RegExp(String.raw`^(?:(?:the|your|our|key|main|primary|core|essential|job|role|position|minimum|basic|`
  + String.raw`preferred|desired|required|additional|technical|mandatory)\s+)*(?:`
  + [
    String.raw`responsibilit(?:y|ies)`, String.raw`duties(?:\s+and\s+responsibilities)?`, String.raw`requirements?`,
    String.raw`qualifications?`, String.raw`skills?(?:\s*(?:&|and)\s*(?:experience|qualifications?|abilities))?(?:\s+required)?`,
    String.raw`experience(?:\s+required)?`, String.raw`competenc(?:y|ies)`, String.raw`expectations`,
    String.raw`what\s+you(?:['’]ll|\s+will)\s+(?:do|bring|need|get|own|work\s+on|be\s+doing)`,
    String.raw`what\s+(?:will|would|do|should)\s+you\s+(?:do|bring|need|get|learn|own|achieve|be\s+doing|work\s+on)`,
    String.raw`what\s+you\s+(?:bring|need|have|offer)`, String.raw`who\s+we\s+are`, String.raw`the\s+(?:role|opportunity|team)`,
    String.raw`(?:your|the)\s+(?:mission|impact)`,
    String.raw`what\s+(?:we|you)(?:['’]re|\s+are)\s+looking\s+for`, String.raw`what\s+we\s+(?:offer|expect|need|look\s+for)`,
    String.raw`who\s+(?:you\s+are|we\s+are\s+looking\s+for)`, String.raw`about\s+(?:the\s+|this\s+|our\s+)?(?:role|job|position|opportunity|you|team)`,
    String.raw`(?:job|role|position)\s+(?:description|summary|overview|purpose|details|requirements|responsibilities|profile)`,
    String.raw`nice[-\s]to[-\s]haves?`, String.raw`good[-\s]to[-\s]haves?`, String.raw`must[-\s]haves?`, String.raw`bonus\s+points`,
    String.raw`benefits`, String.raw`perks(?:\s*(?:&|and)\s*benefits)?`, String.raw`compensation(?:\s*(?:&|and)\s*benefits)?`,
    String.raw`education(?:al)?(?:\s+qualifications?)?`, String.raw`roles?\s*(?:&|and)\s*responsibilit(?:y|ies)`,
    String.raw`you\s+(?:will|should|have|bring|are)`, String.raw`requirements?\s*(?:&|and)\s*skills`, String.raw`tech(?:nology)?\s+stack`,
  ].join("|") + String.raw`)\b[^.!?]{0,40}$`, "i");
/** A fact a job's page states on a line of its own: "Location: Hyderabad", "Experience – 3-5 years". */
const FACT = new RegExp(String.raw`^(?:job\s+|work\s+)?(?:location|locations|experience|employment(?:\s+type)?|job\s+type|`
  + String.raw`work\s*(?:mode|type|model|place|location|arrangement)|salary|pay(?:\s+range)?|compensation|ctc|department|`
  + String.raw`function|category|(?:job\s+|requisition\s+|req\.?\s*)(?:id|code|number|no\.?|ref(?:erence)?)|posted(?:\s+(?:on|date))?|`
  + String.raw`date\s+posted|openings?|vacanc(?:y|ies)|no\.?\s+of\s+(?:positions|openings)|shift|industry|notice\s+period|`
  + String.raw`duration|time\s+type|schedule|level|seniority|reports?\s+to|start\s+date)\s*[:\-–]\s*\S`, "i");
/** A control that applies for the job: "Apply", "Apply now", "I'm interested", "Submit application", "Upload your CV". */
const APPLY = /\bapply\b|\bi[’']?m interested\b|\bsubmit\s+(?:your\s+|my\s+)?application\b|\bsend\s+(?:your\s+|my\s+)?(?:application|cv|r[ée]sum[ée])\b|\bupload\s+(?:your\s+|my\s+)?(?:cv|r[ée]sum[ée])\b/i;
/** A job's title, by the work it names: "Sr UX Designer", "SDE II / III", "NOC Engineer - Network". */
const ROLE = /(?:engineer|developer|designer|manager|analyst|architect|consultant|specialist|executive|director|scientist|administrator|associate|officer|coordinator|representative|technician|accountant|recruiter|intern(?:ship)?|trainee|tester|programmer|writer|editor|advis[eo]r|planner|strategist|operator|supervisor|assistant|agent|nurse|driver|teacher|attorney|counsel|paralegal|controller|buyer|marketer|researcher|instructor|lead|head|partner|owner|sde|sre|qa|sqe|devops|vp|cto|cfo)s?\b/i;
/** A list's heading, not a job's title: "Remote Developer Jobs", "Top Software Engineer Jobs in Hyderabad", "236 results
 * for Desktop Engineer jobs", "Careers at Okta". */
const LIST_HEADING = /^\d[\d,.]*\+?\s+(?:results?|jobs?|openings?|positions?|vacancies|matches)\b|\bresults?\s+for\b|\b(?:jobs|vacancies|openings|careers|opportunities)(?:\s+(?:in|at|near|for|from|with)\b.*)?$/i;
/** A link's part that names jobs, of any site: /job-info/, /JobDetail/, /remote-job/, /offer/, /jdp/, /Recruiting/. */
const JOB_PATH = /(?:job|career|vacanc|position|opening|requisition|posting|opportunit|offer|jdp|recruit|hiring|vaga|stelle|empleo)/i;
/** The application systems BenchQ reads without asking (hosts.json's applicationSystems; a test keeps the two equal). */
export const APPLICATION_SYSTEMS = ["greenhouse.io", "lever.co", "ashbyhq.com", "smartrecruiters.com", "myworkdayjobs.com",
  "oraclecloud.com", "icims.com", "taleo.net", "jobvite.com", "workable.com", "bamboohr.com"];
/** A job's own code in a link: a number or a UUID's start. A board's list has none. */
const JOB_CODE = /\d{4,}|[\da-f]{8}-[\da-f]{4}/i;
/** A board's link to one job: a job word, then the job's slug ending in its code (/remote-job/team-lead-ruby-820716). */
const JOB_SLUG = /\/[a-z-]*jobs?[a-z-]*\/[a-z0-9]+(?:-[a-z0-9]+){2,}-(?:\d{4,}|[\da-f]{8,})\/?$/i;
/** A job's description is long; a page with less than this many characters of text says too little to be one. */
const MIN_TEXT = 600;
/** A page that links to this many other jobs, with no description of its own, is a list of jobs. */
const LIST_LINKS = 8;
/** A line longer than this is a sentence, not a section's heading or a fact. */
const SHORT_LINE = 70;

export type JobSignals = {
  sections: number; facts: number; apply: boolean; upload: boolean; roleTitle: boolean; jobPath: boolean; textLength: number;
  jobLinks: number; listHeading: boolean; jobSlug: boolean;
};

/** The heading a page's main part opens with: its first shown h1, else its first shown h2. */
function headingOf(main: Element): string {
  const heading = Array.from(main.querySelectorAll("h1")).find(isShown) ?? Array.from(main.querySelectorAll("h2")).find(isShown);
  return collapse(heading?.textContent ?? "");
}

/** How many other jobs the main part links to, by their links' paths alone: every link of a careers.* site isn't a job's. */
function jobLinksIn(main: Element, url: string): number {
  const here = safePath(url);
  return new Set(Array.from(main.querySelectorAll("a[href]")).filter(isShown).flatMap((link) => {
    const path = safePath((link as HTMLAnchorElement).href);
    const pathname = path.slice(path.indexOf("/"));
    return path && path !== here && path.includes("/") && JOB_PATH.test(pathname) && pathname.split("/").filter(Boolean).length >= 2
      ? [path] : [];
  })).size;
}

/** A list of jobs that shows no one job: a list's heading over links to many jobs (Built In's search, Robert Half's
 * results), however many Apply buttons its cards have. */
export function isJobList(main: Element, url: string): boolean {
  return LIST_HEADING.test(headingOf(main)) && jobLinksIn(main, url) >= LIST_LINKS;
}

const isShown = (element: Element) => !element.closest(UNRELATED);

/** What the page shows of a job's page; `lines` are its main part's lines (`linesOf`). */
export function jobSignals(doc: Document, url: string, main: Element, lines: readonly string[]): JobSignals {
  const short = lines.filter((line) => line.length <= SHORT_LINE);
  const sections = new Set(short.filter((line) => SECTION.test(line.replace(/[:：]\s*$/, ""))).map((line) => line.toLowerCase().slice(0, 24))).size;
  const facts = new Set(lines.filter((line) => line.length <= 160 && FACT.test(line)).map((line) => line.split(/[:\-–]/)[0]!.toLowerCase())).size;
  const controls = Array.from(doc.querySelectorAll("a, button, [role='button'], input[type='submit'], input[type='button']")).filter(isShown);
  const apply = controls.some((control) => {
    const label = collapse(control.textContent || control.getAttribute("value") || control.getAttribute("aria-label") || "");
    return (label.length <= 40 && APPLY.test(label)) || /(?:^|[-_\s#])apply(?:[-_\s]|$)/i.test(`${control.id} ${control.getAttribute("href") ?? ""}`);
  }) || /(?:^#|[-_])(?:apply|application)\b/i.test(safeHash(url)) || Boolean(doc.querySelector("#apply, #application, [name='apply']"));
  const upload = Array.from(doc.querySelectorAll("input[type='file']")).some(isShown);
  const headingText = headingOf(main);
  const listHeading = LIST_HEADING.test(headingText);
  const roleTitle = !listHeading && headingText.length >= 3 && headingText.length <= 120 && ROLE.test(headingText);
  const jobPath = JOB_PATH.test(safePath(url));
  const jobLinks = jobLinksIn(main, url);
  const jobSlug = JOB_SLUG.test(safePath(url).slice(safePath(url).indexOf("/")));
  return { sections, facts, apply, upload, roleTitle, jobPath, textLength: lines.join(" ").length, jobLinks, listHeading, jobSlug };
}

/**
 * The frame a careers page shows its job in, from a system BenchQ reads (Greenhouse's embed on MongoDB's and Okta's
 * pages, 2026-12-10): its address, when the frame is one job's and not its board's list.
 */
export function jobFrameOf(doc: Document, isJobLink: (url: string) => boolean): string | undefined {
  for (const frame of Array.from(doc.querySelectorAll("iframe[src]"))) {
    if (frame.closest(UNRELATED)) continue;
    let link: URL;
    try {
      link = new URL(frame.getAttribute("src")!, doc.baseURI);
    } catch {
      continue;
    }
    const host = link.hostname.toLowerCase();
    const site = APPLICATION_SYSTEMS.find((system) => host === system || host.endsWith(`.${system}`));
    if (link.protocol !== "https:" || !site) continue;
    const isJob = site === "greenhouse.io" ? /\/embed\/job_app\/?$/i.test(link.pathname)
      : isJobLink(link.href) && JOB_CODE.test(link.pathname + link.search);
    if (isJob) return link.href;
  }
  return undefined;
}

/** A first look that costs little, so a page that can't be a job's (a feed, a mail app) is never read line by line: a
 * job's link, an #apply, or an upload for a résumé. */
export function mayBeJobPage(doc: Document, url: string): boolean {
  return JOB_PATH.test(safePath(url)) || /(?:^#|[-_])(?:apply|application)\b/i.test(safeHash(url))
    || Array.from(doc.querySelectorAll("input[type='file']")).some(isShown);
}

/** Whether the signals make a job's page: its description, with a way to apply, or a job's link and title. `isJobLink`:
 * the page's link is a job's by BenchQ's link rules (job.ts), not only a word like "career" somewhere in it. */
export function isLikelyJobPage(signals: JobSignals, isJobLink: boolean): boolean {
  const { sections, facts, apply, upload, roleTitle, jobPath, textLength, jobLinks, listHeading, jobSlug } = signals;
  if (textLength < MIN_TEXT) return false;
  const described = sections >= 2 || (sections >= 1 && facts >= 2);
  // A list of jobs links to many others and describes none itself, or says it's a list.
  if (jobLinks >= LIST_LINKS && (sections < 2 || listHeading)) return false;
  const canApply = apply || upload;
  if (canApply && described && (roleTitle || jobPath)) return true;
  // The job's own page is its application form (Tanla's): a job's link, its title, an upload for the résumé.
  if (upload && jobPath && roleTitle) return true;
  // Applying is behind a sign-in: a full description on a job's own link, under the job's title. A guide to writing one
  // ("Software Engineer job description") has the sections and the title but no job's link.
  return sections >= 3 && (isJobLink || jobSlug) && roleTitle;
}

function safePath(url: string): string {
  try {
    const link = new URL(url);
    return `${link.hostname}${link.pathname}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function safeHash(url: string): string {
  try {
    return new URL(url).hash;
  } catch {
    return "";
  }
}
