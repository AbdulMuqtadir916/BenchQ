// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentOf } from "../autofill/documents";
import { addEntry } from "./entries";
import { createFiller, namesFile } from "./fill";
import { readFields, scanDocument, waitForQuiet, type Registry } from "./scan";

/** jsdom has no layout, so everything is "visible" unless a test hides it. */
beforeEach(() => {
  Element.prototype.getClientRects = function getClientRects(this: Element) {
    return (this.closest("[data-hidden]") ? [] : [{}]) as unknown as DOMRectList;
  };
});

afterEach(() => {
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

function scan(html: string, scanId = 1) {
  document.body.innerHTML = html;
  return scanDocument(document, scanId, true);
}

const labelled = (html: string) => scan(html).scan.fields.map(({ label }) => label);

it("scans a Duolingo-style dropdown by its question, before and after a value is picked, with the value (2026-12-10)", () => {
  const form = (shown: string) => `<form><div><label for="question_1">Are you authorized to work lawfully in the United States?<span>*</span></label>
    <div id="question_1" role="group"><div><div><span>${shown}</span><svg></svg>
    <button type="button" aria-haspopup="listbox" aria-controls="l1"></button></div></div></div></div></form>`;
  const field = (shown: string) => scan(form(shown)).scan.fields[0]!;
  expect(field("Select...")).toMatchObject({ label: "Are you authorized to work lawfully in the United States?", current: "", required: true });
  expect(field("Yes")).toMatchObject({ label: "Are you authorized to work lawfully in the United States?", current: "Yes" });
});

it("reads a dropdown button that keeps its placeholder beside the pick, as Carvana's, by the pick (2026-12-14)", () => {
  // The list sits outside the button's box here: jsdom has no layout, so everything would count as under the button.
  const form = (picked: string) => `<form><div><label for="Sponsorship? ">Will you require a visa sponsorship in the future?<span>*</span></label>
    <div class="select"><button type="button" aria-haspopup="listbox" id="Sponsorship? _select"
      aria-labelledby="Sponsorship? _select_label Sponsorship? _select_selected"><div><div id="Sponsorship? _select_label"
      class="select__label">Select answer</div><span id="Sponsorship? _select_selected" class="select__inputValue">${picked}</span></div></button></div>
    <div role="listbox"><div role="option" aria-selected="false">Yes</div><div role="option" aria-selected="false">No</div></div></div></form>`;
  expect(scan(form("")).scan.fields[0]).toMatchObject({ kind: "combobox", current: "" });
  expect(scan(form("No")).scan.fields[0]).toMatchObject({ kind: "combobox", current: "No" });
});

it("scans both existing document chips and removes only the explicitly targeted attachment", async () => {
  const { registry, scan: result } = scan(`<form>
    <div id="resume"><label>Resume/CV *</label><div><span>same.pdf</span><button type="button" aria-label="Remove resume">×</button></div></div>
    <div id="letter"><label>Cover Letter</label><div><span>same.pdf</span><button type="button">×</button></div></div>
  </form>`);
  expect(result.fields).toMatchObject([
    { label: "Resume/CV", current: "same.pdf", required: true, complete: true, isAttachmentChip: true },
    { label: "Cover Letter", current: "same.pdf", isAttachmentChip: true },
  ]);
  const resume = document.querySelector("#resume")!;
  const remove = resume.querySelector("button")!;
  remove.onclick = () => { remove.parentElement!.outerHTML = '<input type="file" aria-label="Resume/CV">'; };
  const filler = createFiller(() => registry);
  const target = { scanId: 1, fieldId: result.fields[0]!.id };
  expect(await filler.removeAttachment({ ...target, name: "stale.pdf" })).toBe(false);
  expect(await filler.removeAttachment({ ...target, name: "same.pdf" })).toBe(true);
  expect(document.querySelector("#letter button")).not.toBeNull();
  expect(readFields(document, registry).moved).toBe(true);
});

it("keeps a résumé box showing a progress bar where its upload was (a Greenhouse upload that can't finish)", () => {
  const { scan: result } = scan(`<form><div role="group" aria-labelledby="upload-label-resume" aria-required="true" class="file-upload">
    <div id="upload-label-resume" class="label upload-label">Resume/CV<span class="required">*</span></div>
    <div class="file-upload__wrapper"><div role="progressbar" aria-valuenow="0"><span style="width: 0%;"></span></div></div></div></form>`);
  expect(result.fields).toMatchObject([{ kind: "file", label: "Resume/CV", current: "", required: true, complete: false, isUploading: true }]);
});

it("finds Greenhouse document attachments labeled by their ARIA groups", async () => {
  const { registry, scan: result } = scan(`<form>
    <div class="field-wrapper"><div class="file-upload" role="group" aria-labelledby="upload-label-resume">
      <div id="upload-label-resume" class="label upload-label">Resume/CV <span class="required">*</span></div>
      <div class="file-upload__wrapper"><div class="file-upload__filename">
        <svg></svg><p class="body body__secondary">original résumé.pdf</p>
        <button type="button" aria-label="Remove file"><svg></svg></button>
      </div></div>
    </div></div>
    <div class="field-wrapper"><div class="file-upload" role="group" aria-labelledby="upload-label-cover_letter">
      <div id="upload-label-cover_letter" class="label upload-label">Cover Letter</div>
      <div class="file-upload__wrapper"><div class="file-upload__filename">
        <svg></svg><p class="body body__secondary">original letter.pdf</p>
        <button type="button" aria-label="Remove file"><svg></svg></button>
      </div></div>
    </div></div>
  </form>`);
  expect(result.fields).toMatchObject([
    { label: "Resume/CV", current: "original résumé.pdf", required: true, isAttachmentChip: true },
    { label: "Cover Letter", current: "original letter.pdf", isAttachmentChip: true },
  ]);
  const [resume, letter] = document.querySelectorAll("button");
  letter!.onclick = () => { letter!.parentElement!.remove(); };
  const target = { scanId: 1, fieldId: result.fields[1]!.id, name: "original letter.pdf" };
  expect(await createFiller(() => registry).removeAttachment(target)).toBe(true);
  expect(resume!.isConnected).toBe(true);
});

it("leaves an unlabeled or ambiguous remove control outside attachment detection", () => {
  const { scan: result } = scan(`<form>
    <div><label>Resume/CV</label><span>old.pdf</span><button type="button">×</button><button type="button">Remove</button></div>
    <div><label>Work sample</label><span>extra.pdf</span><button type="button">×</button></div>
  </form>`);
  expect(result.fields).toEqual([]);
});

describe("reading labels", () => {
  it.each([
    ["for", `<label for="a">First Name</label><input id="a">`],
    ["wrapping", `<label>First Name <input></label>`],
    ["aria-labelledby", `<span id="x">First Name</span><input aria-labelledby="x">`],
    ["aria-label", `<input aria-label="First Name">`],
    ["nearby text", `<div><div>First Name</div><input></div>`],
    ["nearby text a level up", `<div><div>First Name</div><div><input></div></div>`],
    ["placeholder", `<input placeholder="First Name">`],
    ["title", `<input title="First Name">`],
  ])("reads a label from %s", (_how, html) => {
    expect(labelled(html)).toEqual(["First Name"]);
  });

  it("leaves a select's options out of its wrapping label", () => {
    expect(labelled(`<label>Country <select><option>Canada</option></select></label>`)).toEqual(["Country"]);
  });

  it("doesn't borrow the label of the field before", () => {
    expect(labelled(`<div>First</div><input><input>`)[1]).toBe("");
  });

  it("strips required markers and trailing colons, and notes that it's required", () => {
    const [field] = scan(`<label for="a">Email * :</label><input id="a">`).scan.fields;
    expect(field).toMatchObject({ label: "Email", required: true });
    expect(scan(`<label for="a">Email (required)</label><input id="a">`).scan.fields[0]).toMatchObject({ label: "Email", required: true });
    expect(scan(`<label for="a">Email (optional)</label><input id="a">`).scan.fields[0]).toMatchObject({ label: "Email", required: false });
    expect(scan(`<input aria-label="Email" aria-required="true">`).scan.fields[0]?.required).toBe(true);
    expect(scan(`<input aria-label="Email" required>`).scan.fields[0]?.required).toBe(true);
  });

  it("reads an asterisk only the style draws on a question's title as required, as Ashby's (2026-12-14)", () => {
    const real = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element, pseudo?: string | null) => (pseudo
      ? { content: pseudo === "::after" && element.classList.contains("starred") ? '"*"' : "none" } as unknown as CSSStyleDeclaration
      : real(element)));
    try {
      const { scan: result } = scan(`<form>
        <fieldset><label class="starred">How many years of experience do you have?</label>
          <div><input type="radio" id="r1" name="y"><label for="r1">1-2 years</label></div>
          <div><input type="radio" id="r2" name="y"><label for="r2">3-5 years</label></div></fieldset>
        <fieldset><label>Gender</label>
          <div><input type="radio" id="g1" name="g"><label for="g1">Female</label></div>
          <div><input type="radio" id="g2" name="g"><label for="g2">Male</label></div></fieldset>
        <div><label class="starred" for="loc">Location</label><input id="loc"></div>
        <div><label for="url">Portfolio URL</label><input id="url"></div>
      </form>`);
      expect(result.fields.map(({ label, required }) => [label, required])).toEqual([
        ["How many years of experience do you have?", true], ["Gender", false], ["Location", true], ["Portfolio URL", false]]);
    } finally {
      spy.mockRestore();
    }
  });

  it("goes by a label that says optional, whatever the markup says", () => {
    expect(scan(`<label for="a">Race or Ethnicity (optional)</label><input id="a" aria-required="true">`).scan.fields[0])
      .toMatchObject({ label: "Race or Ethnicity", required: false });
    expect(scan(`<label for="a">LinkedIn optional</label><input id="a" required>`).scan.fields[0])
      .toMatchObject({ label: "LinkedIn", required: false });
  });

  it("reads checkboxes named for their own options as one question, as Ashby's select all that apply", () => {
    const box = (n: number, text: string) => `<div><span><input type="checkbox" id="q-${n}" name="${text}"></span><label for="q-${n}">${text}</label></div>`;
    const fields = scan(`<div><fieldset><label for="question">How did you hear about us? (select all that apply)</label>${box(0, "LinkedIn")}${box(1, "Glassdoor")}${box(2, "Notion Blog")}</fieldset></div>`).scan.fields;
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ kind: "checkbox", options: [{ label: "LinkedIn" }, { label: "Glassdoor" }, { label: "Notion Blog" }] });
    expect(fields[0]?.label).toContain("How did you hear about us");
    // Boxes named for something else are questions of their own.
    const consent = `<fieldset><legend>Consent</legend><label><input type="checkbox" name="terms">I agree to the terms</label><label><input type="checkbox" name="news">Send me news</label></fieldset>`;
    expect(scan(consent).scan.fields).toHaveLength(2);
  });

  it("keeps generated shift option names together and a nested question separate", () => {
    const fields = scan(`<fieldset><legend>Which shifts can you work?</legend>
      <label><input type="checkbox" name="q-01">Day</label><label><input type="checkbox" name="q-02">Night</label>
      <fieldset><legend>Contact</legend><label><input name="q-03" type="checkbox">Send updates</label></fieldset>
      </fieldset>`).scan.fields;
    expect(fields).toHaveLength(2);
    expect(fields[0]?.options.map(option => option.label)).toEqual(["Day", "Night"]);
  });

  it("reads Ashby's Yes/No buttons as one question, outside any form, without the box they keep it in", () => {
    const fields = scan(`<div role="tabpanel"><div><label for="q1">Will you now or in the future require sponsorship?</label><div>
      <button aria-pressed="false" data-option="yes">Yes</button><button aria-pressed="false" data-option="no">No</button>
      <input type="checkbox" tabindex="-1" name="q1"></div></div></div>`).scan.fields;
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ kind: "radio", options: [{ label: "Yes" }, { label: "No" }] });
    expect(fields[0]?.label).toContain("require sponsorship");
    // A lone toggle outside a form, like a site's Save button, still isn't a question.
    expect(scan(`<div><button aria-pressed="false">Save</button><input type="checkbox" tabindex="-1"></div>`).scan.fields
      .filter((field) => field.kind === "radio")).toEqual([]);
    // The box can be all that says the question is required.
    expect(scan(`<div><button aria-pressed="false">Yes</button><button aria-pressed="false">No</button>
      <input type="checkbox" tabindex="-1" aria-required="true"></div>`).scan.fields).toMatchObject([{ kind: "radio", required: true }]);
    // A box people can tab to is a question of its own, even beside toggle buttons.
    expect(scan(`<form><div><button type="button" aria-pressed="false">Remote</button><button type="button" aria-pressed="false">Onsite</button>
      <input type="checkbox" id="move" name="move"><label for="move">Open to relocating</label></div></form>`).scan.fields
      .map(({ kind }) => kind)).toEqual(["radio", "checkbox"]);
  });

  it("reads whether a group is required from the group itself", () => {
    const choice = (text: string) => `<label><input type="radio" name="shift">${text}</label>`;
    expect(scan(`<fieldset aria-required="true"><legend>Shift</legend>${choice("Day")}${choice("Night")}</fieldset>`).scan.fields[0])
      .toMatchObject({ label: "Shift", kind: "radio", required: true });
    expect(scan(`<fieldset><legend>Shift (optional)</legend>${choice("Day")}${choice("Night")}</fieldset>`).scan.fields[0])
      .toMatchObject({ label: "Shift", required: false });
  });
});

describe("a long question", () => {
  const long = `Will you now or in the future require our company to file a petition for employment based immigration status? ${"Answer yes if you hold a student or work visa. ".repeat(5)}`;

  it("is read as the question even past the label limit (Lever, 2026-12-11)", () => {
    const [field] = scan(`<li><div class="application-label"><div class="text">${long}</div></div><div class="application-field"><select name="q"><option>Yes</option><option>No</option></select></div></li>`).scan.fields;
    expect(field!.label.length).toBeGreaterThan(300);
  });
});

describe("which controls count", () => {
  it("names each kind of control", () => {
    const kinds = scan(`
      <input aria-label="a"><input aria-label="b" type="email"><input aria-label="c" type="tel"><input aria-label="d" type="url">
      <input aria-label="e" type="number"><input aria-label="f" type="date"><textarea aria-label="g"></textarea>
      <select aria-label="h"><option>x</option></select><input aria-label="i" type="password"><input aria-label="j" type="file">
      <input aria-label="k" type="color">`).scan.fields.map(({ kind }) => kind);
    expect(kinds).toEqual(["text", "email", "tel", "url", "number", "date", "textarea", "select", "password", "file", "custom"]);
  });

  it("skips what a person can't use", () => {
    const fields = scan(`
      <input type="hidden" name="a"><input type="submit"><input type="button"><input aria-label="off" disabled>
      <fieldset disabled><input aria-label="off too"></fieldset><div data-hidden><input aria-label="unseen"></div>
      <input aria-label="on">`).scan.fields;
    expect(fields.map(({ label }) => label)).toEqual(["on"]);
  });

  it("skips the hidden input a custom dropdown keeps beside it", () => {
    expect(scan(`<input aria-label="on"><input required tabindex="-1" aria-hidden="true">`).scan.fields).toHaveLength(1);
  });

  it("treats a read-only control as one it can't fill, and a multiple select as a list of choices", () => {
    const fields = scan(`<input aria-label="a" readonly><select aria-label="b" multiple><option>x</option></select>`).scan.fields;
    expect(fields.map(({ kind }) => kind)).toEqual(["custom", "checkbox"]);
  });

  it("marks every field of a sign-in form", () => {
    const [email] = scan(`<form><input aria-label="Email"><input type="password" aria-label="Password"></form>`).scan.fields;
    expect(email?.inAccountForm).toBe(true);
  });

  it("collects what the engine reads about a field", () => {
    const [field] = scan(`<h2>About you</h2><div><input id="i" name="n" class="c" data-qa="q" placeholder="p" aria-label="Label"></div>`).scan.fields;
    expect(field?.clues).toMatchObject({ name: "n", id: "i", className: "c", placeholder: "p", ariaLabel: "Label", dataAttrs: "data-qa q", sectionHeading: "About you" });
  });

  it("never reads a password", () => {
    expect(scan(`<input type="password" aria-label="p" value="secret">`).scan.fields[0]?.current).toBe("");
  });

  it("doesn't change the page", () => {
    const html = `<form><label for="a">Name</label><input id="a" value="x"><select aria-label="s"><option>o</option></select>
      <input role="combobox" aria-label="c"></form>`;
    document.body.innerHTML = html;
    const before = document.body.innerHTML;
    scanDocument(document, 1, true);
    expect(document.body.innerHTML).toBe(before);
  });
});

describe("choices", () => {
  it("lists a select's options without its placeholder or disabled ones", () => {
    const [field] = scan(`<select aria-label="s"><option value="">Select...</option><option>Yes</option><option disabled>Maybe</option><option>No</option></select>`).scan.fields;
    expect(field?.options.map(({ label }) => label)).toEqual(["Yes", "No"]);
    expect(field?.current).toBe("");
  });

  it("reads a select's current choice", () => {
    expect(scan(`<select aria-label="s"><option value="1">Yes</option><option value="2" selected>No</option></select>`).scan.fields[0]?.current).toBe("No");
  });

  it("gathers radios under the fieldset's question", () => {
    const fields = scan(`<fieldset><legend>Do you need sponsorship?</legend>
      <label><input type="radio" name="s" value="1" checked> Yes</label><label><input type="radio" name="s" value="0"> No</label></fieldset>`).scan.fields;
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ kind: "radio", label: "Do you need sponsorship?", current: "Yes" });
    expect(fields[0]?.options.map(({ label }) => label)).toEqual(["Yes", "No"]);
  });

  it("gathers radios under the text before them when there's no fieldset", () => {
    const [field] = scan(`<div><div>Relocate?</div><ul><li><label><input type="radio" name="r"> Yes</label></li><li><label><input type="radio" name="r"> No</label></li></ul></div>`).scan.fields;
    expect(field?.label).toBe("Relocate?");
  });

  it("keeps same-named radios of different forms apart", () => {
    expect(scan(`<form><input type="radio" name="r" aria-label="a"></form><form><input type="radio" name="r" aria-label="b"></form>`).scan.fields).toHaveLength(2);
  });

  it("gathers same-named checkboxes", () => {
    const [field] = scan(`<fieldset><legend>Setting</legend><label><input type="checkbox" name="w"> Remote</label><label><input type="checkbox" name="w" checked> Onsite</label></fieldset>`).scan.fields;
    expect(field).toMatchObject({ kind: "checkbox", current: "Onsite" });
  });

  it("names an option by the text beside it, not the label wrapped around it all", () => {
    const { fields } = scan(`<fieldset><legend>Race</legend><label>Race <input type="radio" name="r"><span>Asian</span><div>A person having origins in the Far East</div></label></fieldset>`).scan;
    expect(fields[0]!.options[0]!.label).toBe("Asian");
  });

  it("leaves a list of descriptions out of a label", () => {
    expect(labelled(`<label>Race <ul><li>Asian: a person having origins in the Far East</li></ul><select><option>Asian</option></select></label>`)).toEqual(["Race"]);
  });

  it("treats a nameless box with its own value as an option, not a field", () => {
    expect(labelled(`<label><input type="checkbox" value="Custom"> Custom</label><label><input type="checkbox"> I agree</label>`)).toEqual(["I agree"]);
  });

  it("keeps a styled radio whose input is hidden but label shows", () => {
    expect(scan(`<input id="r" type="radio" name="r" data-hidden><label for="r">Yes</label>`).scan.fields).toHaveLength(1);
  });

  it("reads a custom dropdown's shown value, not its search box", () => {
    const [empty] = scan(`<div class="select__control"><div class="select__placeholder">Select...</div><input role="combobox" aria-label="c"></div>`).scan.fields;
    expect(empty).toMatchObject({ kind: "combobox", current: "" });
    const [chosen] = scan(`<div class="select__control"><div class="select__single-value">Yes</div><input role="combobox" aria-label="c"></div>`).scan.fields;
    expect(chosen?.current).toBe("Yes");
  });

  it("lists a dropdown built from a button", () => {
    const [field] = scan(`<button aria-haspopup="listbox" aria-label="Country">Select One</button>`).scan.fields;
    expect(field).toMatchObject({ kind: "combobox", label: "Country", current: "" });
  });
});

describe("a phone number's country dropdown", () => {
  const phone = `<fieldset><legend>Phone</legend><label for="c">Country</label><input id="c" role="combobox"><label for="t">Phone</label><input id="t" type="tel"></fieldset>`;

  it("goes by what it's for, not its label", () => {
    expect(labelled(phone)).toEqual(["Phone country code", "Phone"]);
  });

  it("stays apart from the address's country", () => {
    expect(labelled(`<label for="a">Country</label><input id="a">${phone}`)).toEqual(["Country", "Phone country code", "Phone"]);
  });
});

describe("page signals", () => {
  it("reads the title, heading and posting", () => {
    document.head.innerHTML = `<meta property="og:site_name" content="Acme"><script type="application/ld+json">
      {"@type":"JobPosting","title":"Java Dev","hiringOrganization":{"name":"Acme"}}</script>`;
    document.title = "Apply";
    const { signals } = scan(`<h1>Java Dev</h1>`).scan;
    expect(signals).toMatchObject({ title: "Apply", heading: "Java Dev", siteName: "Acme", posting: { title: "Java Dev", company: "Acme" } });
  });

  it("finds a posting inside a graph, and survives broken data", () => {
    document.head.innerHTML = `<script type="application/ld+json">{ broken</script>
      <script type="application/ld+json">{"@graph":[{"@type":"Org"},{"@type":["JobPosting"],"title":"Dev","hiringOrganization":"Acme"}]}</script>`;
    expect(scan(``).scan.signals?.posting).toEqual({ title: "Dev", company: "Acme" });
  });
});

describe("waitForQuiet", () => {
  it("waits for the page to stop changing", async () => {
    vi.useFakeTimers();
    let done = false;
    void waitForQuiet(document).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(200);
    document.body.appendChild(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
    vi.useRealTimers();
  });
});

/** A registry the filler reads, and helpers that scan and act the way the panel does. */
function setup(html: string) {
  let registry: Registry | null = null;
  const filler = createFiller(() => registry);
  let scans = 0;
  const rescan = () => {
    scans += 1;
    const result = scanDocument(document, scans, true);
    registry = result.registry;
    return result.scan;
  };
  document.body.innerHTML = html;
  return { filler, rescan };
}

const element = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

describe("a résumé upload behind a styled button (07 Q53)", () => {
  const fieldsOf = (html: string) => scan(html).scan.fields;

  it("is on the form while the box its hidden input sits in shows", () => {
    const [field, ...rest] = fieldsOf(`<div><p>Resume/CV</p><button type="button">Attach</button><span data-hidden><input type="file" name="resume"></span></div>`);
    expect(rest).toEqual([]);
    expect(field!.kind).toBe("file");
    expect(documentOf(field!)).toBe("resume");
  });

  it("leaves a site's own Autofill from resume box alone, so the résumé is attached once", () => {
    const reader = `<div><p>Autofill from resume</p><p>Upload your resume here to autofill key application fields.</p><button type="button">Upload file</button><span data-hidden><input type="file"></span></div>`;
    const fields = fieldsOf(`${reader}<div><label for="_systemfield_resume">Resume</label><input type="file" id="_systemfield_resume"></div>`);
    expect(fields.map((field) => field.label)).toEqual(["Resume"]);
    // A form's only résumé upload stays, whatever its label says.
    expect(fieldsOf(`<div><label for="r">Resume (autofill supported)</label><input type="file" id="r"></div>`)).toHaveLength(1);
  });

  it("isn't, when the whole upload is hidden", () => {
    expect(fieldsOf(`<div data-hidden><div><span><input type="file" name="resume"></span></div></div>`)).toEqual([]);
  });

  it("holds the file its chip shows once the page has emptied the input", () => {
    const [chip] = fieldsOf(`<div><span>Priya Shah - Java Developer.pdf</span><button type="button">Remove</button><span data-hidden><input type="file" name="resume"></span></div>`);
    expect(chip!.current).toBe("Priya Shah - Java Developer.pdf");
    const [empty] = fieldsOf(`<div><span>Accepted: .pdf, .docx</span><span data-hidden><input type="file" name="resume"></span></div>`);
    expect(empty!.current).toBe("");
  });

  it("doesn't read another upload's chip from a box that holds both uploads (Ashby's cover letter)", () => {
    const fields = fieldsOf(`<form>
      <div><div><span>Priya Shah - Java Developer.pdf</span><input type="file" id="resume" aria-label="Resume"></div></div>
      <div><div><input type="file" id="cover" aria-label="Cover Letter"></div></div>
    </form>`);
    expect(fields.map(({ label, current }) => [label, current])).toEqual([["Resume", "Priya Shah - Java Developer.pdf"], ["Cover Letter", ""]]);
  });
});

describe("taking a file off through the page's own control (07 Q51)", () => {
  /** jsdom has no DataTransfer, and its upload takes only a FileList: the page's own list stands in for both. */
  class FakeTransfer {
    files: File[] = [];
    items = { add: (file: File) => { this.files.push(file); } };
  }

  const NAME = "Priya - Java Developer.pdf";
  const UPLOAD = `<div class="upload"><input id="r" type="file" aria-label="Resume/CV"><div><span>${NAME}</span><button id="mine" type="button" aria-label="Remove file">×</button></div></div>`;

  /** The page in `html`, once BenchQ attached its file to the upload `#r` the way the panel does. */
  async function attached(html: string, name = NAME) {
    vi.stubGlobal("DataTransfer", FakeTransfer);
    const { filler, rescan } = setup(html);
    let held: File[] = [];
    Object.defineProperty(element("#r"), "files", { configurable: true, get: () => held, set: (next: File[]) => { held = [...next]; } });
    const { scanId, fields } = rescan();
    const upload = fields.find(({ kind }) => kind === "file")!;
    const write = { type: "file" as const, name, mimeType: "application/pdf", data: btoa("%PDF-1.7") };
    expect((await filler.fill({ scanId, fieldId: upload.id, write, current: upload.current })).status).toBe("filled");
    document.querySelectorAll("[aria-label='Remove file']").forEach(control => control.addEventListener("click", () => control.parentElement?.remove()));
    return filler;
  }

  /** A spy on the clicks the element `selector` gets. */
  const clicksOn = (selector: string) => {
    const clicked = vi.fn();
    element(selector).addEventListener("click", clicked);
    return clicked;
  };

  afterEach(() => { vi.unstubAllGlobals(); });

  it("says whether a chip names a file (#148)", async () => {
    const filler = await attached(UPLOAD);
    expect(filler.showsFile(NAME)).toBe(true);
    expect(filler.showsFile("Priya - Data Engineer.pdf")).toBe(false);
  });

  it("doesn't take an upload error that names the file for its chip (#148)", async () => {
    const failed = `<div class="upload"><input id="r" type="file" aria-label="Resume/CV"><div><span>Could not upload ${NAME}</span></div></div>`;
    const filler = await attached(failed);
    expect(filler.showsFile(NAME)).toBe(false);
  });

  it("still takes a chip whose file name holds such a word (#148)", async () => {
    const errorName = "Error Analyst - Resume.pdf";
    const filler = await attached(UPLOAD.replaceAll(NAME, errorName), errorName);
    expect(filler.showsFile(errorName)).toBe(true);
  });

  it("clicks the remove control beside the chip of the file it attached", async () => {
    const filler = await attached(UPLOAD);
    const mine = clicksOn("#mine");
    expect(await filler.removeFile(NAME)).toBe(true);
    expect(mine).toHaveBeenCalledTimes(1);
  });

  it("leaves a file of the same name the BDE attached to another upload", async () => {
    const filler = await attached(`${UPLOAD}<div class="upload"><input id="o" type="file" aria-label="Other documents"><div><span>${NAME}</span><button id="theirs" type="button" aria-label="Remove file">×</button></div></div>`);
    const mine = clicksOn("#mine");
    const theirs = clicksOn("#theirs");
    expect(await filler.removeFile(NAME)).toBe(true);
    expect([mine.mock.calls.length, theirs.mock.calls.length]).toEqual([1, 0]);
  });

  it("removes nothing in a frame that didn't attach the file, though a chip there has its name", async () => {
    const { filler } = setup(`<div><span>${NAME}</span><button id="theirs" type="button" aria-label="Remove file">×</button></div>`);
    const theirs = clicksOn("#theirs");
    expect(await filler.removeFile(NAME)).toBe(false);
    expect(theirs).not.toHaveBeenCalled();
  });

  it("once the page swapped out the upload it filled, takes off the only chip with the name, never one of two", async () => {
    const filler = await attached(UPLOAD);
    element("#r").remove();
    document.body.insertAdjacentHTML("beforeend", `<div><span>${NAME}</span><button id="theirs" type="button" aria-label="Remove file">×</button></div>`);
    const mine = clicksOn("#mine");
    const theirs = clicksOn("#theirs");
    expect(await filler.removeFile(NAME)).toBe(false);
    element("#theirs").parentElement!.remove();
    expect(await filler.removeFile(NAME)).toBe(true);
    expect([mine.mock.calls.length, theirs.mock.calls.length]).toEqual([1, 0]);
  });

  it("removes nothing when its chip has no remove control, or BenchQ attached no file of that name", async () => {
    const filler = await attached(`<div class="upload"><input id="r" type="file" aria-label="Resume/CV"><div><span>${NAME}</span><button type="button">Replace</button></div></div><div><span>someone-else.pdf</span><button type="button">Remove</button></div>`);
    const clicks = vi.fn();
    document.querySelectorAll("button").forEach((button) => button.addEventListener("click", clicks));
    expect(await filler.removeFile(NAME)).toBe(false);
    expect(await filler.removeFile("Priya - Data Engineer.pdf")).toBe(false);
    expect(clicks).not.toHaveBeenCalled();
  });

  it("uses the site's Remove button on Undo when the attached file replaced the upload", async () => {
    vi.stubGlobal("DataTransfer", FakeTransfer);
    const { filler, rescan } = setup('<div id="slot"><input type="file" id="r" required aria-label="Resume/CV"></div>');
    const upload = element("#r");
    Object.defineProperty(upload, "files", { get: () => [], set: () => undefined });
    upload.addEventListener("change", () => {
      element("#slot").innerHTML = `<span>${NAME}</span><button id="mine" type="button" aria-label="Remove file">×</button>`;
      element("#mine").addEventListener("click", () => { element("#slot").replaceChildren(upload); });
    });
    const { scanId, fields } = rescan();
    const fieldId = fields[0]!.id;
    expect((await filler.fill({ scanId, fieldId, current: "", write: { type: "file", name: NAME, mimeType: "application/pdf", data: btoa("%PDF-1.7") } })).status).toBe("filled");
    expect(filler.rejected(scanId, [fieldId])).toEqual([]);
    expect(await filler.flagged(scanId, [fieldId])).toEqual([]);
    expect(await filler.undo()).toEqual({ restored: 1, kept: 0, skipped: 0 });
    expect(document.querySelector("#mine")).toBeNull();
    expect(document.querySelector("#r")).toBe(upload);
  });

  it("prevents form submission when a tracked attachment's Remove button defaults to submit", async () => {
    const filler = await attached(`<form>${UPLOAD.replace('type="button" aria-label="Remove file"', "")}</form>`);
    const remove = element<HTMLButtonElement>("#mine");
    remove.setAttribute("aria-label", "Remove file");
    remove.addEventListener("click", () => queueMicrotask(() => remove.parentElement?.remove()));
    const submit = vi.fn((event: Event) => expect(event.defaultPrevented).toBe(true));
    document.querySelector("form")!.addEventListener("submit", submit);
    expect(await filler.removeFile(NAME)).toBe(true);
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe("taking back a fill another résumé made (07 Q24)", () => {
  it("puts back what the field held before BenchQ, while it still holds BenchQ's value", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="LinkedIn">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "https://linkedin.com/in/old" }, current: "" });
    const again = rescan();
    expect(await filler.takeBack({ scanId: again.scanId, fieldId: again.fields[0]!.id })).toBe(true);
    expect(element<HTMLInputElement>("#a").value).toBe("");
    expect(filler.undoCount()).toBe(0);
  });

  it("leaves a field the BDE changed since, and one BenchQ never filled", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="LinkedIn"><input id="b" aria-label="Phone">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "https://linkedin.com/in/old" }, current: "" });
    element<HTMLInputElement>("#a").value = "https://linkedin.com/in/mine";
    const again = rescan();
    expect(await filler.takeBack({ scanId: again.scanId, fieldId: again.fields[0]!.id })).toBe(false);
    expect(element<HTMLInputElement>("#a").value).toBe("https://linkedin.com/in/mine");
    expect(await filler.takeBack({ scanId: again.scanId, fieldId: again.fields[1]!.id })).toBe(false);
  });
});

describe("attaching the résumé's file (07 Q49–Q51)", () => {
  /** jsdom has no DataTransfer, and its upload takes only a FileList: the page's own list stands in for both. */
  class FakeTransfer {
    files: File[] = [];
    items = { add: (file: File) => { this.files.push(file); } };
  }

  function upload(html = `<input id="r" type="file" aria-label="Resume/CV">`) {
    vi.stubGlobal("DataTransfer", FakeTransfer);
    const made = setup(html);
    const input = element<HTMLInputElement>("#r");
    let held: File[] = [];
    Object.defineProperty(input, "files", { configurable: true, get: () => held, set: (next: File[]) => { held = [...next]; } });
    return { ...made, input, held: () => held, put: (files: File[]) => { held = files; } };
  }

  const write = { type: "file" as const, name: "Priya Shah - Java Developer.pdf", mimeType: "application/pdf", data: btoa("%PDF-1.7") };

  afterEach(() => { vi.unstubAllGlobals(); });

  it("writes no file the upload no longer takes: the page can change that after the scan (#148)", async () => {
    const { filler, rescan, input, held } = upload();
    const { scanId, fields } = rescan();
    input.accept = ".docx";
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" });
    expect(result).toEqual({ status: "failed", current: "", reason: "This upload doesn't take this kind of file." });
    expect(held()).toEqual([]);
  });

  it("puts the file on the upload, tells the page, and undo takes it off again", async () => {
    const { filler, rescan, input, held } = upload();
    const seen: string[] = [];
    input.addEventListener("change", () => seen.push("change"));
    const { scanId, fields } = rescan();
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" });
    expect(result).toEqual({ status: "filled", current: "Priya Shah - Java Developer.pdf" });
    expect(seen).toEqual(["change"]);
    expect([held()[0]!.type, held()[0]!.size]).toEqual(["application/pdf", 8]);
    expect(await filler.undo()).toEqual({ restored: 1, kept: 0, skipped: 0 });
    expect(held()).toEqual([]);
  });

  it("counts the file as on the form when the site takes it and swaps its upload for a chip naming it", async () => {
    const { filler, rescan, input, held } = upload(`<div id="box"><input id="r" type="file" aria-label="Resume/CV"></div>`);
    // As Ashby and Workday do: once the file is in, the input goes and a chip names the file.
    input.addEventListener("change", () => {
      const chip = document.createElement("span");
      chip.textContent = held()[0]!.name;
      element("#box").replaceChildren(chip);
    });
    const { scanId, fields } = rescan();
    expect(await filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" })).toEqual({ status: "filled", current: write.name });
    expect(filler.undoCount()).toBe(1);
    // The check once the run settles keeps it while the chip names it, and gives it up once the chip has gone.
    expect(filler.rejected(scanId, [fields[0]!.id])).toEqual([]);
    element("#box").replaceChildren();
    expect(filler.rejected(scanId, [fields[0]!.id])).toEqual([fields[0]!.id]);
  });

  it("keeps a file the site took, then emptied its upload for and shows as a chip", async () => {
    const { filler, rescan, input, held, put } = upload(`<div id="box"><input id="r" type="file" aria-label="Resume/CV"></div>`);
    input.addEventListener("change", () => {
      const chip = document.createElement("span");
      chip.textContent = held()[0]!.name;
      element("#box").append(chip);
      put([]);
    });
    const { scanId, fields } = rescan();
    expect((await filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" })).status).toBe("filled");
    expect(filler.rejected(scanId, [fields[0]!.id])).toEqual([]);
  });

  it("knows its file in a chip that writes the name its own way: underscores, cut short, or with its size", () => {
    const name = "Priya Shah - Java Developer.pdf";
    expect(namesFile("Priya_Shah_-_Java_Developer.pdf", name)).toBe(true);
    expect(namesFile("Priya Shah - Java Developer.pdf (120 KB)", name)).toBe(true);
    expect(namesFile("Priya Shah - Java Dev….pdf", name)).toBe(true);
    expect(namesFile("Priya Shah - Data Engineer.pdf", name)).toBe(false);
    expect(namesFile("Resume.pdf", name)).toBe(false);
  });

  it("waits for the chip of a site that sends the file to its server before it shows it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { filler, rescan, input, put } = upload(`<div id="box"><input id="r" type="file" aria-label="Resume/CV"></div>`);
    input.addEventListener("change", () => {
      put([]);
      setTimeout(() => { element("#box").insertAdjacentHTML("beforeend", `<span>${write.name.replace(/ /g, "_")}</span>`); }, 1500);
    });
    const { scanId, fields } = rescan();
    const result = filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toEqual({ status: "filled", current: write.name });
    vi.useRealTimers();
  });

  it("says the form doesn't show a file no input holds and no chip names, once the wait is over, and takes nothing back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { filler, rescan, input } = upload(`<div id="box"><input id="r" type="file" aria-label="Resume/CV"></div>`);
    input.addEventListener("change", () => {
      Object.defineProperty(input, "files", { configurable: true, get: () => [] });
      element("#box").replaceChildren();
    });
    const { scanId, fields } = rescan();
    const result = filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" });
    await vi.advanceTimersByTimeAsync(3500);
    expect(await result).toMatchObject({ status: "failed", reason: "The form doesn't show this file. Check it's attached, or attach it again." });
    expect(filler.undoCount()).toBe(0);
    vi.useRealTimers();
  });

  it("puts back the file that was there when the upload doesn't take it", async () => {
    const { filler, rescan, input, held, put } = upload();
    const mine = new File(["mine"], "mine.pdf", { type: "application/pdf" });
    put([mine]);
    Object.defineProperty(input, "files", { configurable: true, get: () => held(), set: () => undefined });
    const { scanId, fields } = rescan();
    expect(await filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "mine.pdf" })).toEqual({ status: "failed", current: "mine.pdf" });
    expect(held()).toEqual([mine]);
  });

  it("keeps a file the BDE put on after BenchQ's", async () => {
    const { filler, rescan, put } = upload();
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write, current: "" });
    put([new File(["theirs"], "theirs.pdf")]);
    expect(await filler.undo()).toEqual({ restored: 0, kept: 1, skipped: 0 });
  });
});

describe("filling", () => {
  it("writes text, fires the events a page listens for, and reports what stuck", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="Name">`);
    const seen: string[] = [];
    for (const type of ["input", "change", "blur", "focusout"]) element("#a").addEventListener(type, () => seen.push(type));
    const { scanId, fields } = rescan();
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "Priya" }, current: "" });
    expect(result).toEqual({ status: "filled", current: "Priya" });
    expect(element<HTMLInputElement>("#a").value).toBe("Priya");
    expect(seen).toEqual(["input", "change", "blur", "focusout"]);
  });

  it("writes a phone number again its other ways when the form won't take or pass it as written", async () => {
    // The ways a phone number's row sends along with it (`phoneWays`): only those are tried.
    const OTHER_WAYS: Record<string, string[]> = {
      "98765 43210": ["9876543210", "+91 98765 43210", "+919876543210", "919876543210"],
      "+91 98765 43210": ["+919876543210", "919876543210", "98765 43210", "9876543210"],
    };
    const write = (value: string) => ({ type: "text" as const, value, also: OTHER_WAYS[value] });
    // A number box drops "98765 43210" whole: its digits go in.
    const numbers = setup(`<input id="a" type="number" aria-label="WhatsApp number">`);
    let scanned = numbers.rescan();
    expect(await numbers.filler.fill({ scanId: scanned.scanId, fieldId: scanned.fields[0]!.id, write: write("98765 43210"), current: "" }))
      .toEqual({ status: "filled", current: "9876543210" });
    // A box whose own rule takes digits only.
    const pattern = setup(`<input id="a" type="tel" pattern="[0-9]{10}" aria-label="Mobile">`);
    scanned = pattern.rescan();
    expect(await pattern.filler.fill({ scanId: scanned.scanId, fieldId: scanned.fields[0]!.id, write: write("98765 43210"), current: "" }))
      .toEqual({ status: "filled", current: "9876543210" });
    // One that wants the "+" kept, without the spaces.
    const plus = setup(`<input id="a" type="tel" pattern="\\+[0-9]{12}" aria-label="Mobile">`);
    scanned = plus.rescan();
    expect(await plus.filler.fill({ scanId: scanned.scanId, fieldId: scanned.fields[0]!.id, write: write("+91 98765 43210"), current: "" }))
      .toEqual({ status: "filled", current: "+919876543210" });
    // A site whose own check takes only the digits with the code: the other ways the panel sent are tried in turn.
    const site = setup(`<input id="a" type="tel" aria-label="Phone number">`);
    element("#a").addEventListener("input", (event) => {
      const input = event.currentTarget as HTMLInputElement;
      input.setAttribute("aria-invalid", String(!/^\d{12}$/.test(input.value)));
    });
    scanned = site.rescan();
    const ways = { type: "text" as const, value: "98765 43210", also: ["9876543210", "+91 98765 43210", "+919876543210", "919876543210"] };
    expect(await site.filler.fill({ scanId: scanned.scanId, fieldId: scanned.fields[0]!.id, write: ways, current: "" }))
      .toEqual({ status: "filled", current: "919876543210" });
    // A number its rule takes as written stays as written; text that isn't a number is never rewritten.
    const plain = setup(`<input id="a" type="tel" aria-label="Mobile">`);
    scanned = plain.rescan();
    expect(await plain.filler.fill({ scanId: scanned.scanId, fieldId: scanned.fields[0]!.id, write: write("+91 98765 43210"), current: "" }))
      .toEqual({ status: "filled", current: "+91 98765 43210" });
  });

  it("never rewrites a value no other ways came with: a salary keeps its point (#148's review)", async () => {
    // A number box with the default whole-number step fails "85000.5": it stays as written, never "850005".
    const { filler, rescan } = setup(`<input id="a" type="number" aria-label="Expected salary">`);
    const { scanId, fields } = rescan();
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "85000.5" }, current: "" });
    expect(element<HTMLInputElement>("#a").value).toBe("85000.5");
    expect(result.current).toBe("85000.5");
  });

  it("writes past a framework's value tracker", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="Name">`);
    const input = element<HTMLInputElement>("#a");
    const tracked: string[] = [];
    Object.defineProperty(input, "value", {
      configurable: true,
      get() { return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.get!.call(this); },
      set(next: string) { tracked.push(next); },
    });
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "Priya" }, current: "" });
    expect(tracked).toEqual([]);
    expect(input.value).toBe("Priya");
  });

  it("leaves a field that changed after the review", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="Name">`);
    const { scanId, fields } = rescan();
    element<HTMLInputElement>("#a").value = "Typed by the BDE";
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "Priya" }, current: "" });
    expect(result).toEqual({ status: "changed", current: "Typed by the BDE" });
    expect(element<HTMLInputElement>("#a").value).toBe("Typed by the BDE");
  });

  it("stops at a field that's gone", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="Name">`);
    const { scanId, fields } = rescan();
    element("#a").remove();
    expect((await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "x" }, current: "" })).status).toBe("stale");
  });

  it("puts back what a field held when the page refuses the new value", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="Name" value="old">`);
    element<HTMLInputElement>("#a").addEventListener("input", (event) => { (event.target as HTMLInputElement).value = "mangled"; }, { once: true });
    const { scanId, fields } = rescan();
    expect(await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "new" }, current: "old" })).toEqual({ status: "failed", current: "old" });
    expect(element<HTMLInputElement>("#a").value).toBe("old");
  });

  it("reports a value the page refused", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="Name">`);
    element<HTMLInputElement>("#a").addEventListener("input", (event) => { (event.target as HTMLInputElement).value = ""; });
    const { scanId, fields } = rescan();
    expect((await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "x" }, current: "" })).status).toBe("failed");
  });

  it.each([["(602) 555-0189"], ["+1 602 555 0189"]])("accepts a number the page reformats to %s", async (shown) => {
    const { filler, rescan } = setup(`<input id="a" type="text" aria-label="Phone">`);
    element<HTMLInputElement>("#a").addEventListener("input", (event) => { (event.target as HTMLInputElement).value = shown; });
    const { scanId, fields } = rescan();
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "6025550189" }, current: "" });
    expect(result).toEqual({ status: "filled", current: shown });
  });

  it("selects an option, and fires change on the select", async () => {
    const { filler, rescan } = setup(`<select id="s" aria-label="s"><option value="">Select</option><option value="1">Yes</option><option value="0">No</option></select>`);
    const change = vi.fn();
    element("#s").addEventListener("change", change);
    const { scanId, fields } = rescan();
    const field = fields[0]!;
    const optionId = field.options.find(({ label }) => label === "No")!.id;
    expect((await filler.fill({ scanId, fieldId: field.id, write: { type: "option", optionId }, current: "" })).status).toBe("filled");
    expect(element<HTMLSelectElement>("#s").value).toBe("0");
    expect(change).toHaveBeenCalled();
  });

  it.each([
    ["Email", "ada.l@example.test", "adal@example.test", "failed"],
    ["Email", "é@example.test", "ø@example.test", "failed"],
    ["Work sample URL", "https://example.test/a/b", "https://example.test/ab", "failed"],
    ["Salary", "85000.50", "8500050", "failed"],
    ["Phone", "+44 1234567890", "+91 1234567890", "failed"],
    ["Expected salary", "95000.50", "95,000.50", "filled"],
    ["Start date", "11/20/2026", "11-20-2026", "filled"],
  ])("verifies %s after the form converts %s to %s", async (label, wanted, shown, status) => {
    const { filler, rescan } = setup('<input id="masked">');
    const input = element<HTMLInputElement>("#masked");
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => { input.value = shown; }, { once: true });
    const { scanId, fields } = rescan();
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: wanted }, current: "" });
    expect(result).toEqual({ status, current: status === "filled" ? shown : "" });
  });

  it("leaves a select untouched when the site recycles a state's option for another country", async () => {
    const { filler, rescan } = setup('<select><option value="">Select</option><option value="vic" label="Victoria"></option></select>');
    const { scanId, fields } = rescan();
    const option = fields[0]!.options[0]!;
    expect(option.label).toBe("Victoria");
    element<HTMLOptionElement>("option:last-child").value = "different-region";
    expect((await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "option", optionId: option.id }, current: "" })).status).toBe("stale");
    expect(element<HTMLSelectElement>("select").value).toBe("");
  });

  it("clicks a radio, so a framework sees the choice", async () => {
    const { filler, rescan } = setup(`<input type="radio" name="r" id="y" aria-label="Yes"><input type="radio" name="r" id="n" aria-label="No">`);
    const click = vi.fn();
    element("#n").addEventListener("click", click);
    const { scanId, fields } = rescan();
    const field = fields[0]!;
    await filler.fill({ scanId, fieldId: field.id, write: { type: "option", optionId: "o1" }, current: "" });
    expect(element<HTMLInputElement>("#n").checked).toBe(true);
    expect(click).toHaveBeenCalled();
  });

  it("checks and unchecks a checkbox", async () => {
    const { filler, rescan } = setup(`<input type="checkbox" id="c" aria-label="Relocate">`);
    let { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "check", checked: true }, current: "" });
    expect(element<HTMLInputElement>("#c").checked).toBe(true);
    ({ scanId, fields } = rescan());
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "check", checked: false }, current: "Checked" });
    expect(element<HTMLInputElement>("#c").checked).toBe(false);
  });
});

describe("a group of checkboxes", () => {
  const html = `<input type="checkbox" name="w" id="a" aria-label="Email"><input type="checkbox" name="w" id="b" aria-label="Phone"><input type="checkbox" name="w" id="c" aria-label="Text">`;

  it("checks every option asked for", async () => {
    const { filler, rescan } = setup(html);
    const { scanId, fields } = rescan();
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "check", checked: true, optionIds: ["o0", "o2"] }, current: "" });
    expect(result).toEqual({ status: "filled", current: "Email, Text" });
    expect(["#a", "#b", "#c"].map((id) => element<HTMLInputElement>(id).checked)).toEqual([true, false, true]);
  });

  it("reports the whole write as failed when one box won't stay checked", async () => {
    const { filler, rescan } = setup(html);
    const { scanId, fields } = rescan();
    element("#c").addEventListener("click", (event) => event.preventDefault());
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "check", checked: true, optionIds: ["o0", "o2"] }, current: "" });
    expect(result.status).toBe("failed");
  });
});

describe("the late check", () => {
  it("finds a value the page reset after filling", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A"><input id="b" aria-label="B">`);
    const { scanId, fields } = rescan();
    const [a, b] = fields as [typeof fields[0], typeof fields[0]];
    await filler.fill({ scanId, fieldId: a.id, write: { type: "text", value: "one" }, current: "" });
    await filler.fill({ scanId, fieldId: b.id, write: { type: "text", value: "two" }, current: "" });
    element<HTMLInputElement>("#a").value = "";
    expect(filler.rejected(scanId, [a.id, b.id])).toEqual([a.id]);
    expect(filler.undoCount()).toBe(1);
  });

  it("ignores an older run's field the BDE has since edited", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A">`);
    const first = rescan();
    const fieldId = first.fields[0]!.id;
    await filler.fill({ scanId: first.scanId, fieldId, write: { type: "text", value: "one" }, current: "" });
    element<HTMLInputElement>("#a").value = "edited";
    const second = rescan();
    expect(filler.rejected(second.scanId, [fieldId])).toEqual([]);
  });
});

describe("what the form flagged", () => {
  it("finds a field the form marked invalid and takes its value back", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A"><input id="b" aria-label="B">`);
    const { scanId, fields } = rescan();
    const [a, b] = fields as [typeof fields[0], typeof fields[0]];
    await filler.fill({ scanId, fieldId: a.id, write: { type: "text", value: "one" }, current: "" });
    await filler.fill({ scanId, fieldId: b.id, write: { type: "text", value: "two" }, current: "" });
    element("#a").setAttribute("aria-invalid", "true");
    expect(await filler.flagged(scanId, [a.id, b.id])).toEqual([a.id]);
    expect(element<HTMLInputElement>("#a").value).toBe("");
    expect(element<HTMLInputElement>("#b").value).toBe("two");
    expect(filler.undoCount()).toBe(1);
  });

  it("uses the browser's own checks", async () => {
    const { filler, rescan } = setup(`<input id="a" type="email" aria-label="Email">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "not an email" }, current: "" });
    expect(await filler.flagged(scanId, [fields[0]!.id])).toEqual([fields[0]!.id]);
  });

  it("leaves a good value alone", async () => {
    const { filler, rescan } = setup(`<input id="a" required aria-label="A" aria-invalid="false">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "one" }, current: "" });
    expect(await filler.flagged(scanId, [fields[0]!.id])).toEqual([]);
    expect(element<HTMLInputElement>("#a").value).toBe("one");
    expect(filler.undoCount()).toBe(1);
  });

  it("doesn't judge one radio of a required group", async () => {
    const radio = (text: string) => `<label><input type="radio" name="shift" required>${text}</label>`;
    const { filler, rescan } = setup(`<fieldset><legend>Shift</legend>${radio("Day")}${radio("Night")}</fieldset>`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "option", optionId: "o1" }, current: "" });
    expect(await filler.flagged(scanId, [fields[0]!.id])).toEqual([]);
  });

  it("goes by the form's mark on a custom dropdown, whose search box is empty once picked", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes", "No"] });
    await filler.openChoices(request);
    await filler.pickChoice({ ...request, optionId: "c1" });
    const box = element<HTMLInputElement>("[role='combobox']");
    box.required = true;
    expect(await filler.flagged(1, [request.fieldId])).toEqual([]);
    box.setAttribute("aria-invalid", "true");
    expect(await filler.flagged(1, [request.fieldId])).toEqual([request.fieldId]);
  });

  it("ignores an older run's fields", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A">`);
    const first = rescan();
    const fieldId = first.fields[0]!.id;
    await filler.fill({ scanId: first.scanId, fieldId, write: { type: "text", value: "one" }, current: "" });
    element("#a").setAttribute("aria-invalid", "true");
    expect(await filler.flagged(rescan().scanId, [fieldId])).toEqual([]);
  });
});

describe("going to a field", () => {
  const scrolled = vi.fn();
  const ringed = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = scrolled;
    Element.prototype.animate = ringed;
  });

  it("brings it into view, rings it and focuses it, without touching the form", () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A"><input id="b" aria-label="B">`);
    const { scanId, fields } = rescan();
    const before = document.body.innerHTML;
    expect(filler.focusField({ scanId, fieldId: fields[1]!.id })).toBe(true);
    expect(scrolled.mock.contexts[0]).toBe(element("#b"));
    expect(ringed.mock.contexts[0]).toBe(element("#b"));
    expect(document.activeElement).toBe(element("#b"));
    expect(document.body.innerHTML).toBe(before);
  });

  it("shows a hidden control through what wraps it", () => {
    const radio = (text: string) => `<label><span data-hidden><input type="radio" name="shift"></span>${text}</label>`;
    const { filler, rescan } = setup(`<fieldset><legend>Shift</legend>${radio("Day")}${radio("Night")}</fieldset>`);
    const { scanId, fields } = rescan();
    expect(filler.focusField({ scanId, fieldId: fields[0]!.id })).toBe(true);
    expect(scrolled.mock.contexts[0]).toBe(element("label"));
  });

  it("says so when the page has moved on", () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A">`);
    const { fields } = rescan();
    expect(filler.focusField({ scanId: 99, fieldId: fields[0]!.id })).toBe(false);
    element("#a").remove();
    expect(filler.focusField({ scanId: 1, fieldId: fields[0]!.id })).toBe(false);
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe("undo", () => {
  it("restores what a field held", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A" value="before">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "after" }, current: "before" });
    expect(await filler.undo()).toEqual({ restored: 1, kept: 0, skipped: 0 });
    expect(element<HTMLInputElement>("#a").value).toBe("before");
    expect(filler.undoCount()).toBe(0);
  });

  it("keeps what the BDE typed since", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A" value="before">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "after" }, current: "before" });
    element<HTMLInputElement>("#a").value = "typed";
    expect(await filler.undo()).toEqual({ restored: 0, kept: 1, skipped: 0 });
    expect(element<HTMLInputElement>("#a").value).toBe("typed");
  });

  it("restores a select and a radio group", async () => {
    const { filler, rescan } = setup(`<select id="s" aria-label="s"><option value="1" selected>Yes</option><option value="0">No</option></select>
      <input type="radio" name="r" id="y" aria-label="Yes" checked><input type="radio" name="r" id="n" aria-label="No">`);
    const { scanId, fields } = rescan();
    const [select, radio] = fields as [typeof fields[0], typeof fields[0]];
    await filler.fill({ scanId, fieldId: select.id, write: { type: "option", optionId: select.options[1]!.id }, current: "Yes" });
    await filler.fill({ scanId, fieldId: radio.id, write: { type: "option", optionId: "o1" }, current: radio.current });
    await filler.undo();
    expect(element<HTMLSelectElement>("#s").value).toBe("1");
    expect(element<HTMLInputElement>("#y").checked).toBe(true);
  });

  it("counts a field that's gone as kept", async () => {
    const { filler, rescan } = setup(`<input id="a" aria-label="A">`);
    const { scanId, fields } = rescan();
    await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "x" }, current: "" });
    element("#a").remove();
    expect(await filler.undo()).toEqual({ restored: 0, kept: 1, skipped: 0 });
  });
});

type DropdownOptions = { options: string[]; searchOnly?: boolean; filters?: boolean; lookupMs?: number; ignoresKeyboard?: boolean; selected?: string };

/** A dropdown shaped like the ones on Greenhouse: the value sits beside the input, and options exist only while open. */
function dropdown({ options, searchOnly = false, filters = false, lookupMs = 0, ignoresKeyboard = false, selected }: DropdownOptions) {
  document.body.innerHTML = `<label id="l">Do you need sponsorship?</label><div class="select__container"><div class="select__control">
    ${selected ? `<div class="select__single-value">${selected}</div>` : `<div class="select__placeholder">Select...</div>`}
    <input class="select__input" id="c" role="combobox" aria-labelledby="l" aria-expanded="false"></div></div>`;
  const input = element<HTMLInputElement>("#c");
  const container = element(".select__container");
  const control = element(".select__control");
  const closeMenu = () => {
    element(".select__menu")?.remove();
    input.setAttribute("aria-expanded", "false");
  };
  const showMenu = (labels: string[]) => {
    closeMenu();
    const menu = document.createElement("div");
    menu.className = "select__menu";
    input.setAttribute("aria-expanded", "true");
    for (const label of labels) {
      const option = document.createElement("div");
      option.setAttribute("role", "option");
      option.textContent = label;
      option.addEventListener("click", () => {
        control.querySelector(".select__placeholder, .select__single-value")?.remove();
        const value = document.createElement("div");
        value.className = "select__single-value";
        value.textContent = label;
        control.prepend(value);
        input.value = "";
        closeMenu();
      });
      menu.appendChild(option);
    }
    container.appendChild(menu);
  };
  const open = () => showMenu(searchOnly ? [] : options);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" && !ignoresKeyboard) open();
    if (event.key === "Escape") closeMenu();
  });
  control.addEventListener("mousedown", open);
  const search = () => showMenu(options.filter((label) => label.includes(input.value)));
  input.addEventListener("input", () => {
    if (!searchOnly && !filters) return;
    if (lookupMs > 0) setTimeout(search, lookupMs);
    else search();
  });
}

function setupDropdown(options: DropdownOptions) {
  let registry: Registry | null = null;
  const filler = createFiller(() => registry);
  dropdown(options);
  const result = scanDocument(document, 1, true);
  registry = result.registry;
  const request = { scanId: 1, fieldId: result.scan.fields[0]!.id, current: result.scan.fields[0]!.current, search: "" };
  return { filler, request, field: result.scan.fields[0]! };
}

describe("installing the page script", () => {
  const scope = globalThis as { __benchqAutofill?: { version: string; marker?: string } };

  afterEach(() => {
    delete scope.__benchqAutofill;
    vi.resetModules();
  });

  it("stays put on the next scan, keeping what it knows", async () => {
    await import("./index");
    scope.__benchqAutofill!.marker = "still here";
    vi.resetModules();
    await import("./index");
    expect(scope.__benchqAutofill?.marker).toBe("still here");
  });

  it("replaces an older build left in a tab across an update", async () => {
    scope.__benchqAutofill = { version: "old", marker: "stale" };
    await import("./index");
    expect(scope.__benchqAutofill?.marker).toBeUndefined();
    expect(scope.__benchqAutofill?.version).toBe(__PAGE_BUILD__);
  });
});

describe("custom dropdowns", () => {
  it("scans one without opening it", () => {
    const { field } = setupDropdown({ options: ["Yes", "No"] });
    expect(field).toMatchObject({ kind: "combobox", label: "Do you need sponsorship?", current: "", options: [] });
    expect(element(".select__menu")).toBeNull();
  });

  it("opens it, lists the options, and picks one", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes", "No"] });
    const list = await filler.openChoices(request);
    expect(list).toEqual({ status: "open", options: [{ id: "c0", label: "Yes" }, { id: "c1", label: "No" }] });
    expect(await filler.pickChoice({ ...request, optionId: "c1" })).toEqual({ status: "filled", current: "No" });
    expect(element(".select__single-value").textContent).toBe("No");
  });

  it("falls back to the mouse when the keyboard doesn't open it", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes", "No"], ignoresKeyboard: true });
    expect((await filler.openChoices(request)).status).toBe("open");
  });

  it("types into a list that opens empty", async () => {
    const { filler, request } = setupDropdown({ options: ["Phoenix, Arizona", "Dallas, Texas"], searchOnly: true });
    const list = await filler.openChoices({ ...request, search: "Phoenix" });
    expect(list).toEqual({ status: "open", options: [{ id: "c0", label: "Phoenix, Arizona" }] });
  });

  it("searches a list for what it isn't showing", async () => {
    const { filler, request } = setupDropdown({ options: ["Rice University", "Yale University"], filters: true });
    await filler.openChoices(request);
    const list = await filler.searchChoices({ ...request, search: "Rice" });
    expect(list).toEqual({ status: "open", options: [{ id: "c0", label: "Rice University" }] });
    expect(await filler.pickChoice({ ...request, optionId: "c0" })).toEqual({ status: "filled", current: "Rice University" });
  });

  it("doesn't take the old list for a slow search's answer", async () => {
    const { filler, request } = setupDropdown({ options: ["Rice University", "Yale University"], filters: true, lookupMs: 200 });
    await filler.openChoices(request);
    const list = await filler.searchChoices({ ...request, search: "Yale" });
    expect(list).toEqual({ status: "open", options: [{ id: "c0", label: "Yale University" }] });
  });

  it("closes the list untouched, clearing any search", async () => {
    const { filler, request } = setupDropdown({ options: ["Dallas, Texas"], searchOnly: true });
    await filler.openChoices({ ...request, search: "Dal" });
    filler.closeChoices(request);
    expect(element(".select__menu")).toBeNull();
    expect(element<HTMLInputElement>("#c").value).toBe("");
    expect(element(".select__single-value")).toBeNull();
  });

  it("leaves one that changed after the review", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes"] });
    expect((await filler.openChoices({ ...request, current: "Something else" })).status).toBe("changed");
  });

  it("stops at one that's gone", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes"] });
    element("#c").remove();
    expect((await filler.openChoices(request)).status).toBe("stale");
    expect((await filler.pickChoice({ ...request, optionId: "c0" })).status).toBe("stale");
  });

  it("accepts a dialling code shown for its country", async () => {
    const { filler, request } = setupDropdown({ options: ["United States +1"] });
    await filler.openChoices(request);
    element("[role='option']").addEventListener("click", () => {
      const shown = element(".select__single-value");
      shown.textContent = "";
      shown.append(document.createTextNode("+"), document.createTextNode("1"));
    });
    expect(await filler.pickChoice({ ...request, optionId: "c0" })).toEqual({ status: "filled", current: "+1" });
  });

  it("reads a value split by the marker server rendering leaves", () => {
    const { field } = setupDropdown({ options: ["United States +1"], selected: "+<!-- -->1" });
    expect(field.current).toBe("+1");
  });

  it.each([["No sponsorship", "No"], ["India +91", "+9"], ["C++", "C"]])("rejects a dropdown showing only part of %s", async (label, changedTo) => {
    const { filler, request } = setupDropdown({ options: [label] });
    await filler.openChoices(request);
    element("[role='option']").addEventListener("click", () => { element(".select__single-value").textContent = changedTo; });
    expect((await filler.pickChoice({ ...request, optionId: "c0" })).status).toBe("failed");
  });

  it("leaves a dropdown that someone edited while the panel was matching its options", async () => {
    const { filler, request } = setupDropdown({ options: ["Dallas", "Austin"] });
    await filler.openChoices(request);
    element<HTMLInputElement>("#c").value = "Houston";
    expect(await filler.pickChoice({ ...request, optionId: "c0" })).toEqual({ status: "changed", current: "Houston" });
    filler.closeChoices(request);
    expect(element<HTMLInputElement>("#c").value).toBe("Houston");
  });

  it("rejects an option whose DOM node now represents a different answer", async () => {
    const { filler, request } = setupDropdown({ options: ["Dallas"] });
    await filler.openChoices(request);
    element("[role='option']").textContent = "Boston";
    expect((await filler.pickChoice({ ...request, optionId: "c0" })).status).toBe("stale");
  });

  it("reports a pick the page refused", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes"] });
    await filler.openChoices(request);
    element(".select__menu").addEventListener("click", (event) => event.stopPropagation(), true);
    expect((await filler.pickChoice({ ...request, optionId: "c0" })).status).toBe("failed");
    expect(filler.undoCount()).toBe(0);
    expect(element(".select__menu")).toBeNull();
  });

  it("puts back an earlier choice on undo", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes", "No"], selected: "Yes" });
    await filler.openChoices(request);
    await filler.pickChoice({ ...request, optionId: "c1" });
    expect(await filler.undo()).toEqual({ restored: 1, kept: 0, skipped: 0 });
    expect(element(".select__single-value").textContent).toBe("Yes");
  });

  it("empties one that was blank with its own clear button", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes", "No"] });
    await filler.openChoices(request);
    await filler.pickChoice({ ...request, optionId: "c0" });
    const clear = document.createElement("div");
    clear.className = "select__clear-indicator";
    clear.addEventListener("mousedown", () => element(".select__single-value").remove());
    element(".select__control").append(clear);
    expect(await filler.undo()).toEqual({ restored: 1, kept: 0, skipped: 0 });
    expect(element(".select__single-value")).toBeNull();
  });

  it("says when one that was blank can't be emptied", async () => {
    const { filler, request } = setupDropdown({ options: ["Yes", "No"] });
    await filler.openChoices(request);
    await filler.pickChoice({ ...request, optionId: "c0" });
    expect(await filler.undo()).toEqual({ restored: 0, kept: 0, skipped: 1 });
  });
});

describe("reading a scanned form", () => {
  const registryOf = (html: string) => scan(html).registry;

  it("reads what each field holds now", () => {
    const registry = registryOf(`<input aria-label="City"><select aria-label="State"><option value="">Select</option><option>Texas</option></select>`);
    expect(readFields(document, registry)).toEqual({ scanId: 1, values: { f0: "", f1: "" }, moved: false });
    element<HTMLInputElement>("input").value = "Dallas";
    element<HTMLSelectElement>("select").selectedIndex = 1;
    expect(readFields(document, registry)).toEqual({ scanId: 1, values: { f0: "Dallas", f1: "Texas" }, moved: false });
  });

  it("reads radios and checkboxes", () => {
    const registry = registryOf(`<fieldset><legend>Remote?</legend>
      <label><input type="radio" name="r"> Yes</label><label><input type="radio" name="r"> No</label></fieldset>
      <label><input type="checkbox" name="c"> Text me</label>`);
    document.querySelectorAll<HTMLInputElement>("input")[1]!.checked = true;
    document.querySelectorAll<HTMLInputElement>("input")[2]!.checked = true;
    expect(readFields(document, registry).values).toEqual({ f0: "No", f1: "Checked" });
  });

  it("never reads a password", () => {
    const registry = registryOf(`<input type="password" aria-label="Password" value="secret">`);
    expect(readFields(document, registry).values).toEqual({ f0: "" });
  });

  it("gives an upload's file name and nothing of the file", () => {
    const registry = registryOf(`<input type="file" aria-label="Resume">`);
    expect(readFields(document, registry).values).toEqual({ f0: "" });
    Object.defineProperty(element("input"), "files", { value: [new File(["contents"], "priya-resume.pdf")] });
    expect(readFields(document, registry).values).toEqual({ f0: "priya-resume.pdf" });
  });

  it("names every file of a multiple upload", () => {
    const registry = registryOf(`<input type="file" multiple aria-label="Documents">`);
    Object.defineProperty(element("input"), "files", { value: [new File(["a"], "one.pdf"), new File(["b"], "two.pdf")] });
    expect(readFields(document, registry).values).toEqual({ f0: "one.pdf, two.pdf" });
  });

  it("doesn't change the page", () => {
    const registry = registryOf(`<input aria-label="City" value="Dallas">`);
    const before = document.body.innerHTML;
    readFields(document, registry);
    expect(document.body.innerHTML).toBe(before);
  });

  it("stays put when only values change", () => {
    const registry = registryOf(`<input aria-label="City">`);
    element<HTMLInputElement>("input").value = "Dallas";
    expect(readFields(document, registry).moved).toBe(false);
  });

  it("notices a field that arrives", () => {
    const registry = registryOf(`<input aria-label="City">`);
    document.body.insertAdjacentHTML("beforeend", `<input aria-label="State">`);
    expect(readFields(document, registry).moved).toBe(true);
  });

  it("notices a field that goes", () => {
    const registry = registryOf(`<input aria-label="City"><input aria-label="State">`);
    element("input").remove();
    expect(readFields(document, registry).moved).toBe(true);
  });

  it("notices a field that's hidden, and one that's replaced by another", () => {
    const registry = registryOf(`<div><input aria-label="City"></div>`);
    element("div").setAttribute("data-hidden", "");
    expect(readFields(document, registry).moved).toBe(true);
    const swapped = registryOf(`<input aria-label="City">`);
    element("input").replaceWith(document.createElement("input"));
    expect(readFields(document, swapped).moved).toBe(true);
  });

  it("notices a dropdown getting new options, like states once a country is picked", () => {
    const registry = registryOf(`<select aria-label="State"><option value="">Select</option></select>`);
    element("select").insertAdjacentHTML("beforeend", `<option>Texas</option>`);
    expect(readFields(document, registry).moved).toBe(true);
  });

  it("notices a new option in a group of radios", () => {
    const registry = registryOf(`<fieldset><legend>Remote?</legend><label><input type="radio" name="r"> Yes</label></fieldset>`);
    element("fieldset").insertAdjacentHTML("beforeend", `<label><input type="radio" name="r"> No</label>`);
    expect(readFields(document, registry).moved).toBe(true);
  });

  it.each(["rename", "disable", "replace"])("notices native option changes with the same option count (%s)", change => {
    const registry = registryOf('<select><optgroup><option value="1">Texas</option></optgroup></select>');
    const option = element<HTMLOptionElement>("option");
    if (change === "rename") option.label = "Ontario";
    if (change === "disable") element<HTMLOptGroupElement>("optgroup").disabled = true;
    if (change === "replace") option.replaceWith(option.cloneNode(true));
    expect(readFields(document, registry).moved).toBe(true);
  });
});

describe("a label wrapped around its whole question", () => {
  const LEVER_UPLOAD = (mark = "") => `<li class="application-question resume"><label>
    <div class="application-label">Resume/CV${mark}</div>
    <div class="application-field">
      <a href="#" class="visible-resume-upload"><svg></svg><span class="filename"></span><span class="default-label">ATTACH RESUME/CV</span>
        <input id="resume-upload-input" name="resume" tabindex="-1" type="file"></a>
      <span class="resume-upload-failure" style="display: none"><div>Couldn't auto-read resume.</div></span>
      <span class="resume-upload-working" style="display: none"><div>Analyzing resume...</div></span>
      <span class="resume-upload-success" style="display: none"><div>Success!</div></span>
    </div></label></li>`;

  it("reads Lever's upload as its question, not its button or status messages", () => {
    expect(labelled(LEVER_UPLOAD())).toEqual(["Resume/CV"]);
  });

  it("still sees it's required", () => {
    expect(scan(LEVER_UPLOAD(`<span class="required">✱</span>`)).scan.fields[0]).toMatchObject({ label: "Resume/CV", required: true });
    expect(scan(LEVER_UPLOAD()).scan.fields[0]?.required).toBe(false);
  });

  it("leaves out what follows the control", () => {
    expect(labelled(`<label><div>Phone</div><div><input><span>We only call about this job</span></div></label>`)).toEqual(["Phone"]);
  });

  it("finds wording inside the same part as the control", () => {
    expect(labelled(`<label><span>Email <input></span></label>`)).toEqual(["Email"]);
  });

  it("falls back on what follows when nothing comes before", () => {
    expect(labelled(`<label><input> Email</label>`)).toEqual(["Email"]);
  });

  it("leaves a label beside the control alone", () => {
    expect(labelled(`<label for="a">Email <em>(work)</em></label><input id="a">`)).toEqual(["Email (work)"]);
  });

  it("still reads a checkbox's label after it", () => {
    expect(labelled(`<label><span>Consent</span><input type="checkbox"> I agree to be contacted</label>`)).toEqual(["Consent I agree to be contacted"]);
  });
});

describe("text a person can't see", () => {
  it("stays out of a label", () => {
    expect(labelled(`<label for="a">Email<span style="display: none">This field is required</span></label><input id="a">`)).toEqual(["Email"]);
  });

  it("doesn't make a field required", () => {
    expect(scan(`<label for="a">Email <span style="display: none">Required</span></label><input id="a">`).scan.fields[0]?.required).toBe(false);
  });

  it("still names a field from a hidden element it points at", () => {
    expect(labelled(`<span id="a" style="display: none">Email</span><input aria-labelledby="a">`)).toEqual(["Email"]);
  });

  it("keeps text only screen readers get: it's still shown to them", () => {
    expect(labelled(`<label for="a"><span style="position: absolute; clip: rect(0 0 0 0)">Email</span></label><input id="a">`)).toEqual(["Email"]);
  });
});

describe("an upload that doesn't say what it's for", () => {
  const GREENHOUSE_UPLOAD = (id: string, name: string, required: boolean) => `<div role="group" aria-labelledby="upload-label-${id}" aria-required="${required}" class="file-upload">
    <div id="upload-label-${id}" class="label upload-label">${name}${required ? `<span class="required">*</span>` : ""}</div>
    <div class="file-upload__wrapper"><div class="button-container"><div><button type="button">Attach</button>
      <label class="visually-hidden" for="${id}">Attach</label><input id="${id}" class="visually-hidden" type="file"></div></div>
    <p>Accepted file types: pdf, doc, docx, txt, rtf</p></div></div>`;

  it("goes by the group around it, as Greenhouse names them", () => {
    const { fields } = scan(GREENHOUSE_UPLOAD("resume", "Resume/CV", true) + GREENHOUSE_UPLOAD("cover_letter", "Cover Letter", false)).scan;
    expect(fields.map(({ label, required }) => [label, required])).toEqual([["Resume/CV", true], ["Cover Letter", false]]);
  });

  it("goes by a heading in its block, as with Ashby's Autofill from resume", () => {
    expect(labelled(`<h2>Location</h2><div role="presentation"><input type="file" tabindex="-1"><div><h3>Autofill from resume</h3><p>Upload your resume here.</p><button>Upload file</button></div></div>`))
      .toEqual(["Autofill from resume"]);
  });

  it("keeps an upload's own clear label, as with Ashby's Resume", () => {
    expect(labelled(`<fieldset><legend>Documents</legend><label for="r">Resume</label><input id="r" type="file"></fieldset>`)).toEqual(["Resume"]);
  });

  it.each([["Attach"], ["Upload"], ["Upload file"], ["Choose file"], ["Browse"], ["Select files"]])("doesn't take %s for its name", (button) => {
    expect(labelled(`<fieldset><legend>Cover letter</legend><label for="r">${button}</label><input id="r" type="file"></fieldset>`)).toEqual(["Cover letter"]);
  });

  it("keeps a vague label when there's nothing better", () => {
    expect(labelled(`<label for="r">Attach</label><input id="r" type="file">`)).toEqual(["Attach"]);
  });

  it("leaves other controls' labels alone", () => {
    expect(labelled(`<fieldset><legend>Portfolio</legend><label for="r">Upload</label><input id="r"></fieldset>`)).toEqual(["Upload"]);
  });
});

describe("a captcha's frames", () => {
  const onPage = (url: string) => Object.defineProperty(document, "URL", { value: url, configurable: true });

  afterEach(() => { delete (document as { URL?: string }).URL; });

  const LANGUAGE_MENU = `<div role="combobox" aria-label="EN - English, Select a language">EN - English</div><input aria-label="Answer">`;

  it.each([
    ["https://newassets.hcaptcha.com/captcha/v1/58a2/static/hcaptcha-enclave.html#frame=enclave"],
    ["https://www.recaptcha.net/recaptcha/enterprise/anchor?ar=1"],
    ["https://www.recaptcha.net/recaptcha/enterprise/bframe?hl=en"],
    ["https://www.google.com/recaptcha/api2/anchor?ar=1"],
    ["https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/1"],
    ["https://client-api.arkoselabs.com/fc/gc/?token=1"],
  ])("are no part of the form: %s", (url) => {
    onPage(url);
    expect(scan(LANGUAGE_MENU).scan.fields).toEqual([]);
  });

  it("never look like the form moved", () => {
    onPage("https://newassets.hcaptcha.com/captcha/v1/58a2/static/hcaptcha-enclave.html");
    const { registry } = scan(LANGUAGE_MENU);
    document.body.insertAdjacentHTML("beforeend", `<input aria-label="Another">`);
    expect(readFields(document, registry)).toEqual({ scanId: 1, values: {}, moved: false });
  });

  it.each([
    ["https://jobs.lever.co/veeva/9ac5/apply"], ["https://www.google.com/about/careers/apply"], ["https://hcaptcha.com.jobs.example.test/apply"],
  ])("leaves a form on a page that only sounds like one: %s", (url) => {
    onPage(url);
    expect(scan(`<input aria-label="City">`).scan.fields).toHaveLength(1);
  });
});

describe("a list box that keeps several choices", () => {
  const html = `<label for="r">Race (mark all that apply)</label><select id="r" multiple><option>Asian</option><option>Black</option><option>White</option></select>`;

  it("reads it like a group of checkboxes, and selects every option asked for", async () => {
    const { filler, rescan } = setup(html);
    const { scanId, fields } = rescan();
    expect(fields[0]).toMatchObject({ kind: "checkbox", label: "Race (mark all that apply)", options: [{ id: "o0", label: "Asian" }, { id: "o1", label: "Black" }, { id: "o2", label: "White" }] });
    const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "check", checked: true, optionIds: ["o0", "o2"] }, current: "" });
    expect(result).toEqual({ status: "filled", current: "Asian, White" });
    expect([...element<HTMLSelectElement>("#r").selectedOptions].map(({ text }) => text)).toEqual(["Asian", "White"]);
  });
});

describe("fields inside components (shadow DOM)", () => {
  const shadow = (host: Element, html: string, mode: ShadowRootMode = "open") => {
    const root = host.attachShadow({ mode });
    root.innerHTML = html;
    return root;
  };
  const fieldsNow = () => scanDocument(document, 1, true).scan.fields;

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it("finds a component's fields in page order, nested components too, with the labels inside them", () => {
    document.body.innerHTML = `<label>First name <input></label><name-box></name-box><label>City <input></label>`;
    const outer = shadow(document.querySelector("name-box")!, `<label>Last name <input></label><phone-box></phone-box>`);
    shadow(outer.querySelector("phone-box")!, `<label for="p">Phone</label><input id="p" type="tel">`);
    expect(fieldsNow().map(({ label }) => label)).toEqual(["First name", "Last name", "Phone", "City"]);
  });

  it("marks a sign-in form whose email and password sit in components, and no form beside it (PR 129 review)", () => {
    document.body.innerHTML = `<form><email-box></email-box><password-box></password-box></form><contact-box></contact-box>`;
    shadow(document.querySelector("email-box")!, `<label>Email <input type="email"></label>`);
    shadow(document.querySelector("password-box")!, `<label>Password <input type="password"></label>`);
    shadow(document.querySelector("contact-box")!, `<label>Email <input type="email"></label>`);
    expect(fieldsNow().filter(({ label }) => label === "Email").map(({ inAccountForm }) => inAccountForm)).toEqual([true, false]);
  });

  it("looks for a form's password once a scan, and sees one the form gained since the last scan (PR #140 review)", () => {
    document.body.innerHTML = `<form><label>Email <input type="email"></label><label>Phone <input type="tel"></label></form>`;
    expect(fieldsNow().map(({ inAccountForm }) => inAccountForm)).toEqual([false, false]);
    document.querySelector("form")!.insertAdjacentHTML("beforeend", `<label>Password <input type="password"></label>`);
    expect(fieldsNow().filter(({ label }) => label !== "Password").map(({ inAccountForm }) => inAccountForm)).toEqual([true, true]);
  });

  it("reads a question that sits on the component: its aria-label, an element naming it, its label, the text before it", () => {
    document.body.innerHTML = `<email-box aria-label="Email"></email-box><ui5-label for="z">Zip code</ui5-label><zip-box id="z"></zip-box>`
      + `<city-box label="City"></city-box><div>Country</div><country-box></country-box>`;
    for (const tag of ["email-box", "zip-box", "city-box", "country-box"]) shadow(document.querySelector(tag)!, `<input>`);
    expect(fieldsNow().map(({ label }) => label)).toEqual(["Email", "Zip code", "City", "Country"]);
  });

  it("keeps two components' radios of the same name apart", () => {
    document.body.innerHTML = `<yes-no aria-label="Are you 18 or older?"></yes-no><yes-no aria-label="Do you need sponsorship?"></yes-no>`;
    for (const host of Array.from(document.querySelectorAll("yes-no"))) {
      shadow(host, `<label><input type="radio" name="answer" value="yes"> Yes</label><label><input type="radio" name="answer" value="no"> No</label>`);
    }
    expect(fieldsNow().map(({ kind, label }) => [kind, label])).toEqual([["radio", "Are you 18 or older?"], ["radio", "Do you need sponsorship?"]]);
  });

  it("reads ids inside a component from the component, not the page", () => {
    document.body.innerHTML = `<span id="q">Wrong question</span><ask-box></ask-box>`;
    shadow(document.querySelector("ask-box")!, `<span id="q">Years of experience</span><input aria-labelledby="q">`);
    expect(fieldsNow().map(({ label }) => label)).toEqual(["Years of experience"]);
  });

  it("finds a dropdown built from other elements inside a component", () => {
    document.body.innerHTML = `<pick-box></pick-box>`;
    shadow(document.querySelector("pick-box")!, `<div role="combobox" aria-label="State" tabindex="0"></div>`);
    expect(fieldsNow().map(({ kind, label }) => [kind, label])).toEqual([["combobox", "State"]]);
  });

  it("reaches a closed component only through the extension's chrome.dom", () => {
    document.body.innerHTML = `<secret-box></secret-box>`;
    const root = shadow(document.querySelector("secret-box")!, `<input aria-label="Salary">`, "closed");
    expect(fieldsNow()).toEqual([]);
    (globalThis as { chrome?: unknown }).chrome = { dom: { openOrClosedShadowRoot: (host: Element) => (host.localName === "secret-box" ? root : null) } };
    expect(fieldsNow().map(({ label }) => label)).toEqual(["Salary"]);
  });

  it("fills a component's field, and its events reach the page as a person's typing does", async () => {
    const { filler, rescan } = setup(`<name-box></name-box>`);
    const input = shadow(element("name-box"), `<input aria-label="Name">`).querySelector("input")!;
    const seen: string[] = [];
    const listener = (event: Event) => seen.push((event.target as Element).localName);
    document.addEventListener("input", listener);
    try {
      const { scanId, fields } = rescan();
      const result = await filler.fill({ scanId, fieldId: fields[0]!.id, write: { type: "text", value: "Priya" }, current: "" });
      expect(result).toEqual({ status: "filled", current: "Priya" });
      expect(input.value).toBe("Priya");
      expect(seen).toContain("name-box");
    } finally {
      document.removeEventListener("input", listener);
    }
  });
});

describe("adding a school or job block (#132)", () => {
  it("adds the first education section through an enabled, local control", () => {
    document.body.innerHTML = `<form><h3>Education</h3>
      <button type="submit">Add education</button>
      <a href="https://example.test/">Add college</a>
      <button type="button" disabled>Add school</button>
      <button type="button">Add attachment</button>
      <button type="button" id="first" aria-label="Add another education record">+</button></form>`;
    const clicked = vi.fn();
    element("#first").addEventListener("click", clicked);
    expect(addEntry(document, "education")).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
  });
  it("clicks the form's Add button for that kind, by its own words or its section's heading", () => {
    document.body.innerHTML = `<button id="cart">Add to cart</button><section><h3>Education</h3><button id="edu">+ Add another</button></section>`
      + `<button id="work">Add work experience</button>`;
    const clicked: string[] = [];
    for (const id of ["cart", "edu", "work"]) element(`#${id}`).addEventListener("click", () => clicked.push(id));
    expect([addEntry(document, "education"), addEntry(document, "work")]).toEqual([true, true]);
    expect(clicked).toEqual(["edu", "work"]);
  });

  it("finds nothing on a form without one", () => {
    document.body.innerHTML = `<h3>Education</h3><input aria-label="School"><button>Submit application</button>`;
    expect(addEntry(document, "education")).toBe(false);
  });

  it("selects Greenhouse's employment Add without clicking Education or a submit control", () => {
    document.body.innerHTML = `<form><button type="submit">Add work experience</button>
      <div class="education--container"><button type="button" id="education-add">Add another</button></div>
      <div class="employment--container"><button type="button" id="work-add">Add another</button></div></form>`;
    const clicks = vi.fn();
    document.querySelector("form")!.addEventListener("click", clicks);
    expect(addEntry(document, "work")).toBe(true);
    expect((clicks.mock.calls[0]?.[0].target as Element).id).toBe("work-add");
    expect(clicks).toHaveBeenCalledOnce();
  });
});

it("finds Workable's radios and consent box, which keep a hidden native input inside the styled one (2026-12-11)", () => {
  const radio = (value: string) => `<div role="radio" aria-checked="false" tabindex="-1"><label>
    <input type="radio" name="CA_1" value="${value}" aria-hidden="true" tabindex="-1">${value}</label></div>`;
  const { scan: result } = scan(`<form>
    <span id="q1">Are you eligible to work in the country you are applying?</span>
    <fieldset role="radiogroup" aria-labelledby="q1">${radio("Yes")}${radio("No")}</fieldset>
    <label data-ui="gdpr"><div role="checkbox" aria-checked="false" tabindex="0" aria-labelledby="gdpr_label">
      <input type="checkbox" name="gdpr" aria-hidden="true" tabindex="-1"></div>
      <span id="gdpr_label">I have read and accept the Privacy Notice</span></label>
  </form>`);
  expect(result.fields).toMatchObject([
    { kind: "radio", label: "Are you eligible to work in the country you are applying?", options: [{ label: "Yes" }, { label: "No" }] },
    { kind: "checkbox", label: "I have read and accept the Privacy Notice" },
  ]);
  expect(result.fields).toHaveLength(2);
});

it("clicks a styled radio's inner label when the box itself doesn't take the click, as Workable's (2026-12-11)", async () => {
  const radio = (value: string) => `<div role="radio" aria-checked="false" tabindex="-1" id="${value}"><label>
    <input type="radio" name="CA_1" aria-hidden="true" tabindex="-1"><span>${value}</span></label></div>`;
  const { registry, scan: result } = scan(`<form><span id="q1">Are you eligible to work?</span>
    <fieldset role="radiogroup" aria-labelledby="q1">${radio("Yes")}${radio("No")}</fieldset></form>`);
  for (const box of document.querySelectorAll("[role=radio]")) {
    box.querySelector("label")!.addEventListener("click", () => box.setAttribute("aria-checked", "true"));
  }
  const field = result.fields[0]!;
  const filled = await createFiller(() => registry).fill({ scanId: result.scanId, fieldId: field.id, current: field.current,
    write: { type: "option", optionId: field.options.find(({ label }) => label === "Yes")!.id } });
  expect(filled.status).toBe("filled");
  expect(document.querySelector("#Yes")!.getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector("#No")!.getAttribute("aria-checked")).toBe("false");
});

describe("a phone's dialling-code list (Keka, 2026-12-11)", () => {
  const codes = [["+91", "India"], ["+44", "United Kingdom"], ["+1", "Canada"], ["+1", "United States"], ["+61", "Australia"],
    ["+33", "France"], ["+49", "Germany"], ["+81", "Japan"], ["+971", "United Arab Emirates"], ["+65", "Singapore"], ["+1-684", "American Samoa"], ["+1-787, 1-939", "Puerto Rico"]];
  const list = codes.map(([code, country]) => `<option value="${code}" title="${country}">${code}</option>`).join("");
  const keka = `<form><div><label for="phone">Mobile Phone *</label><div>
    <select name="mobilePhone.countryCode" class="select2-hidden-accessible" aria-hidden="true"><option></option>${list}</select>
    <span class="select2 select2-container"><span class="selection"><span role="combobox" aria-haspopup="true" tabindex="0">Select</span></span></span>
    <input id="phone" name="mobilePhone.number"></div></div></form>`;

  it("is one field, read from the list select2 draws over, and filled there", async () => {
    document.body.innerHTML = keka;
    const { filler, rescan } = setup(keka);
    const { scanId, fields } = rescan();
    expect(fields.map(({ label, kind }) => [label, kind])).toEqual([["Phone country code", "select"], ["Mobile Phone", "text"]]);
    const code = fields[0]!;
    expect(code.options.map(({ label }) => label)).toContain("+1 United States");
    expect(code.options.map(({ label }) => label)).toContain("+91");
    const changed = vi.fn();
    element("select").addEventListener("change", changed);
    const optionId = code.options.find(({ label }) => label === "+1 United States")!.id;
    const result = await filler.fill({ scanId, fieldId: code.id, write: { type: "option", optionId }, current: "" });
    expect(result.status).toBe("filled");
    expect(element<HTMLSelectElement>("select").selectedOptions[0]!.title).toBe("United States");
    expect(changed).toHaveBeenCalled();
  });

  it("keeps a visible list's own label when it already says code", () => {
    const [field] = scan(`<label for="c">Country Code</label><select id="c"><option></option>${list}</select>`).scan.fields;
    expect(field!.label).toBe("Country Code");
  });
});

it("names an upload by its button when its only label is a sentence of help (Keka, 2026-12-11)", () => {
  const [field] = scan(`<form><div><span><a>Upload resume</a></span><div><p>This will auto-fill the fields below. 10MB max file size (Allowed file types are .doc, .pdf).</p></div>
    <input type="file" id="resume-upload"></div></form>`).scan.fields;
  expect(field).toMatchObject({ label: "Upload resume", kind: "file" });
});
