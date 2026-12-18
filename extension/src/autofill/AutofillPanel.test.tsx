// @vitest-environment jsdom
import { act, cloneElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applicationUrl, type Application } from "../api";
import { installDialog } from "../test/dialog";
import { fakeChrome, type FakeChrome } from "../test/fake-chrome";
import { answerPanelWindow } from "../panel-window";
import AutofillPanel from "./AutofillPanel";
import { pendingPicks } from "./pending-fill";
import { forgetOwnFiles } from "./own-files";
import type { AppliedForm, Connection, ReviewRow, TabField } from "./types";
import { useAutofill } from "./use-autofill";
import {
  useResumes,
  type ApplicationContextStatus,
  type Resumes,
} from "./use-resumes";
import { useTailoring, type Tailoring } from "./use-tailoring";
import { usePageJob } from "./use-page-job";
import { usePosting } from "./use-posting";

vi.mock("./use-autofill", () => ({ useAutofill: vi.fn() }));
vi.mock("./use-resumes", () => ({ useResumes: vi.fn() }));
vi.mock("./use-tailoring", async (actual) => ({
  ...(await actual<typeof import("./use-tailoring")>()),
  useTailoring: vi.fn(),
}));
vi.mock("./use-posting", () => ({
  usePosting: vi.fn(() => ({ posting: { status: "none" }, retry: vi.fn() })),
}));
vi.mock("./use-page-job", async (actual) => ({
  ...(await actual<typeof import("./use-page-job")>()),
  usePageJob: vi.fn(() => null),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
installDialog();

const connection = {
  tabId: 7,
  applicationId: "app-1",
  candidateId: "cand-1",
  userId: "user-1",
  confirmedHosts: [],
  job: {
    title: "Java Developer",
    company: "Acme",
    url: "https://jobs.acme.test/1",
  },
} as Connection;

const form: AppliedForm = {
  fields: [{ label: "City", value: "Dallas", required: false, source: "bde" }],
};

const finalForm = vi.fn(async () => ({ form, complete: true }));
const autofill = vi.fn();

const holdsFile = vi.fn<(id: string) => boolean>(() => false);
const reviewed = {
  rows: [],
  scanning: false,
  error: "",
  filling: false,
  outcome: null,
  undoable: 0,
  fillCount: 0,
  needsConfirmation: false,
  unreadableFrames: 0,
  check: { conflict: false, detected: "" },
  finalForm,
  autofill,
  holdsFile,
};

const row = (label: string, required: boolean, current = ""): ReviewRow => ({
  key: label,
  status: "manual",
  field: { label, required, current } as TabField,
});

/** The form's résumé upload, with the file Autofill attaches (withResumeFile). */
const upload = (): ReviewRow => ({
  key: "cv",
  status: "ready",
  field: {
    label: "Resume/CV",
    kind: "file",
    hints: "",
    required: true,
    current: "",
  } as TabField,
  proposed: "Priya - Java Developer.pdf",
  write: {
    type: "file",
    name: "Priya - Java Developer.pdf",
    mimeType: "application/pdf",
    data: "",
  },
});
/** The same upload with no file to attach. */
const emptyUpload = (): ReviewRow => ({
  ...upload(),
  status: "blocked",
  proposed: undefined,
  write: undefined,
});

const base = {
  id: "res-2",
  label: "Base 1 · Java Developer · v2",
  meta: "Base 1 · v2",
  isTailored: false,
  isActive: true,
  title: "Java Developer",
  baseId: "base-1",
};
const tailored = {
  id: "res-9",
  label: "Tailored for this job · from Base 1 · v1",
  meta: "From Base 1 · v1",
  isTailored: true,
  isActive: false,
  title: "Java Developer",
  baseId: "base-1",
};
const pick = vi.fn();
const retry = vi.fn();
const refresh = vi.fn();
/** What Tailor reads: Base 1's version 1. */
const source = {
  resumeId: "res-1",
  baseId: "base-1",
  label: "Base 1 (Active)",
};
const tailorStart = vi.fn();
const tailorDismiss = vi.fn();
let tailoring: Tailoring = { status: "idle" };
let refreshFailed = false;
const oneResume: Resumes = { status: "ready", choices: [base], picked: base };

let root: Root | null = null;
let host: HTMLElement;
let fake: FakeChrome;
let element: ReactElement<{ connection: Connection }>;

type State = {
  isExpired?: boolean;
  fillCount?: number;
  hasRouteWork?: boolean;
  routeNotice?: string;
  filling?: boolean;
  undoable?: number;
  rows?: ReviewRow[] | null;
  outcome?: { filled: number; handedBack: number; stopped: boolean; reason?: "access" | "job" | "candidate" } | null;
  answeredFrom?: string | null;
  needsConfirmation?: boolean;
  scanning?: boolean;
  attachment?: string | null;
  attachedFile?: string | null;
  attachmentSource?: "uploaded" | "generated" | "picked" | null;
  fileProblem?: boolean;
  rescan?: () => void;
  attachedShown?: boolean;
  refusedAccept?: string | null;
  step?: string | null;
  error?: string;
  needsAccess?: { origins: string[]; host: string } | null;
  isAccessDenied?: boolean;
  reviewedFor?: {
    applicationId: string;
    candidateId: string;
    resumeId: string | null;
    fileId?: string | null;
    letterFileId?: string | null;
  } | null;
  resumeQueued?: boolean;
  removeCoverLetter?: () => void;
};

function show(
  state: State,
  panel: {
    onApply?: (form: AppliedForm, resumeId: string | null) => void;
    isApplied?: boolean;
    applying?: boolean;
    details?: Application | null;
    applicationStatus?: ApplicationContextStatus;
    resumesUrl?: string | null;
    tabUrl?: string | null;
  } = {},
  resumes: Resumes = oneResume,
) {
  vi.mocked(useResumes).mockReturnValue({
    resumes,
    pick,
    retry,
    refresh,
    refreshFailed,
    source,
  });
  vi.mocked(useTailoring).mockReturnValue({
    checkProgress: vi.fn(), progressUnavailable: false,
    tailoring,
    start: tailorStart,
    dismiss: tailorDismiss,
  });
  const applicationStatus = panel.applicationStatus ?? "ready";
  vi.mocked(useAutofill).mockReturnValue({
    ...reviewed,
    ...state,
    reviewedFor:
      state.reviewedFor ??
      (applicationStatus === "ready" && resumes.status === "ready"
        ? {
            applicationId: connection.applicationId,
            candidateId: connection.candidateId,
            resumeId: resumes.picked?.id ?? null,
          }
        : null),
  } as unknown as ReturnType<typeof useAutofill>);
  fake = fakeChrome();
  vi.stubGlobal("chrome", fake);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  element = (
    <AutofillPanel
      connection={connection}
      firmId="firm-1"
      firmSlug="acme-staffing"
      candidateName="Priya"
      applying={false}
      isApplied={false}
      applicationStatus="ready"
      onDisconnect={vi.fn()}
      onCloseTab={vi.fn()}
      onSessionExpired={vi.fn()}
      onAccessLost={vi.fn()}
      {...panel}
    />
  );
  act(() => {
    root!.render(element);
  });
}

/** The panel again with what the hooks now say, as after the BDE's pick. */
function update(state: State, resumes: Resumes) {
  vi.mocked(useResumes).mockReturnValue({
    resumes,
    pick,
    retry,
    refresh,
    refreshFailed,
    source,
  });
  vi.mocked(useTailoring).mockReturnValue({
    checkProgress: vi.fn(), progressUnavailable: false,
    tailoring,
    start: tailorStart,
    dismiss: tailorDismiss,
  });
  const appConnection = element.props.connection;
  vi.mocked(useAutofill).mockReturnValue({
    ...reviewed,
    ...state,
    reviewedFor:
      state.reviewedFor ??
      (resumes.status === "ready"
        ? {
            applicationId: appConnection.applicationId,
            candidateId: appConnection.candidateId,
            resumeId: resumes.picked?.id ?? null,
          }
        : null),
  } as unknown as ReturnType<typeof useAutofill>);
  // A copy, so React renders the panel again instead of keeping the one it has.
  element = cloneElement(element);
  act(() => {
    root!.render(element);
  });
}

const inBody = () => [
  ...host.querySelectorAll<HTMLButtonElement>(
    "[data-slot='autofill-body'] > button",
  ),
];
/** The panel's main actions, top to bottom: the big Autofill under the job (Simplify's), then those fixed at the foot. */
const atBottom = () => [
  ...host.querySelectorAll<HTMLButtonElement>(
    "[data-slot='autofill-run'], [data-slot='autofill-actions'] button",
  ),
];
/** Presses the big Autofill: since 2026-12-10 a résumé pick fills nothing by itself, the press does. */
async function pressAutofill() {
  // The queued pick settles a moment after its answers are in; then Autofill is back.
  await act(async () => {});
  const run = host.querySelector<HTMLButtonElement>("[data-slot='autofill-run']");
  expect(run).not.toBeNull();
  await act(async () => run!.click());
}
const named = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    ({ textContent }) => textContent === name,
  )!;
const click = (name: string) =>
  act(async () => {
    named(name).click();
  });

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host.remove();
  tailoring = { status: "idle" };
  refreshFailed = false;
  // The BDE's own file outlives the panel while the side panel is open: each test starts without one.
  forgetOwnFiles();
  pendingPicks.clear();
  vi.clearAllMocks();
});

describe("Autofill", () => {
  it("uses the employer on a verified live posting when the connection holds the board label", () => {
    const url = "https://job-boards.greenhouse.io/opportunities-lyft/jobs/8896680002";
    const linked = { ...connection, job: { title: "Software Engineer", company: "Opportunities", url } };
    const live = { ...linked.job, company: "Lyft", location: null, isJobPage: true, description: "" };
    vi.mocked(usePageJob).mockReturnValue(live);
    show({});
    act(() => { root!.render(cloneElement(element, { connection: linked })); });
    expect(host.querySelector("[data-slot='job-card-company']")?.textContent).toBe("Lyft");
    expect(useAutofill).toHaveBeenLastCalledWith(expect.objectContaining({
      connection: expect.objectContaining({ job: { ...linked.job, company: "Lyft" } }),
    }));
    vi.mocked(usePageJob).mockReturnValue(null);
  });

  it("sits under the job as Simplify's big button, with the other actions fixed at the foot and the fields between, and gives no count", () => {
    show({ fillCount: 3, rows: [row("Email", true)] });
    expect(inBody()).toEqual([]);
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Autofill this page",
    ]);
    expect(atBottom()[0]!.className).toContain("bq-primary");
    expect(
      host.querySelector(
        "[data-slot='autofill-actions'] [data-slot='autofill-run']",
      ),
    ).toBeNull();
    const actions = host.querySelector("[data-slot='autofill-actions']")!;
    expect(actions.className).toContain("flex-none");
    expect(
      host.querySelector("[data-slot='autofill-fields']")!.contains(actions),
    ).toBe(false);
    expect(
      host.querySelector("[data-slot='autofill-fields']")!.className,
    ).toContain("overflow-y-auto");
  });

  it("doesn't show Autofill while a page it finished is read again after another tab (2026-12-08)", () => {
    show({ fillCount: 0, hasRouteWork: false, rows: [row("Email", true, "priya@example.com")] });
    expect(host.querySelector("[data-slot='autofill-run']")).toBeNull();
    // Another tab picked, then this one again: the panel mounts afresh and reads the page before its review is back.
    act(() => { root!.unmount(); });
    root = createRoot(host);
    vi.mocked(useAutofill).mockReturnValue({ ...reviewed, rows: null, scanning: true, reviewedFor: null } as unknown as ReturnType<typeof useAutofill>);
    act(() => { root!.render(cloneElement(element)); });
    expect(host.querySelector("[data-slot='autofill-run']")).toBeNull();
    // A page that changed meanwhile and has fields to fill gets it back once its review is in.
    vi.mocked(useAutofill).mockReturnValue({ ...reviewed, fillCount: 2, rows: [row("City", true)],
      reviewedFor: { applicationId: connection.applicationId, candidateId: connection.candidateId, resumeId: base.id } } as unknown as ReturnType<typeof useAutofill>);
    act(() => { root!.render(cloneElement(element)); });
    expect(host.querySelector("[data-slot='autofill-run']")).not.toBeNull();
  });

  it("waits for the initial review before showing Autofill", () => {
    show({ rows: null, scanning: true, reviewedFor: null });
    expect(host.querySelector("[data-slot='autofill-run']")).toBeNull();
  });

  it("allows an explicit run when only AI routing remains", () => {
    show({ fillCount: 0, hasRouteWork: true });
    act(() => { atBottom()[0]!.click(); });
    expect(autofill).toHaveBeenCalledWith("explicit-autofill");
  });

  it("keeps the routing notice visible and offers no retry: one AI call per press (2026-12-10)", () => {
    const routeNotice = "AI matching timed out.";
    show({ routeNotice, hasRouteWork: false });
    expect(host.textContent).toContain(routeNotice);
    update({ routeNotice, hasRouteWork: true }, oneResume);
    expect(host.textContent).toContain(routeNotice);
    expect([...host.querySelectorAll("button")].some(b => /retry/i.test(b.textContent ?? ""))).toBe(false);
  });

  it("runs when clicked", () => {
    show({ fillCount: 1 });
    act(() => {
      atBottom()[0]!.click();
    });
    expect(autofill).toHaveBeenCalledTimes(1);
  });

  it("says it's filling during a run", () => {
    show({ fillCount: 3, filling: true });
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Filling…",
    ]);
    expect(atBottom()[0]!.disabled).toBe(true);
  });

  it("makes way for a summary of the run once it leaves nothing to fill", () => {
    show({
      fillCount: 0,
      outcome: { filled: 3, handedBack: 0, stopped: false },
    });
    expect(inBody()).toEqual([]);
    expect(host.querySelector("[data-slot='autofill-done']")?.textContent).toBe(
      "Filled 3",
    );
    expect(
      host.querySelector("[data-slot='autofill-done']")?.className,
    ).toContain("text-caption");
  });

  it("isn't complete while there's more to fill", () => {
    show({
      fillCount: 2,
      outcome: { filled: 3, handedBack: 0, stopped: true },
    });
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Autofill this page",
    ]);
    expect(host.querySelector("[data-slot='autofill-done']")).toBeNull();
  });

  it("isn't complete when nothing was filled, and leaves no note: the list shows what's left", () => {
    show({
      fillCount: 0,
      rows: [row("Phone", true), row("City", true)],
      outcome: { filled: 0, handedBack: 2, stopped: false },
    });
    expect(host.querySelector("[data-slot='autofill-done']")).toBeNull();
    expect(host.querySelector("[data-slot='autofill-result']")).toBeNull();
  });

  it("leaves no way to rescan by hand: the panel does that itself", () => {
    show({ fillCount: 1, undoable: 1 });
    expect(host.textContent).not.toContain("Rescan");
  });
});

describe("the résumé the answers come from", () => {
  const picker = () => host.querySelector("[data-slot='resume-picker']")!;
  const twoResumes: Resumes = {
    status: "ready",
    choices: [tailored, base],
    picked: base,
  };

  const select = () =>
    picker().querySelector<HTMLButtonElement>("[data-slot='resume-select']")!;
  const open = () =>
    act(async () => {
      select().click();
    });
  const options = () => [
    ...picker().querySelectorAll<HTMLButtonElement>(
      "[data-slot='resume-option']",
    ),
  ];
  /** Picks the résumé on row `index` of the open list. */
  const choose = (index: number) =>
    act(async () => {
      options()[index]!.click();
    });
  const press = (target: Element, key: string) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });

  it("lets the open list reach the panel's foot, over Mark applied, not stop above it (2026-12-08)", async () => {
    show({ fillCount: 0, rows: [] }, {}, twoResumes);
    const trigger = select().parentElement!.parentElement!;
    const stage = host.querySelector("[data-slot='autofill-stage']")!;
    const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this === trigger) return box(100, 140);
      if (this === stage) return box(60, 500);
      return box(0, 0);
    });
    try {
      await open();
      const menu = document.getElementById(select().getAttribute("aria-controls")!)!;
      expect(menu.dataset.side).toBe("below");
      // The side panel's own height, here jsdom's window, less where the résumé box ends.
      expect(menu.style.maxHeight).toBe(`${window.innerHeight - 140}px`);
    } finally {
      measured.mockRestore();
    }
  });

  it("waits for the linked application before enabling fill or Mark applied", () => {
    show(
      { fillCount: 2, rows: [row("Email", true)] },
      { onApply: vi.fn(), applicationStatus: "loading" },
      { status: "loading" },
    );
    expect(host.querySelector("[data-slot='autofill-run']")).toBeNull();
    expect(named("Mark applied")).toBeUndefined();
    expect(vi.mocked(useAutofill).mock.lastCall?.[0].resumeId).toBeUndefined();
  });

  it("asks to restore a missing named resume instead of using a fallback", () => {
    show(
      { fillCount: 2, rows: [row("Email", true)] },
      { onApply: vi.fn() },
      { status: "missing" },
    );
    expect(host.textContent).toContain(
      "The resume saved with this application is no longer available",
    );
    expect(host.querySelector("[data-slot='autofill-run']")).toBeNull();
    expect(named("Mark applied")).toBeUndefined();
  });

  it("goes on with a run it left once it's back on the page, with no Autofill to press again", async () => {
    show(
      {
        fillCount: 2,
        rows: [row("Email", true), row("Phone", true)],
        resumeQueued: true,
        reviewedFor: {
          applicationId: "app-1",
          candidateId: "cand-1",
          resumeId: base.id,
        },
      },
      { onApply: vi.fn() },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(autofill).toHaveBeenCalledTimes(1);
    // Once: a later render doesn't queue it again.
    await act(async () => {
      root!.render(element);
    });
    expect(autofill).toHaveBeenCalledTimes(1);
  });

  it("refills after a connected application changes and holds Mark applied until the new résumé is in sync", async () => {
    let finish!: () => void;
    autofill.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const rows = [row("Email", true)];
    show(
      {
        fillCount: 1,
        rows,
        reviewedFor: {
          applicationId: "app-1",
          candidateId: "cand-1",
          resumeId: base.id,
        },
      },
      { onApply: vi.fn() },
    );
    expect(autofill).not.toHaveBeenCalled();

    vi.mocked(useAutofill).mockReturnValue({
      ...reviewed,
      rows,
      fillCount: 1,
      reviewedFor: {
        applicationId: "app-1",
        candidateId: "cand-1",
        resumeId: base.id,
      },
    } as unknown as ReturnType<typeof useAutofill>);
    vi.mocked(useResumes).mockReturnValue({
      resumes: { status: "ready", choices: [base], picked: base },
      pick,
      retry,
      refresh,
      refreshFailed,
      source,
    });
    element = cloneElement(element, {
      connection: { ...connection, applicationId: "app-2" },
    });
    await act(async () => {
      root!.render(element);
    });

    expect(autofill).not.toHaveBeenCalled();
    expect(named("Mark applied")).toBeUndefined();
    vi.mocked(useAutofill).mockReturnValue({
      ...reviewed,
      rows,
      fillCount: 1,
      reviewedFor: {
        applicationId: "app-2",
        candidateId: "cand-1",
        resumeId: base.id,
      },
    } as unknown as ReturnType<typeof useAutofill>);
    element = cloneElement(element);
    await act(async () => {
      root!.render(element);
    });
    expect(autofill).toHaveBeenCalledTimes(1);
    expect(named("Mark applied")).toBeUndefined();
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(named("Mark applied")).toBeDefined();
  });

  it("keeps Mark applied disabled when a résumé was picked and the site still needs access", async () => {
    const access = {
      origins: ["https://careers.acme.test/*"],
      host: "careers.acme.test",
    };
    const reviewedForBase = {
      applicationId: "app-1",
      candidateId: "cand-1",
      resumeId: base.id,
    };
    show(
      {
        fillCount: 1,
        rows: [row("Email", true)],
        reviewedFor: reviewedForBase,
      },
      { onApply: vi.fn() },
      twoResumes,
    );
    await open();
    await choose(0);
    expect(pick).toHaveBeenCalledWith(tailored.id);
    // The new résumé's review can't happen on a site BenchQ may not read: access is asked for, nothing is scanned.
    vi.mocked(useAutofill).mockReturnValue({
      ...reviewed,
      rows: null,
      needsAccess: access,
      isAccessDenied: true,
      reviewedFor: null,
    } as unknown as ReturnType<typeof useAutofill>);
    vi.mocked(useResumes).mockReturnValue({
      resumes: { status: "ready", choices: [tailored, base], picked: tailored },
      pick,
      retry,
      refresh,
      refreshFailed,
      source,
    });
    element = cloneElement(element);
    await act(async () => {
      root!.render(element);
    });
    expect(host.querySelector("[data-slot='site-access']")).not.toBeNull();
    expect(named("Mark applied")).toBeDefined();
    expect(named("Mark applied").disabled).toBe(true);
    expect(autofill).not.toHaveBeenCalled();
    // Allowed later: the page is reviewed for the picked résumé; nothing fills by itself, and Autofill fills with it.
    vi.mocked(useAutofill).mockReturnValue({
      ...reviewed,
      rows: [row("Email", true)],
      fillCount: 1,
      reviewedFor: { ...reviewedForBase, resumeId: tailored.id },
    } as unknown as ReturnType<typeof useAutofill>);
    element = cloneElement(element);
    await act(async () => {
      root!.render(element);
    });
    expect(autofill).not.toHaveBeenCalled();
    await pressAutofill();
    expect(autofill).toHaveBeenCalledExactlyOnceWith("explicit-autofill");
  });

  it("shows the one résumé as Simplify's row, its role and tag, with the eye to view it in BenchQ (07 Q55)", () => {
    show({ fillCount: 1 });
    expect(
      picker().querySelector("[data-slot='resume-picked']")!.textContent,
    ).toBe("Java Developer");
    // Which base and version, said on the row for screen readers, shown in the list.
    expect(picker().textContent).toContain("Base 1 · v2");
    expect(
      picker().querySelector("[data-slot='resume-view']")!.getAttribute("href"),
    ).toContain("/acme-staffing/resumes/res-2");
    expect(picker().querySelector("[data-slot='resume-only']")).toBeNull();
  });

  it("lists the one résumé when opened, with a way to add another in BenchQ", async () => {
    show(
      { fillCount: 1 },
      {
        resumesUrl:
          "https://app.test/acme-staffing/candidates/cand-1?tab=resumes",
      },
    );
    expect(
      picker().querySelector("[data-slot='resume-count']")!.textContent,
    ).toBe("1 resume");
    await open();
    expect(
      options().map((option) => option.getAttribute("aria-pressed")),
    ).toEqual(["true"]);
    const add = picker().querySelector("[data-slot='resume-add']")!;
    expect([add.textContent, add.getAttribute("href")]).toEqual([
      "Add another in BenchQ",
      "https://app.test/acme-staffing/candidates/cand-1?tab=resumes",
    ]);
  });

  it("says how many résumés there are to choose from, closed and open", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    expect(
      picker().querySelector("[data-slot='resume-count']")!.textContent,
    ).toBe("2 resumes");
    expect(
      select().querySelector("[data-slot='resume-change']"),
    ).not.toBeNull();
    expect(select().getAttribute("aria-label")).toBe(
      `Change the resume, 2 resumes to choose from. In use: ${base.label}`,
    );
    expect(picker().querySelector("[data-slot='resume-only']")).toBeNull();
    await open();
    // The menu is named by the section's "Resume", with no title of its own (less to read).
    expect(
      picker().querySelector("[data-slot='resume-list-title']"),
    ).toBeNull();
    expect(
      document
        .getElementById(select().getAttribute("aria-controls")!)!
        .getAttribute("aria-labelledby"),
    ).toBe("resume-picker-title");
    // This job's tailored résumés, then the bases, each group named, and each group's list by its name.
    const groups = [
      ...picker().querySelectorAll("[data-slot='resume-group-title']"),
    ];
    expect(groups.map(({ textContent }) => textContent)).toEqual([
      "Tailored for this job",
      "Base resumes",
    ]);
    expect(
      [...picker().querySelectorAll("[data-slot='resume-group'] ul")].map(
        (list) => list.getAttribute("aria-labelledby"),
      ),
    ).toEqual(groups.map(({ id }) => id));
  });

  it("names no group when there are only bases", async () => {
    show(
      { fillCount: 1 },
      {},
      {
        status: "ready",
        choices: [
          base,
          {
            ...base,
            id: "res-3",
            isActive: false,
            meta: "Base 2 · v1",
            baseId: "base-2",
          },
        ],
        picked: base,
      },
    );
    await open();
    expect(
      picker().querySelector("[data-slot='resume-group-title']"),
    ).toBeNull();
    expect(
      picker()
        .querySelector("[data-slot='resume-group'] ul")!
        .getAttribute("aria-labelledby"),
    ).toBe("resume-picker-title");
  });

  it("starts closed on the résumé in use; its ▾ opens one row per résumé, the one in use ticked, and Esc closes them", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    expect(select().getAttribute("aria-expanded")).toBe("false");
    expect(select().textContent).toContain("Java Developer");
    expect(
      picker().querySelectorAll("[data-slot='resume-choice']"),
    ).toHaveLength(0);
    await open();
    expect(select().getAttribute("aria-expanded")).toBe("true");
    expect(
      options().map((option) => option.getAttribute("aria-pressed")),
    ).toEqual(["false", "true"]);
    expect(options()[0]!.textContent).toContain("From Base 1 · v1");
    expect(picker().querySelector("button")).toBe(select());
    // No link on each row: one eye beside the select, for the résumé in use.
    expect([
      ...picker().querySelectorAll("[data-slot='resume-choice'] a"),
    ]).toHaveLength(0);
    const view = picker().querySelector("[data-slot='resume-view']")!;
    expect([
      view.getAttribute("aria-label"),
      view.getAttribute("href"),
    ]).toEqual([
      `View ${base.label} in BenchQ`,
      "http://localhost:3000/acme-staffing/resumes/res-2?mode=view",
    ]);
    await press(options()[1]!, "Escape");
    expect(select().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(select());
  });

  it("opens on the résumé in use and moves through the list with the arrow keys", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    await press(select(), "ArrowDown");
    expect(document.activeElement).toBe(options()[1]);
    await press(options()[1]!, "ArrowUp");
    expect(document.activeElement).toBe(options()[0]);
    await press(options()[0]!, "End");
    expect(document.activeElement).toBe(options()[1]);
    await press(options()[1]!, "Home");
    expect(document.activeElement).toBe(options()[0]);
  });

  /** Types `text` into the search box as a person would: React hears the input. */
  const type = (input: HTMLInputElement, text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const search = () =>
    picker().querySelector<HTMLInputElement>("[data-slot='resume-search']")!;

  it("previews the résumé in use from an eye beside the select, closed and open", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    const view = () => picker().querySelector("[data-slot='resume-view']")!;
    expect(view().previousElementSibling).toBe(select());
    expect([
      view().getAttribute("title"),
      view().getAttribute("target"),
    ]).toEqual(["Preview in BenchQ", "_blank"]);
    await open();
    expect(view().getAttribute("href")).toBe(
      "http://localhost:3000/acme-staffing/resumes/res-2?mode=view",
    );
  });

  // it("links to candidate details for the exact résumé version in the picker", async () => {
  //   show({ fillCount: 1 }, {}, twoResumes);
  //   const details = () => picker().querySelector<HTMLAnchorElement>("[data-slot='resume-details']")!;
  //   expect(details().href).toBe("http://localhost:3000/acme-staffing/resumes/res-2/autofill");
  //   await open();
  //   await choose(0);
  //   update({ fillCount: 1 }, { ...twoResumes, picked: tailored });
  //   expect(details().href).toBe("http://localhost:3000/acme-staffing/resumes/res-9/autofill");
  // });

  it("searches the open list by role, base or version, and Enter picks the first résumé it shows", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    await open();
    expect(search().getAttribute("aria-label")).toBe("Search resumes");
    await type(search(), "v1");
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining("From Base 1 · v1"),
    ]);
    // One group left: its name goes, as when there are only bases.
    expect(
      picker().querySelector("[data-slot='resume-group-title']"),
    ).toBeNull();
    await type(search(), "nothing like it");
    expect(options()).toHaveLength(0);
    expect(
      picker().querySelector("[data-slot='resume-no-match']")!.textContent,
    ).toBe("No resume matches “nothing like it”.");
    await type(search(), "TAILORED");
    await act(async () => {
      search().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(pick).toHaveBeenCalledWith(tailored.id);
    expect(
      picker().querySelectorAll("[data-slot='resume-choice']"),
    ).toHaveLength(0);
  });

  it("clears the search with Esc, then closes, and opens again on every résumé", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    await open();
    await type(search(), "v2");
    expect(options()).toHaveLength(1);
    await press(search(), "Escape");
    expect([search().value, options().length]).toEqual(["", 2]);
    await type(search(), "v2");
    await press(search(), "Escape");
    await press(search(), "Escape");
    expect(select().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(select());
    await open();
    expect([search().value, options().length]).toEqual(["", 2]);
  });

  it("moves between the search box and the rows with the arrow keys, and a letter typed on a row goes to the search", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    await open();
    await press(search(), "ArrowDown");
    expect(document.activeElement).toBe(options()[0]);
    await press(options()[0]!, "ArrowUp");
    expect(document.activeElement).toBe(search());
    await press(options()[1]!, "j");
    expect(document.activeElement).toBe(search());
    // Space still picks the row it's on, as a button does: it never goes to the search.
    options()[1]!.focus();
    await press(options()[1]!, " ");
    expect(document.activeElement).toBe(options()[1]);
  });

  it("only closes the list when the résumé in use is chosen again", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    await open();
    await choose(1);
    expect(pick).not.toHaveBeenCalled();
    expect(
      picker().querySelectorAll("[data-slot='resume-choice']"),
    ).toHaveLength(0);
  });

  it("tags the base in use Active, as the website does, closed and in the list", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    const tag = select().querySelector("[data-slot='resume-active']")!;
    expect(tag.textContent).toBe("Active");
    // On the first line, right after the role, where it's seen at a glance.
    expect(tag.parentElement!.textContent).toBe("Java DeveloperActive");
    expect(
      select().querySelector("[data-slot='resume-picked']")!.textContent,
    ).toBe("Java Developer");
    await open();
    const choices = [
      ...picker().querySelectorAll("[data-slot='resume-choice']"),
    ];
    expect(
      choices.map(
        (choice) =>
          choice.querySelector("[data-slot='resume-active']")?.textContent ??
          null,
      ),
    ).toEqual([null, "Active"]);
    expect(
      choices[1]!.querySelector("[data-slot='resume-picked']")!.textContent,
    ).toBe("Java Developer");
  });

  it("tags a résumé tailored for this job Tailored, as the website does, closed and in the list", async () => {
    show({ fillCount: 1 }, {}, { ...twoResumes, picked: tailored });
    expect(
      select().querySelector("[data-slot='resume-tailored']")!.parentElement!
        .textContent,
    ).toBe("Java DeveloperTailored");
    await open();
    const choices = [
      ...picker().querySelectorAll("[data-slot='resume-choice']"),
    ];
    expect(
      choices.map(
        (choice) =>
          choice.querySelector("[data-slot='resume-tailored']")?.textContent ??
          null,
      ),
    ).toEqual(["Tailored", null]);
  });

  it("closes once a résumé is picked", async () => {
    show({ fillCount: 1 }, {}, twoResumes);
    await open();
    await choose(0);
    expect(pick).toHaveBeenCalledWith("res-9");
    expect(
      picker().querySelectorAll("[data-slot='resume-choice']"),
    ).toHaveLength(0);
  });

  it("fills nothing when a résumé is picked: Autofill comes back and fills with it (2026-12-10)", async () => {
    const rows = [row("Email", true)];
    show({ fillCount: 1, rows, answeredFrom: "res-2" }, {}, twoResumes);
    await open();
    await choose(0);
    expect(pick).toHaveBeenCalledWith("res-9");
    expect(autofill).not.toHaveBeenCalled();
    update(
      { fillCount: 1, rows, answeredFrom: "res-9" },
      { ...twoResumes, picked: tailored },
    );
    expect(autofill).not.toHaveBeenCalled();
    await pressAutofill();
    expect(autofill).toHaveBeenCalledExactlyOnceWith("explicit-autofill");
  });

  it("swaps the résumé hidden behind BenchQ's attachment on the Autofill press, not on the pick", async () => {
    const attachedRow: ReviewRow = {
      ...emptyUpload(),
      status: "manual",
      field: {
        ...upload().field,
        current: "old.pdf",
        complete: true,
        isGone: true,
      },
    };
    const onForm = {
      fillCount: 0,
      rows: [attachedRow],
      attachedFile: "old.pdf",
      attachedShown: true,
    };
    show({ ...onForm, attachment: "old.pdf" }, {}, twoResumes);
    await open();
    await choose(0);
    expect(autofill).not.toHaveBeenCalled();
    update(
      { ...onForm, attachment: "new.pdf" },
      { ...twoResumes, picked: tailored },
    );
    expect(autofill).not.toHaveBeenCalled();
    await pressAutofill();
    expect(autofill).toHaveBeenCalledExactlyOnceWith("explicit-autofill");
  });

  it.each([false, true])(
    "puts the picked résumé's file in place of one attached before the panel opened, on the press (hidden: %s)",
    async (hidden) => {
      const attached: ReviewRow = {
        ...upload(),
        status: hidden ? "manual" : "same",
        field: {
          ...upload().field,
          current: "before-opening.pdf",
          complete: true,
          ...(hidden ? { isGone: true, isAttachmentChip: true } : {}),
        },
      };
      const snapshot = {
        fillCount: 0,
        rows: [attached],
        attachment: "replacement.pdf",
      };
      show(snapshot, {}, twoResumes);
      expect(host.textContent).toContain("On form: before-opening.pdf");
      expect(autofill).not.toHaveBeenCalled();
      await open();
      await choose(0);
      update(snapshot, { ...twoResumes, picked: tailored });
      expect(autofill).not.toHaveBeenCalled();
      await pressAutofill();
      expect(autofill).toHaveBeenCalledExactlyOnceWith("explicit-autofill", "resume");
    },
  );

  it("only picks when the form isn't on the page yet", async () => {
    show({ fillCount: 0, rows: [], answeredFrom: "res-2" }, {}, twoResumes);
    await open();
    await choose(0);
    update(
      { fillCount: 0, rows: [], answeredFrom: "res-9" },
      { ...twoResumes, picked: tailored },
    );
    expect(autofill).not.toHaveBeenCalled();
  });

  it("only picks when the page may be a different job", async () => {
    const rows = [row("Email", true)];
    show({ fillCount: 1, rows, answeredFrom: "res-2" }, {}, twoResumes);
    await open();
    await choose(0);
    update(
      { fillCount: 1, rows, answeredFrom: "res-9", needsConfirmation: true },
      { ...twoResumes, picked: tailored },
    );
    expect(autofill).not.toHaveBeenCalled();
  });

  it("lets the BDE pick again when the picked résumé's answers can't load; once they load, Autofill fills with it", async () => {
    const rows = [row("Email", true)];
    show(
      { fillCount: 1, rows, answeredFrom: "res-2" },
      { onApply: vi.fn() },
      twoResumes,
    );
    await open();
    await choose(0);
    // While the pick waits for its answers, the list and Mark applied wait with it.
    expect(select().disabled).toBe(true);
    expect(named("Mark applied").disabled).toBe(true);
    expect(host.querySelector("[data-slot='fields-status']")?.textContent).toBe(
      "Updating résumé…",
    );
    // They never came: the review in hand is still the old résumé's.
    const failed = "Could not load this resume's answers. Try again.";
    update(
      {
        fillCount: 1,
        rows,
        answeredFrom: "res-2",
        error: failed,
        reviewedFor: {
          applicationId: connection.applicationId,
          candidateId: connection.candidateId,
          resumeId: "res-2",
        },
      },
      { ...twoResumes, picked: tailored },
    );
    expect(select().disabled).toBe(false);
    expect(named("Mark applied")).toBeDefined();
    expect(autofill).not.toHaveBeenCalled();
    update(
      { fillCount: 1, rows, answeredFrom: "res-9" },
      { ...twoResumes, picked: tailored },
    );
    expect(autofill).not.toHaveBeenCalled();
    await pressAutofill();
    expect(autofill).toHaveBeenCalledExactlyOnceWith("explicit-autofill");
  });

  it("says when the candidate has no résumé yet", () => {
    show(
      { fillCount: 0, rows: [] },
      {},
      { status: "ready", choices: [], picked: null },
    );
    expect(picker().textContent).toContain("Priya has no resume in BenchQ yet");
  });

  it("says when the résumés couldn't be loaded, with a way to try again", async () => {
    show({ fillCount: 0, rows: [] }, {}, { status: "error" });
    expect(picker().querySelector("[role='alert']")!.textContent).toContain(
      "Could not load Priya's resumes",
    );
    await click("Try again");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("doesn't start Autofill while the résumés couldn't be loaded, so the error stays in view (2026-12-11)", () => {
    // The hook reviews with no résumé, as it does when the candidate has none.
    const reviewedFor = { applicationId: connection.applicationId, candidateId: connection.candidateId, resumeId: null };
    show({ fillCount: 1, rows: [row("Email", true)], reviewedFor }, {}, { status: "error" });
    expect(host.querySelector<HTMLButtonElement>("[data-slot='autofill-run']")!.disabled).toBe(true);
  });

  it("says it's loading them", () => {
    show({ fillCount: 0, rows: null }, {}, { status: "loading" });
    expect(picker().querySelector("[role='status']")!.textContent).toContain(
      "Loading Priya's resumes",
    );
  });

  it("names it as the one to attach by hand when BenchQ has no file for it", () => {
    const upload = {
      key: "cv",
      status: "manual",
      field: {
        label: "Resume/CV",
        kind: "file",
        hints: "",
        required: true,
        current: "",
      },
    } as unknown as ReviewRow;
    show({ fillCount: 0, rows: [upload] });
    expect(
      host.querySelector(
        "[data-document='resume'] [data-slot='document-held']",
      )!.textContent,
    ).toBe(`Attach by hand: ${base.label}`);
  });

  it("doesn't say a file is attached once the upload is gone and no chip names it (#148)", () => {
    show({
      fillCount: 0,
      rows: [row("Email", true)],
      attachedFile: "Priya - Java Developer.pdf",
      attachedShown: false,
    });
    // Nor shows a Resume or Cover letter section the form no longer asks for.
    expect(host.querySelector("[data-slot='document-attached']")).toBeNull();
    expect(host.querySelector("[data-slot='documents']")).toBeNull();
  });

  it("shows the file Autofill attached when the site swapped its upload for a chip (07 Q53)", () => {
    show({
      fillCount: 0,
      rows: [row("Email", true)],
      attachedFile: "Priya - Java Developer.pdf",
      attachedShown: true,
    });
    const resume = host.querySelector("[data-document='resume']")!;
    expect(
      resume.querySelector("[data-slot='document-status']")!.textContent,
    ).toBe("Attached");
    expect(
      resume.querySelector(
        "[data-slot='document-attached'] [data-slot='document-value']",
      )!.textContent,
    ).toBe("Priya - Java Developer.pdf");
    expect(
      resume.querySelector("[data-slot='document-attached']")!.textContent,
    ).toContain("Attached");
  });

  it("lists the résumé's upload with the form's other fields, ticked once a file is on it (Simplify's list)", () => {
    const upload = {
      key: "cv",
      status: "same",
      field: {
        label: "Resume/CV",
        kind: "file",
        hints: "",
        required: true,
        current: "cv.pdf",
      },
    } as unknown as ReviewRow;
    show({ fillCount: 0, rows: [upload] });
    const label = [...host.querySelectorAll("[data-slot='review-label']")].find(
      ({ textContent }) => textContent === "Resume/CV",
    )!;
    expect(
      label
        .closest("[data-slot='review-row']")!
        .querySelector("[data-slot='review-tick']")!
        .getAttribute("aria-label"),
    ).toBe("Filled");
    expect(host.querySelector("[data-slot='document-attached']")).toBeNull();
  });

  it("opens the filled form's fields under the job, Simplify's accordion, and shows the pickers again once it's closed", async () => {
    show(
      {
        fillCount: 0,
        rows: [row("Email", true, "a@example.test")],
        outcome: { filled: 1, handedBack: 0, stopped: false },
      },
      {},
      twoResumes,
    );
    const fold = () =>
      host.querySelector<HTMLButtonElement>("[data-slot='fields-fold']")!;
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    expect(fold().textContent).toBe(
      "Autofill complete! Every required field is filled",
    );
    // The pickers stay mounted while the expanded fields occupy their space.
    const fields = host.querySelector<HTMLElement>(
      "[data-slot='autofill-fields']",
    )!;
    const pickers = host.querySelector<HTMLElement>(
      "[data-slot='autofill-pickers']",
    )!;
    expect([fields.dataset.state, pickers.hidden]).toEqual(["up", true]);
    await act(async () => {
      fold().click();
    });
    expect(fold().getAttribute("aria-expanded")).toBe("false");
    expect([fields.dataset.state, pickers.hidden]).toEqual(["down", false]);
    expect(
      host.querySelector<HTMLElement>("#autofill-fields-list")!.hidden,
    ).toBe(true);
    // Closed, the résumé can change, which fills the form again from it, as always.
    await open();
    await choose(0);
    expect(pick).toHaveBeenCalledWith(tailored.id);
  });

  it("anchors the collapsed review above the separate footer and opens one scrollable fields block", async () => {
    show(
      {
        fillCount: 0,
        rows: [row("Email", true)],
        outcome: { filled: 1, handedBack: 1, stopped: false },
      },
      { onApply: vi.fn() },
    );
    const sheet = host.querySelector<HTMLElement>(
      "[data-slot='autofill-fields']",
    )!;
    const list = sheet.querySelector<HTMLElement>("#autofill-fields-list")!;
    const fold = sheet.querySelector<HTMLButtonElement>(
      "[data-slot='fields-fold']",
    )!;
    const footer = host.querySelector<HTMLElement>(
      "[data-slot='autofill-actions']",
    )!;
    expect(fold.textContent).toBe("Review 1 required field");
    expect(sheet.className).toContain("border");
    expect(list.className).toContain("overflow-y-auto");
    expect(sheet.contains(footer)).toBe(false);
    await act(async () => {
      fold.click();
    });
    expect(sheet.className).toContain("mt-auto");
    expect(list.hidden).toBe(true);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(named("Mark applied").disabled).toBe(true);
    await act(async () => {
      fold.click();
    });
    expect(list.hidden).toBe(false);
  });

  const letterUpload = (accept?: string) =>
    ({
      key: "cl",
      status: "manual",
      field: {
        label: "Cover Letter",
        kind: "file",
        hints: "",
        required: false,
        current: "",
        ...(accept ? { accept } : {}),
      },
    }) as unknown as ReviewRow;
  /** The BDE picks `file` in the Cover letter section. */
  const pickLetter = async (file: File) => {
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='cover-letter-input']",
    )!;
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  const reviewedForLetter = () => ({
    applicationId: connection.applicationId,
    candidateId: connection.candidateId,
    resumeId: base.id,
    letterFileId:
      vi.mocked(useAutofill).mock.lastCall![0].coverLetterFile?.id ?? null,
  });

  it("takes the job's cover letter from the computer, never from BenchQ, and hands it to Autofill", async () => {
    show({ fillCount: 1, rows: [row("Email", true), letterUpload()] });
    const card = host.querySelector("[data-slot='cover-letter']")!;
    expect(
      card.querySelector("[data-slot='cover-letter-status']")!.textContent,
    ).toBe("Optional");
    expect(
      card.querySelector<HTMLInputElement>("[data-slot='cover-letter-input']")!
        .accept,
    ).toBe(".pdf,.doc,.docx");
    expect(
      card.querySelector("[data-slot='cover-letter-pick']")!.textContent,
    ).toBe("Upload a cover letter");
    expect(vi.mocked(useAutofill).mock.lastCall![0].coverLetterFile).toBeNull();
    await pickLetter(new File(["x"], "photo.png"));
    expect(
      host.querySelector("[data-slot='cover-letter-error']")!.textContent,
    ).toBe("Pick a PDF or Word file.");
    await pickLetter(new File(["%PDF-1.4"], "Acme letter.pdf"));
    expect(vi.mocked(useAutofill).mock.lastCall![0].coverLetterFile).toEqual({
      name: "Acme letter.pdf",
      mimeType: "application/pdf",
      data: "JVBERi0xLjQ=",
      source: "picked",
      id: expect.stringMatching(/^own:/),
    });
    // Nothing filled while it was being read.
    expect(
      vi
        .mocked(useAutofill)
        .mock.calls.some(([options]) => options.isHeld === true),
    ).toBe(true);
    expect(vi.mocked(useAutofill).mock.lastCall![0].isHeld).toBe(false);
    update(
      {
        fillCount: 2,
        rows: [row("Email", true), letterUpload()],
        reviewedFor: reviewedForLetter(),
      },
      oneResume,
    );
    expect(
      host.querySelector("[data-slot='cover-letter-file']")!.textContent,
    ).toContain("Acme letter.pdf");
    expect(
      host.querySelector("[data-slot='cover-letter-next']")!.textContent,
    ).toBe("Autofill attaches it.");
    expect(host.querySelector("[data-slot='cover-letter-error']")).toBeNull();
  });

  it("stops using the letter on Remove, and takes the one Autofill attached off the form", async () => {
    const empty = letterUpload();
    const removeCoverLetter = vi.fn().mockResolvedValue(true);
    show({ fillCount: 1, rows: [empty], removeCoverLetter });
    await pickLetter(new File(["%PDF-1.4"], "Acme letter.pdf"));
    const attached: ReviewRow = {
      ...empty,
      status: "same",
      field: { ...empty.field, current: "Acme letter.pdf" },
    };
    await act(async () => {
      update(
        {
          fillCount: 1,
          rows: [attached],
          removeCoverLetter,
          reviewedFor: reviewedForLetter(),
        },
        oneResume,
      );
    });
    await click("Remove");
    expect(removeCoverLetter).toHaveBeenCalledTimes(1);
    expect(vi.mocked(useAutofill).mock.lastCall![0].coverLetterFile).toBeNull();
    expect(host.querySelector("[data-slot='cover-letter-file']")).toBeNull();
  });

  it("keeps the selected and attached cover letters visible when removal cannot be confirmed", async () => {
    const old = letterUpload();
    const attached: ReviewRow = {
      ...old,
      status: "same",
      field: { ...old.field, current: "old.pdf" },
    };
    const removeCoverLetter = vi.fn().mockResolvedValue(false);
    show({ fillCount: 1, rows: [attached], removeCoverLetter });
    await pickLetter(new File(["%PDF-1.4"], "new.pdf"));
    await act(async () => {
      update(
        {
          fillCount: 1,
          rows: [attached],
          removeCoverLetter,
          reviewedFor: reviewedForLetter(),
        },
        oneResume,
      );
    });
    expect(host.textContent).toContain("On form: old.pdf");
    await click("Remove");
    expect(removeCoverLetter).toHaveBeenCalledOnce();
    expect(
      host.querySelector("[data-slot='cover-letter-file']")?.textContent,
    ).toContain("new.pdf");
    expect(
      host.querySelector("[data-slot='cover-letter-error']")?.textContent,
    ).toContain("couldn't confirm removal");
    expect(host.textContent).toContain("On form: old.pdf");
  });

  it("says when the form's upload won't take the letter's kind of file", async () => {
    show({ fillCount: 1, rows: [letterUpload(".pdf")] });
    await pickLetter(new File(["PK"], "Acme letter.docx"));
    update(
      {
        fillCount: 1,
        rows: [letterUpload(".pdf")],
        reviewedFor: reviewedForLetter(),
      },
      oneResume,
    );
    expect(
      host.querySelector("[data-slot='cover-letter-refused']")!.textContent,
    ).toContain("doesn't take this kind of file");
    expect(host.querySelector("[data-slot='cover-letter-next']")).toBeNull();
  });

  it("queues only the cover-letter replacement after its file has been reviewed", async () => {
    const original = letterUpload(".pdf");
    const rows: ReviewRow[] = [
      {
        ...original,
        status: "same",
        field: { ...original.field, current: "old.pdf", isGone: true },
      },
    ];
    show({ fillCount: 0, rows });
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>("[data-slot='fields-fold']")!
        .click();
    });
    await pickLetter(new File(["%PDF-1.4"], "new.pdf"));
    expect(autofill).not.toHaveBeenCalled();
    update({ fillCount: 0, rows, reviewedFor: reviewedForLetter() }, oneResume);
    expect(autofill).toHaveBeenCalledExactlyOnceWith("cover-letter");
  });

  it("lets the BDE choose a cover letter before a field is detected", async () => {
    show({ fillCount: 1, rows: [row("Email", true)] });
    const card = host.querySelector("[data-slot='cover-letter']")!;
    expect(
      card.querySelector("[data-slot='cover-letter-status']")!.textContent,
    ).toBe("No field found");
    expect(
      card.querySelector("[data-slot='cover-letter-pick']")!.textContent,
    ).toBe("Choose a cover letter");
    await pickLetter(new File(["%PDF-1.4"], "Acme letter.pdf"));
    expect(card.textContent).toContain("Acme letter.pdf");
    expect(autofill).not.toHaveBeenCalled();
  });

  it("shows a paste instruction when the form takes a cover letter as text", () => {
    const box = {
      key: "clt",
      status: "manual",
      field: {
        label: "Cover letter",
        kind: "textarea",
        hints: "",
        required: true,
        current: "",
      },
    } as unknown as ReviewRow;
    show({ fillCount: 1, rows: [row("Email", true), box] });
    const card = host.querySelector("[data-slot='cover-letter']")!;
    expect(
      card.querySelector("[data-slot='cover-letter-status']")!.textContent,
    ).toBe("Required");
    expect(
      card.querySelector("[data-slot='cover-letter-text']")!.textContent,
    ).toBe("This form takes the letter as text. Paste it into the form.");
    expect(card.querySelector("[data-slot='cover-letter-input']")).toBeNull();
  });

  it("says Autofill attaches its file when BenchQ has one (07 Q49)", () => {
    show({
      fillCount: 1,
      rows: [upload()],
      attachment: "Priya - Java Developer.pdf",
      answeredFrom: base.id,
    });
    expect(
      host.querySelector(
        "[data-document='resume'] [data-slot='document-held']",
      )!.textContent,
    ).toBe("Autofill attaches: Priya - Java Developer.pdf");
    expect(
      host.querySelector("[data-slot='autofill-ready']")!.textContent,
    ).toBe("Ready to fill 1 field, the resume file first.");
  });

  it("doesn't promise the file first when the form's upload won't get it", () => {
    const kept = {
      ...upload(),
      status: "kept",
      field: { ...upload().field, current: "old.pdf" },
    } as ReviewRow;
    show({
      fillCount: 1,
      rows: [kept, row("Email", true)],
      attachment: "Priya - Java Developer.pdf",
      answeredFrom: base.id,
    });
    expect(
      host.querySelector("[data-slot='autofill-ready']")!.textContent,
    ).toBe("Ready to fill 1 field.");
  });

  it("says where the file comes from: made from the picked version, or as uploaded (docs/02 §8.2)", () => {
    show({
      fillCount: 1,
      rows: [upload()],
      attachment: "Priya - Java Developer.pdf",
      attachmentSource: "generated",
      answeredFrom: base.id,
    });
    expect(
      host.querySelector("[data-slot='resume-file-source']")!.textContent,
    ).toBe("Made from Base 1 · v2");
    update(
      {
        fillCount: 1,
        rows: [upload()],
        attachment: "Priya - Java Developer.pdf",
        attachmentSource: "uploaded",
        answeredFrom: base.id,
      },
      oneResume,
    );
    expect(
      host.querySelector("[data-slot='resume-file-source']")!.textContent,
    ).toBe("Uploaded file");
  });

  it("takes a PDF or Word file from the computer in place of the résumé's own (Q5)", async () => {
    show({
      fillCount: 1,
      rows: [upload()],
      attachment: "Priya - Java Developer.pdf",
      attachmentSource: "generated",
      answeredFrom: base.id,
    });
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='own-file-input']",
    )!;
    expect(input.accept).toBe(".pdf,.doc,.docx");
    expect(host.querySelector("[data-slot='own-file-pick']")).toBeNull();
    await open();
    expect(
      host.querySelector("[role='group'] [data-slot='own-file-pick']")
        ?.textContent,
    ).toBe("Upload a different résumé");
    const choose = async (file: File) => {
      Object.defineProperty(input, "files", {
        value: [file],
        configurable: true,
      });
      await act(async () => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await choose(new File(["x"], "photo.png"));
    expect(
      host.querySelector("[data-slot='own-file-error']")!.textContent,
    ).toBe("Pick a PDF or Word file.");
    await choose(new File(["%PDF-1.4"], "mine.pdf", { lastModified: 1 }));
    expect(vi.mocked(useAutofill).mock.lastCall![0].pickedFile).toEqual({
      name: "mine.pdf",
      mimeType: "application/pdf",
      data: "JVBERi0xLjQ=",
      source: "picked",
      id: expect.stringMatching(/^own:/),
    });
    // Nothing filled while the pick was being read (#148).
    expect(
      vi
        .mocked(useAutofill)
        .mock.calls.some(([options]) => options.isHeld === true),
    ).toBe(true);
    expect(vi.mocked(useAutofill).mock.lastCall![0].isHeld).toBe(false);
    expect(host.querySelector("[data-slot='own-file-error']")).toBeNull();
  });

  /** The BDE picks `file` with the Resume section's picker; the hooks then say `state`, with the review for that file. */
  async function pickOwn(
    state: State,
    file = new File(["%PDF-1.4"], "mine.pdf", { lastModified: 1 }),
  ) {
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='own-file-input']",
    )!;
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    update({ ...state, reviewedFor: reviewedForOwn() }, oneResume);
  }
  /** The review for the file the BDE picked last, as the hook would report it. */
  const reviewedForOwn = () => ({
    applicationId: connection.applicationId,
    candidateId: connection.candidateId,
    resumeId: base.id,
    fileId: vi.mocked(useAutofill).mock.lastCall![0].pickedFile?.id ?? null,
  });
  const generated = {
    fillCount: 1,
    rows: [upload()],
    attachment: "Priya - Java Developer.pdf",
    attachmentSource: "generated" as const,
    answeredFrom: base.id,
  };

  it("uses the newly selected saved résumé file after a local file was picked", async () => {
    show(generated, {}, twoResumes);
    await pickOwn({ ...generated, attachmentSource: "picked" });
    update({ ...generated, reviewedFor: reviewedForOwn() }, twoResumes);
    await open();
    await choose(0);
    expect(vi.mocked(useAutofill).mock.lastCall![0].pickedFile).toBeNull();
    expect(autofill).not.toHaveBeenCalled();
    update(
      { ...generated, answeredFrom: tailored.id },
      { ...twoResumes, picked: tailored },
    );
    expect(autofill).not.toHaveBeenCalled();
    await pressAutofill();
    expect(autofill).toHaveBeenCalledTimes(1);
    expect(autofill.mock.calls[0]![0]).toBe("explicit-autofill");
  });

  it("names the BDE's own file and offers to take it off again", async () => {
    show(generated);
    await pickOwn({ ...generated, attachmentSource: "picked" });
    expect(
      host.querySelector("[data-slot='resume-file-source']")!.textContent,
    ).toBe("Your file");
    expect(host.querySelector("[data-slot='own-file-pick']")).toBeNull();
    await click("Remove");
    expect(vi.mocked(useAutofill).mock.lastCall![0].pickedFile).toBeNull();
  });

  it("still offers to stop using the BDE's own file once it's on the form, and where the site swapped the upload for a chip", async () => {
    show(generated);
    const attachedRow = {
      ...upload(),
      status: "same",
      field: { ...upload().field, current: "Priya - Java Developer.pdf" },
    } as ReviewRow;
    await pickOwn({
      ...generated,
      fillCount: 0,
      rows: [attachedRow],
      attachmentSource: "picked",
    });
    expect(
      host.querySelector("[data-slot='resume-file-source']")!.textContent,
    ).toBe("Your file");
    expect(named("Remove")).toBeTruthy();
    update(
      {
        ...generated,
        fillCount: 0,
        rows: [row("Email", true, "a@example.test")],
        attachmentSource: "picked",
        attachedFile: "Priya - Java Developer.pdf",
        attachedShown: true,
        reviewedFor: reviewedForOwn(),
      },
      oneResume,
    );
    expect(
      host.querySelector(
        "[data-document='resume'] [data-slot='document-status']",
      )!.textContent,
    ).toBe("Attached");
    expect(named("Remove")).toBeTruthy();
    // The upload gone with no chip either: Remove still shows, and nothing says a file goes on (#148).
    update(
      {
        ...generated,
        fillCount: 0,
        rows: [row("Email", true, "a@example.test")],
        attachmentSource: "picked",
        attachedFile: null,
        attachedShown: false,
        reviewedFor: reviewedForOwn(),
      },
      oneResume,
    );
    expect(
      host.querySelector(
        "[data-document='resume'] [data-slot='document-status']",
      )!.textContent,
    ).toBe("No field found");
    expect(named("Remove")).toBeTruthy();
    expect(
      host.querySelector(
        "[data-document='resume'] [data-slot='document-held']",
      ),
    ).toBeNull();
  });

  it("keeps the BDE's own file when the panel is rebuilt, as on a switch to another tab and back (#148's review)", async () => {
    show(generated);
    await pickOwn({ ...generated, attachmentSource: "picked" });
    act(() => {
      root!.unmount();
    });
    root = createRoot(host);
    act(() => {
      root!.render(cloneElement(element));
    });
    expect(vi.mocked(useAutofill).mock.lastCall![0].pickedFile).toMatchObject({
      name: "mine.pdf",
      source: "picked",
    });
    expect(
      host.querySelector("[data-slot='resume-file-source']")!.textContent,
    ).toBe("Your file");
    // Another candidate's panel has none of it.
    act(() => {
      root!.render(
        cloneElement(element, {
          connection: {
            ...connection,
            candidateId: "cand-2",
            applicationId: "app-2",
          },
        }),
      );
    });
    expect(vi.mocked(useAutofill).mock.lastCall![0].pickedFile).toBeNull();
  });

  it("keeps holding fills for a pick still being read when the panel is rebuilt, and uses the file once read", async () => {
    show(generated);
    let finishRead: (buffer: ArrayBuffer) => void = () => undefined;
    const file = new File(["%PDF-1.4"], "slow.pdf", { lastModified: 2 });
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishRead = resolve;
        }),
    });
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='own-file-input']",
    )!;
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => {
      root!.unmount();
    });
    root = createRoot(host);
    act(() => {
      root!.render(cloneElement(element));
    });
    expect(vi.mocked(useAutofill).mock.lastCall![0].isHeld).toBe(true);
    await act(async () => {
      finishRead(new TextEncoder().encode("%PDF-1.4").buffer as ArrayBuffer);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(vi.mocked(useAutofill).mock.lastCall![0]).toMatchObject({
      isHeld: false,
      pickedFile: { name: "slow.pdf" },
    });
  });

  it("offers a local replacement inside the dropdown for BenchQ's attachment and leaves a manual one alone", async () => {
    const onForm = (name: string) =>
      ({
        ...upload(),
        status: "same",
        field: { ...upload().field, current: name },
      }) as ReviewRow;
    show({
      ...generated,
      fillCount: 0,
      rows: [onForm("Priya - Java Developer.pdf")],
      attachedFile: "Priya - Java Developer.pdf",
    });
    await open();
    expect(host.querySelector("[data-slot='own-file-pick']")?.textContent).toBe(
      "Upload a different résumé",
    );
    update(
      {
        ...generated,
        fillCount: 0,
        rows: [onForm("by-hand.pdf")],
        attachedFile: null,
      },
      oneResume,
    );
    expect(host.querySelector("[data-slot='own-file-pick']")).toBeNull();
  });

  it("swaps a file picked in place of BenchQ's at once, and swaps back on Remove (#148's review)", async () => {
    const attachedRow = {
      ...upload(),
      status: "same",
      field: { ...upload().field, current: "Priya - Java Developer.pdf" },
    } as ReviewRow;
    const attached = {
      ...generated,
      rows: [attachedRow],
      attachedFile: "Priya - Java Developer.pdf",
    };
    show(attached);
    expect(autofill).not.toHaveBeenCalled();
    await pickOwn({ ...attached, fillCount: 1, attachmentSource: "picked" });
    expect(autofill).toHaveBeenCalledTimes(1);
    // The BDE's file is the one on the form now, under the résumé's file name: Remove knows it by its identity, and puts
    // the résumé's own back the same way.
    const ownId = vi.mocked(useAutofill).mock.lastCall![0].pickedFile!.id;
    holdsFile.mockImplementation((id) => id === ownId);
    update(
      {
        ...attached,
        fillCount: 0,
        attachedFile: "Priya - Java Developer.pdf",
        attachmentSource: "picked",
        reviewedFor: reviewedForOwn(),
      },
      oneResume,
    );
    await click("Remove");
    expect(holdsFile).toHaveBeenCalledWith(ownId);
    update(
      {
        ...attached,
        fillCount: 1,
        reviewedFor: {
          applicationId: connection.applicationId,
          candidateId: connection.candidateId,
          resumeId: base.id,
          fileId: null,
        },
      },
      oneResume,
    );
    expect(autofill).toHaveBeenCalledTimes(2);
    // A rebuilt panel doesn't swap the same pick again.
    await act(async () => {});
    act(() => {
      root!.unmount();
    });
    root = createRoot(host);
    act(() => {
      root!.render(cloneElement(element));
    });
    expect(autofill).toHaveBeenCalledTimes(2);
  });

  it("still swaps a pick read while the panel was rebuilt, as on a switch to another tab and back (#148's review)", async () => {
    const attachedRow = {
      ...upload(),
      status: "same",
      field: { ...upload().field, current: "Priya - Java Developer.pdf" },
    } as ReviewRow;
    const attached = {
      ...generated,
      rows: [attachedRow],
      attachedFile: "Priya - Java Developer.pdf",
      fillCount: 1,
    };
    show(attached);
    let finishRead: (buffer: ArrayBuffer) => void = () => undefined;
    const file = new File(["%PDF-1.4"], "slow.pdf", { lastModified: 3 });
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishRead = resolve;
        }),
    });
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='own-file-input']",
    )!;
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => {
      root!.unmount();
    });
    root = createRoot(host);
    act(() => {
      root!.render(cloneElement(element));
    });
    await act(async () => {
      finishRead(new TextEncoder().encode("%PDF-1.4").buffer as ArrayBuffer);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    update(
      {
        ...attached,
        attachmentSource: "picked",
        reviewedFor: reviewedForOwn(),
      },
      oneResume,
    );
    expect(autofill).toHaveBeenCalledTimes(1);
  });

  it("runs a swap though no answer is left to fill, and waits for the résumés before queuing one (#148's review)", async () => {
    // The site swapped its upload for a chip and every answer is in: the swap still runs Autofill, to take the old off.
    const done = {
      ...generated,
      fillCount: 0,
      rows: [row("Email", true, "a@example.test")],
      attachedFile: "Priya - Java Developer.pdf",
      attachedShown: true,
    };
    show(done);
    let finishRead: (buffer: ArrayBuffer) => void = () => undefined;
    const file = new File(["%PDF-1.4"], "mine.pdf", { lastModified: 4 });
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          finishRead = resolve;
        }),
    });
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='resume-picker'] [data-slot='own-file-input']",
    )!;
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    // The résumés load again while the file is read: the swap waits for them.
    update(done, { status: "loading" });
    await act(async () => {
      finishRead(new TextEncoder().encode("%PDF-1.4").buffer as ArrayBuffer);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(autofill).not.toHaveBeenCalled();
    update(
      { ...done, attachmentSource: "picked", reviewedFor: reviewedForOwn() },
      oneResume,
    );
    expect(autofill).toHaveBeenCalledTimes(1);
  });

  it("says a picked file was refused though BenchQ's is on the form, which stays, with one chooser (#148's review)", async () => {
    const attachedRow = {
      ...upload(),
      status: "same",
      field: { ...upload().field, current: "Priya - Java Developer.pdf" },
    } as ReviewRow;
    const onForm = {
      ...generated,
      fillCount: 0,
      rows: [attachedRow],
      attachedFile: "Priya - Java Developer.pdf",
    };
    show(onForm);
    await pickOwn(
      { ...onForm, attachmentSource: "picked", refusedAccept: ".pdf" },
      new File(["PK"], "mine.docx", { lastModified: 5 }),
    );
    expect(
      host.querySelector("[data-slot='resume-file-refused']")!.textContent,
    ).toBe(
      "Your file, mine.docx, isn't a kind this form's upload takes (.pdf). The file already on the form stays. Use another file, or attach one by hand.",
    );
    expect(named("Remove")).toBeTruthy();
    await act(async () => {});
    await open();
    expect(
      host.querySelectorAll(
        "[data-slot='resume-picker'] [data-slot='own-file-pick']",
      ),
    ).toHaveLength(1);
  });

  it("shows why a file wasn't taken, though a file is already on the form (#148's review)", async () => {
    const attachedRow = {
      ...upload(),
      status: "same",
      field: { ...upload().field, current: "Priya - Java Developer.pdf" },
    } as ReviewRow;
    show({
      ...generated,
      fillCount: 0,
      rows: [attachedRow],
      attachedFile: "Priya - Java Developer.pdf",
    });
    const input = host.querySelector<HTMLInputElement>(
      "[data-slot='resume-picker'] [data-slot='own-file-input']",
    )!;
    Object.defineProperty(input, "files", {
      value: [new File(["x"], "photo.png")],
      configurable: true,
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      host.querySelector(
        "[data-document='resume'] [data-slot='own-file-error']",
      )!.textContent,
    ).toBe("Pick a PDF or Word file.");
    await open();
    expect(
      host.querySelector(
        "[data-slot='resume-picker'] [data-slot='own-file-pick']",
      ),
    ).not.toBeNull();
  });

  it("says when the form's upload won't take the file, and keeps the BDE's controls", async () => {
    show(generated);
    await pickOwn({
      ...generated,
      rows: [emptyUpload()],
      attachment: null,
      attachmentSource: null,
      refusedAccept: ".docx",
    });
    expect(
      host.querySelector("[data-slot='resume-file-refused']")!.textContent,
    ).toBe(
      "Your file, mine.pdf, isn't a kind this form's upload takes (.docx). Use another file, or attach one by hand.",
    );
    await open();
    expect(named("Upload a different résumé")).toBeTruthy();
    expect(named("Remove")).toBeTruthy();
  });

  it("says when the file couldn't be made, with Try again and a file from the computer", async () => {
    const rescan = vi.fn();
    show({
      fillCount: 1,
      rows: [emptyUpload()],
      fileProblem: true,
      rescan,
      answeredFrom: base.id,
    });
    expect(
      host.querySelector("[data-slot='resume-file-problem']")!.textContent,
    ).toBe(
      "The resume file couldn't be made. Try again, or use a file from your computer.",
    );
    await open();
    expect(named("Upload a different résumé")).toBeTruthy();
    await click("Try again");
    expect(rescan).toHaveBeenCalledTimes(1);
  });
});

describe("the summary a run leaves", () => {
  it("names the résumé it attached, where the site shows it as a chip", () => {
    show({
      fillCount: 0,
      rows: [row("Email", true, "a@example.test")],
      outcome: { filled: 2, handedBack: 0, stopped: false },
      attachedFile: "Priya - Java Developer.pdf",
      attachedShown: true,
    });
    expect(
      host.querySelector("[data-slot='autofill-done-file']")!.textContent,
    ).toBe("Resume attached: Priya - Java Developer.pdf");
    expect(
      host.querySelector("[data-slot='autofill-done-no-file']"),
    ).toBeNull();
  });

  it("warns when the résumé isn't on the form after the run, with the way to its field", () => {
    show({
      fillCount: 0,
      rows: [emptyUpload(), row("Email", true, "a@example.test")],
      outcome: { filled: 1, handedBack: 0, stopped: false },
    });
    expect(host.querySelector("[data-slot='autofill-done']")!.textContent).toBe(
      "Filled 1",
    );
    expect(
      host.querySelector("[data-slot='autofill-done-no-file']")!.textContent,
    ).toContain("The resume isn't on the form yet. Attach it by hand.");
    expect(host.querySelector("[data-slot='autofill-done-go']")?.classList.contains("bq-secondary")).toBe(true);
  });

  it("warns when the site took the upload away and no chip names the file (#148)", () => {
    show({
      fillCount: 0,
      rows: [row("Email", true, "a@example.test")],
      outcome: { filled: 2, handedBack: 0, stopped: false },
      attachedFile: "Priya - Java Developer.pdf",
    });
    expect(host.querySelector("[data-slot='autofill-done-file']")).toBeNull();
    expect(
      host.querySelector("[data-slot='autofill-done-no-file']")!.textContent,
    ).toBe("The resume isn't on the form yet. Attach it by hand.");
  });

  it("believes the form, not the earlier write: an upload the site cleared is still missing", () => {
    show({
      fillCount: 0,
      rows: [emptyUpload(), row("Email", true, "a@example.test")],
      outcome: { filled: 2, handedBack: 1, stopped: false },
      attachedFile: "Priya - Java Developer.pdf",
    });
    expect(host.querySelector("[data-slot='autofill-done-file']")).toBeNull();
    expect(
      host.querySelector("[data-slot='autofill-done-no-file']"),
    ).not.toBeNull();
  });

  it("counts what still needs the BDE and what the form already held", () => {
    const kept = {
      ...row("City", false, "Austin"),
      status: "kept",
    } as ReviewRow;
    show({
      fillCount: 0,
      rows: [row("Phone", true), kept],
      outcome: { filled: 4, handedBack: 0, stopped: false },
    });
    expect(host.querySelector("[data-slot='autofill-done']")!.textContent).toBe(
      "Filled 4 · 1 needs you · 1 kept as it was",
    );
  });
});

describe("the keyboard shortcuts", () => {
  const registerPanel = () => act(async () => { answerPanelWindow(); });
  const press = (
    command: string,
    tabId = 7,
    sender: object = { id: "extension-id" },
    windowId = 1,
  ) =>
    act(async () => {
      fake.runtime.onMessage.fire(
        { type: "shortcut", command, tabId, windowId },
        sender,
        () => undefined,
      );
    });

  it("run Autofill on its key, for this tab's job", async () => {
    show({ fillCount: 1, rows: [row("Email", true)] });
    await registerPanel();
    await press("run-autofill");
    expect(autofill).toHaveBeenCalledTimes(1);
  });

  it("shows the default or custom Autofill binding and keeps setup off the Autofill page", async () => {
    show({ fillCount: 1, rows: [row("Email", true)] });
    await act(async () => {});
    const action = host.querySelector("[data-slot='autofill-cta']")!;
    expect(action.querySelector("kbd")).toBeNull();
    expect(action.textContent).not.toContain("Set shortcut");
    fake.commands.getAll.mockResolvedValue([{ name: "run-autofill", shortcut: "Alt+Shift+F" }]);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(action.querySelector("kbd")?.textContent).toBe("Alt + Shift + F");
    fake.commands.getAll.mockResolvedValue([{ name: "run-autofill", shortcut: "Alt+Shift+J" }]);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(action.querySelector("kbd")?.textContent).toBe("Alt + Shift + J");
    expect(action.textContent).not.toContain("Set shortcut");
    update({ fillCount: 0, rows: [row("Email", true)] }, oneResume);
    expect(host.querySelector("[data-slot='autofill-cta'] kbd")).toBeNull();
  });

  it("do nothing when Autofill couldn't be clicked", async () => {
    show({ fillCount: 0, rows: [row("Email", true)], scanning: true });
    await registerPanel();
    await press("run-autofill");
    expect(autofill).not.toHaveBeenCalled();
  });

  it("leave another tab's key alone, and a message that isn't the worker's", async () => {
    show({ fillCount: 1, rows: [row("Email", true)] });
    await registerPanel();
    await press("run-autofill", 8);
    await press("run-autofill", 7, {
      id: "extension-id",
      tab: { id: 7, windowId: 1 },
    });
    await press("run-autofill", 7, { id: "another-extension" });
    await press("run-autofill", 7, { id: "extension-id" }, 2);
    expect(autofill).not.toHaveBeenCalled();
  });

  it("ignores both shortcuts in a hidden panel or a standalone extension tab", async () => {
    const onApply = vi.fn();
    show({ fillCount: 1, rows: [row("Email", false)] }, { onApply });
    await registerPanel();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      await press("run-autofill");
      await press("mark-applied");
    } finally {
      visibility.mockRestore();
    }
    fake.tabs.getCurrent.mockResolvedValue({ id: 15 });
    await registerPanel();
    await press("run-autofill");
    await press("mark-applied");
    expect(autofill).not.toHaveBeenCalled();
    expect(host.querySelector("dialog[open]")).toBeNull();
  });

  it("opens the Autofill fields immediately and keeps focus before, during, and after a shortcut run", async () => {
    let finish!: () => void;
    autofill.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    const rows = [row("Email", true, ""), row("Phone", true)];
    show({ fillCount: 1, rows });
    await registerPanel();
    const employerInput = document.createElement("input");
    document.body.append(employerInput);
    employerInput.focus();
    try {
      await press("run-autofill");
      expect(host.querySelector("[data-slot='fields-fold']")?.getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector("[data-slot='fields-status']")?.textContent).toBe("Autofilling…");
      expect(document.activeElement).toBe(employerInput);
      update({ fillCount: 1, rows, filling: true }, oneResume);
      await act(async () => { finish(); });
      update({ fillCount: 0, rows, outcome: { filled: 1, handedBack: 1, stopped: false } }, oneResume);
      expect(host.querySelector("[data-slot='review-needed-title']")).not.toBeNull();
      expect(document.activeElement).toBe(employerInput);
    } finally {
      employerInput.remove();
    }
  });

  it("opens Mark applied without focusing Yes or applying until confirmed", async () => {
    const onApply = vi.fn();
    show({ fillCount: 0 }, { onApply });
    await registerPanel();
    const employerInput = document.createElement("input");
    document.body.append(employerInput);
    employerInput.focus();
    try {
      await press("mark-applied");
      expect(host.querySelector("dialog[data-slot='autofill-confirm'][open]")).not.toBeNull();
      expect(document.activeElement).toBe(employerInput);
      expect(onApply).not.toHaveBeenCalled();
      await act(async () => { host.querySelector<HTMLButtonElement>("[data-slot='mark-applied-confirm']")!.click(); });
      expect(onApply).toHaveBeenCalledOnce();
    } finally {
      employerInput.remove();
    }
  });
});

describe("the job card", () => {
  // Nothing read for the details page until a test says what BenchQ and the page hold.
  beforeEach(() => {
    vi.mocked(usePosting).mockReturnValue({
      posting: { status: "none" },
      retry: vi.fn(),
    });
    vi.mocked(usePageJob).mockReturnValue(null);
  });

  it("shows the job title, candidate and company, with both labeled actions grouped together", () => {
    const details = {
      location: "Atlanta, GA - Hybrid; Denver, CO",
      salary_min: 120000,
      salary_max: 150000,
    } as unknown as Application;
    show({}, { details });
    const card = host.querySelector("[data-slot='job-card']")!;
    expect(card.querySelector("h2")!.textContent).toBe("Java Developer");
    expect(
      card.querySelector("[data-slot='job-card-candidate']")!.textContent,
    ).toBe("Priya");
    expect(
      card.querySelector("[data-slot='job-card-company']")!.textContent,
    ).toBe("Acme");
    expect(card.textContent).not.toContain("Atlanta");
    expect(card.textContent).not.toContain("$120k");
    expect(card.textContent).not.toContain("Linked job");
    expect(
      [...card.querySelectorAll("[data-slot='job-card-actions'] button")].map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["Job details", "Disconnect"]);
  });

  // What the applications list has for the job: no description, type, mode or posted date. Those are in its posting.
  const listed = {
    title: "Java Developer",
    company: "Acme",
    location: "Atlanta, GA",
    salary_min: 120000,
    salary_max: 150000,
    url: "https://jobs.acme.test/1",
    job_id: "post-1",
  } as unknown as Application;
  const openDetails = () =>
    act(() => {
      host
        .querySelector<HTMLButtonElement>("[data-slot='job-details-open']")!
        .click();
    });

  it("opens the job's details page from its posting in BenchQ: its facts, its description in sections and its pay", () => {
    vi.mocked(usePosting).mockImplementation(
      (_firm, _user, _candidate, postingId) => ({
        retry: vi.fn(),
        posting: postingId
          ? {
              status: "ready",
              posting: {
                id: "post-1",
                title: "Java Developer",
                company: "Acme",
                location: "Atlanta, GA",
                url: "https://jobs.acme.test/1",
                employmentType: "FULL_TIME",
                workMode: "remote",
                postedAt: "2026-11-10",
                description:
                  "<p>Build the payments API.</p><h3>Requirements</h3><ul><li>Java 17</li></ul>",
              },
            }
          : { status: "none" },
      }),
    );
    show({}, { details: listed });
    // Read only once the BDE opens the page.
    expect(usePosting).toHaveBeenLastCalledWith(
      "firm-1",
      "user-1",
      "cand-1",
      null,
      expect.any(Function),
    );
    openDetails();
    expect(usePosting).toHaveBeenLastCalledWith(
      "firm-1",
      "user-1",
      "cand-1",
      "post-1",
      expect.any(Function),
    );
    const page = host.querySelector("[data-slot='job-details']")!;
    expect(
      page.querySelector("[data-slot='job-details-title']")!.textContent,
    ).toBe("Java Developer");
    expect(
      [...page.querySelectorAll("[data-slot='job-details-section'] h3")].map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["About the role", "Requirements"]);
    // Where, the employment and the work mode as badges, then the requirements as a list.
    expect(
      [...page.querySelectorAll("li")].map(({ textContent }) => textContent),
    ).toEqual(["Atlanta, GA", "Full-time", "Remote", "Java 17"]);
    expect(page.textContent).toContain("$120k–$150k/yr");
    expect(page.textContent).toContain("10 Nov 2026");
    expect(
      page
        .querySelector("[data-slot='job-details-actions'] a")!
        .getAttribute("href"),
    ).toBe("https://jobs.acme.test/1");
    // The page is the job's: the form's controls aren't under it.
    expect(host.querySelector("[data-slot='autofill-run']")).toBeNull();
    act(() => {
      named("Back to Autofill").click();
    });
    expect(host.querySelector("[data-slot='job-details']")).toBeNull();
    expect(host.querySelector("[data-slot='job-card']")).not.toBeNull();
  });

  it("shows a job added from its page as Add job showed it: the page's description, its pay as stated, its job ID", () => {
    vi.mocked(usePosting).mockReturnValue({
      retry: vi.fn(),
      posting: {
        status: "ready",
        posting: {
          id: "post-1",
          title: "Java Developer",
          company: "Acme",
          location: "Atlanta, GA",
          url: "https://jobs.acme.test/1",
          description: "Build the payments API.\nBenefits\n401(k) with match",
          employmentType: "Full-time",
          workMode: "hybrid",
          descriptionHtml:
            "<p>Build the payments API.</p><h3>Benefits</h3><ul><li>401(k) with match</li></ul>",
          salaryMin: 164200,
          salaryMax: 229990,
          salaryCurrency: "USD",
          salaryPeriod: "year",
          requisitionId: "R123456",
          logoUrl: "https://acme.example/logo.png",
        },
      },
    });
    show({}, { details: listed });
    openDetails();
    const page = host.querySelector("[data-slot='job-details']")!;
    expect(
      [...page.querySelectorAll("[data-slot='job-details-section'] h3")].map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["About the role", "Benefits"]);
    expect(
      [...page.querySelectorAll("li")].map(({ textContent }) => textContent),
    ).toEqual(["Atlanta, GA", "Full-time", "Hybrid", "401(k) with match"]);
    expect(
      [...page.querySelectorAll("dd")].map(({ textContent }) => textContent),
    ).toEqual(["USD 164,200–229,990 a year", "R123456"]);
    expect(page.querySelector("img")?.getAttribute("src")).toBe(
      "https://acme.example/logo.png",
    );
  });

  it("takes what BenchQ doesn't hold from the job's page, while the tab still shows it", () => {
    vi.mocked(usePosting).mockReturnValue({
      retry: vi.fn(),
      posting: {
        status: "ready",
        posting: {
          id: "post-1",
          title: "Java Developer",
          company: "Acme",
          location: "Atlanta, GA",
          url: "https://jobs.acme.test/1",
          description: "Build things.",
        },
      },
    });
    vi.mocked(usePageJob).mockImplementation((_tab, isOpen) =>
      isOpen
        ? {
            title: "Java Developer",
            company: "Acme",
            location: "Atlanta, GA",
            url: "https://jobs.acme.test/1",
            isJobPage: true,
            description: "<h3>Benefits</h3><ul><li>401(k)</li></ul>",
            salaryMin: 60,
            salaryCurrency: "USD",
            salaryPeriod: "hour",
            requisitionId: "R9",
          }
        : null,
    );
    show({}, { details: listed });
    expect(usePageJob).toHaveBeenLastCalledWith(7, false);
    openDetails();
    expect(usePageJob).toHaveBeenLastCalledWith(7, true);
    const page = host.querySelector("[data-slot='job-details']")!;
    expect(
      [...page.querySelectorAll("[data-slot='job-details-section'] h3")].map(
        ({ textContent }) => textContent,
      ),
    ).toEqual(["Benefits"]);
    expect(
      [...page.querySelectorAll("dd")].map(({ textContent }) => textContent),
    ).toEqual(["From USD 60 an hour", "R9"]);
  });

  it("holds the description's place while the posting loads, and offers Try again when it couldn't be read", () => {
    vi.mocked(usePosting).mockReturnValue({
      posting: { status: "loading" },
      retry: vi.fn(),
    });
    show({}, { details: listed });
    openDetails();
    expect(
      host
        .querySelector("[data-slot='job-details-loading']")!
        .getAttribute("role"),
    ).toBe("status");
    expect(host.textContent).not.toContain(
      "This posting gives no description.",
    );
    // What the list has shows meanwhile.
    expect(
      host.querySelector("[data-slot='job-details-title']")!.textContent,
    ).toBe("Java Developer");
    const retry = vi.fn();
    vi.mocked(usePosting).mockReturnValue({
      posting: { status: "error" },
      retry,
    });
    update({}, oneResume);
    expect(
      host.querySelector("[data-slot='job-details-error'] [role='alert']")!
        .textContent,
    ).toBe("Could not load the job's description.");
    act(() => {
      named("Try again").click();
    });
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("the note a run leaves", () => {
  const note = () => host.querySelector("[data-slot='autofill-result']");
  const title = () =>
    host.querySelector("[data-slot='autofill-result-title']")?.textContent;
  const detail = () =>
    host.querySelector("[data-slot='autofill-result-detail']")?.textContent;

  it("is gone from a run that ended as it should: only the summary shows, in green", () => {
    const rows = [
      row("Email", true, "a@example.test"),
      row("Phone", true),
      row("Website", false),
    ];
    show({
      fillCount: 0,
      rows,
      outcome: { filled: 15, handedBack: 1, stopped: false },
    });
    expect(note()).toBeNull();
    expect(host.textContent).not.toContain("Still empty");
    expect(host.querySelector("[data-slot='autofill-done']")?.textContent).toBe(
      "Filled 15 · 2 need you",
    );
    expect(
      host.querySelector("[data-slot='autofill-done']")?.className,
    ).toContain("--color-success-fg");
  });

  it("stays when the run stopped, in amber, until the BDE closes it", () => {
    vi.useFakeTimers();
    try {
      show({
        fillCount: 2,
        outcome: { filled: 1, handedBack: 0, stopped: true, reason: "job" },
      });
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect([title(), detail()]).toEqual([
        "BenchQ stopped: the job changed",
        "This tab shows a different job now.",
      ]);
      expect(note()?.className).toContain("--color-warning-bg");
      act(() => {
        note()!.querySelector("button")!.click();
      });
      expect(note()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a run's first steps", () => {
  it("say what's happening beside a spinner, and hold Autofill and the picker until it's done", () => {
    show({ fillCount: 2, step: "Taking the old resume's file off…" });
    const step = host.querySelector("[data-slot='autofill-step']")!;
    expect([step.getAttribute("role"), step.textContent]).toEqual([
      "status",
      "Taking the old resume's file off…",
    ]);
    expect(
      host.querySelector<HTMLButtonElement>("[data-slot='autofill-run']")!,
    ).toMatchObject({ disabled: true, textContent: "Filling…" });
  });
});

describe("the buttons at the bottom", () => {
  it("make Mark applied plain to see while there are fields to fill: a done look of its own, and what it's for", () => {
    show({ fillCount: 3 }, { onApply: vi.fn() });
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Autofill this page",
      "Mark applied",
    ]);
    const markApplied = named("Mark applied");
    expect(markApplied.className).toContain("color-success-bg");
    expect(markApplied.className).not.toContain("bq-primary");
    const hint = host.querySelector("[data-slot='mark-applied-hint']")!;
    expect(hint.textContent).toBe(
      "Submitted the form? Mark the job applied in BenchQ.",
    );
    expect(markApplied.getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("keeps Mark applied disabled on a site BenchQ may not read", () => {
    show(
      {
        rows: null,
        reviewedFor: {
          applicationId: "another-app",
          candidateId: "cand-1",
          resumeId: null,
        },
        fillCount: 0,
        needsAccess: {
          origins: ["https://careers.acme.test/*"],
          host: "careers.acme.test",
        },
        isAccessDenied: true,
      },
      { onApply: vi.fn() },
    );
    expect(host.querySelector("[data-slot='site-access']")).not.toBeNull();
    const mark = host.querySelector<HTMLButtonElement>(
      "[data-slot='mark-applied']",
    )!;
    expect(mark.disabled).toBe(true);
  });

  it("keep Mark applied waiting for the review when there is no access question", () => {
    show(
      {
        rows: null,
        reviewedFor: {
          applicationId: "another-app",
          candidateId: "cand-1",
          resumeId: null,
        },
        fillCount: 0,
      },
      { onApply: vi.fn() },
    );
    expect(
      host.querySelector<HTMLButtonElement>("[data-slot='mark-applied']")!
        .disabled,
    ).toBe(true);
  });

  it("lead with Mark applied once nothing is left to fill", () => {
    show({ fillCount: 0 }, { onApply: vi.fn() });
    expect(atBottom()[0]!.className).toContain("bq-primary");
  });

  it("leave Mark applied out while a run fills the form", () => {
    show({ fillCount: 3, filling: true, undoable: 2 }, { onApply: vi.fn() });
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Filling…",
    ]);
    expect(atBottom().map(({ disabled }) => disabled)).toEqual([true]);
  });

  it("keeps only Mark applied in the footer after a run", () => {
    show({ fillCount: 0, undoable: 2 }, { onApply: vi.fn() });
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Mark applied",
    ]);
  });

  it("wait for every required field before Mark applied, and say how many are left", () => {
    show(
      {
        fillCount: 0,
        rows: [row("Email", true), row("Phone", true, "555 0100")],
      },
      { onApply: vi.fn() },
    );
    expect(
      host.querySelector(
        "[data-slot='autofill-actions'] [data-slot='required-left']",
      )!.textContent,
    ).toBe("Fill 1 required field to mark applied");
    expect(named("Mark applied").disabled).toBe(true);
    expect(named("Mark applied").getAttribute("aria-describedby")).toBe(
      "required-left",
    );
  });

  it("say Applied once it's done, while the tab shows another job", () => {
    show(
      { fillCount: 0 },
      { isApplied: true, tabUrl: "https://jobs.acme.test/jobs/98765" },
    );
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Applied",
    ]);
    expect(atBottom()[0]!.disabled).toBe(true);
  });

  it("show the success page once it's marked applied: the job, whose application, its status, then BenchQ or the jobs", () => {
    show({ fillCount: 0 }, { isApplied: true });
    const page = host.querySelector("[data-slot='applied-page']")!;
    expect(page.querySelector("#applied-title")!.textContent).toBe(
      "Great job!",
    );
    expect(
      page.querySelector("[data-slot='applied-job']")!.textContent,
    ).toContain("Java Developer");
    expect(
      [...page.querySelectorAll("dd")].map(({ textContent }) => textContent),
    ).toEqual(["Priya", "Applied"]);
    expect(
      page
        .querySelector("[data-slot='applied-actions'] a")!
        .getAttribute("href"),
    ).toBe(applicationUrl("acme-staffing", connection.applicationId));
    // Nothing is left to fill or mark under it.
    expect(host.querySelector("[data-slot='autofill-actions']")).toBeNull();
    act(() => {
      page
        .querySelector<HTMLButtonElement>("[data-slot='applied-back']")!
        .click();
    });
    expect(
      (element.props as unknown as { onDisconnect: () => void }).onDisconnect,
    ).toHaveBeenCalledTimes(1);
  });

  it("show no success page before the job is applied", () => {
    show({ fillCount: 0 }, { onApply: vi.fn() });
    expect(host.querySelector("[data-slot='applied-page']")).toBeNull();
  });

  it("say so while saving", () => {
    show({ fillCount: 0 }, { onApply: vi.fn(), applying: true });
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Saving…",
    ]);
    expect(atBottom()[0]!.disabled).toBe(true);
  });

  it("leave nothing behind when there's nothing to offer", () => {
    show({ fillCount: 0 });
    expect(
      host.querySelector("[data-slot='autofill-actions']")?.childElementCount,
    ).toBe(0);
  });
});

describe("confirming Mark applied", () => {
  const onApply = vi.fn();
  const dialog = () =>
    host.querySelector<HTMLDialogElement>(
      "dialog[data-slot='autofill-confirm']",
    )!;
  const confirmText = () => dialog().textContent;
  const inDialog = () => [
    ...dialog().querySelectorAll<HTMLButtonElement>("button"),
  ];
  // The dialog's own Mark applied, beside the one that opened it.
  const confirmButton = () =>
    host.querySelector<HTMLButtonElement>(
      "[data-slot='mark-applied-confirm']",
    )!;
  const confirm = () =>
    act(async () => {
      confirmButton().click();
    });

  it("asks first, in a modal dialog that names the job, and marks nothing yet", async () => {
    show({ fillCount: 0 }, { onApply });
    expect(dialog().hasAttribute("open")).toBe(false);
    await click("Mark applied");
    expect(dialog().hasAttribute("open")).toBe(true);
    expect(dialog().getAttribute("aria-labelledby")).toBe(
      "autofill-confirm-title",
    );
    expect(host.querySelector("#autofill-confirm-title")?.textContent).toBe(
      "Mark this job as applied?",
    );
    expect(host.querySelector("#autofill-confirm-job")?.textContent).toBe(
      "Java Developer at Acme · for Priya",
    );
    expect(inDialog().map(({ textContent }) => textContent)).toEqual([
      "Cancel",
      "Mark applied",
    ]);
    expect(inDialog()[1]!.className).toContain("bq-primary");
    expect(document.activeElement).toBe(confirmButton());
    expect(onApply).not.toHaveBeenCalled();
    expect(finalForm).not.toHaveBeenCalled();
  });

  it("sends the form as it stands on Yes", async () => {
    show({ fillCount: 0 }, { onApply });
    await click("Mark applied");
    await confirm();
    expect(finalForm).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(form, "res-2");
  });

  it("shows it's saving while it reads the form", async () => {
    let finish: (found: {
      form: AppliedForm;
      complete: boolean;
    }) => void = () => undefined;
    finalForm.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    show({ fillCount: 0 }, { onApply });
    await click("Mark applied");
    await confirm();
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Saving…",
    ]);
    expect(onApply).not.toHaveBeenCalled();
    await act(async () => {
      finish({ form, complete: true });
    });
    expect(onApply).toHaveBeenCalledWith(form, "res-2");
  });

  it("goes back on Cancel, to the button it came from", async () => {
    show({ fillCount: 0 }, { onApply });
    await click("Mark applied");
    await click("Cancel");
    expect(onApply).not.toHaveBeenCalled();
    expect(atBottom().map(({ textContent }) => textContent)).toEqual([
      "Mark applied",
    ]);
    expect(document.activeElement).toBe(named("Mark applied"));
  });

  it("goes back on Esc, to the button it came from", async () => {
    show({ fillCount: 0 }, { onApply });
    await click("Mark applied");
    await act(async () => {
      confirmButton().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(dialog().hasAttribute("open")).toBe(false);
    expect(confirmText()).toBe("");
    expect(document.activeElement).toBe(named("Mark applied"));
    expect(onApply).not.toHaveBeenCalled();
  });

  it("can mark applied once every required field is filled, or when no form is on show", async () => {
    show(
      {
        fillCount: 0,
        rows: [row("City", true, "Dallas"), row("LinkedIn", false)],
      },
      { onApply },
    );
    expect(host.querySelector("[data-slot='required-left']")).toBeNull();
    await click("Mark applied");
    expect(confirmText()).toBe(
      "Mark this job as applied?Java Developer at Acme · for PriyaCancelMark applied",
    );
    await confirm();
    expect(onApply).toHaveBeenCalledWith(form, "res-2");
    act(() => {
      root?.unmount();
    });
    host.remove();
    show({ fillCount: 0, rows: null }, { onApply });
    expect(named("Mark applied").disabled).toBe(false);
  });

  it("counts a required field the site says is done, though BenchQ can't read it, like a password", () => {
    const password = {
      ...row("Password", true),
      field: {
        label: "Password",
        required: true,
        current: "",
        complete: true,
      } as TabField,
    };
    show({ fillCount: 0, rows: [password] }, { onApply });
    expect(named("Mark applied").disabled).toBe(false);
  });

  it("marks nothing when its last look finds a required field emptied meanwhile", async () => {
    finalForm.mockResolvedValueOnce({ form, complete: false });
    show({ fillCount: 0, rows: [row("City", true, "Dallas")] }, { onApply });
    await click("Mark applied");
    await confirm();
    expect(finalForm).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  describe("around a run", () => {
    const rerender = (state: State) =>
      act(() => {
        vi.mocked(useAutofill).mockReturnValue({
          ...reviewed,
          ...state,
          reviewedFor: state.reviewedFor ?? {
            applicationId: connection.applicationId,
            candidateId: connection.candidateId,
            resumeId: base.id,
          },
        } as unknown as ReturnType<typeof useAutofill>);
        root!.render(
          <AutofillPanel
            connection={connection}
            candidateName="Priya"
            applying={false}
            isApplied={false}
            onApply={onApply}
            onDisconnect={vi.fn()}
            onCloseTab={vi.fn()}
            onSessionExpired={vi.fn()}
            onAccessLost={vi.fn()}
          />,
        );
      });
    const scrolled = vi.fn();
    const scrolledAncestor = vi.fn();

    beforeEach(() => {
      Element.prototype.scrollTo = scrolled;
      Element.prototype.scrollIntoView = scrolledAncestor;
    });
    afterEach(() => {
      delete (Element.prototype as Partial<Element>).scrollTo;
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });

    it("scrolls only the fields list after a run and keeps the collapse button usable", async () => {
      const rows = [row("Email", true, "a@example.test"), row("Phone", true)];
      show({ fillCount: 1, rows }, { onApply });
      expect(atBottom().map(({ textContent }) => textContent)).toEqual([
        "Autofill this page",
        "Mark applied",
      ]);
      rerender({ fillCount: 1, filling: true, rows });
      expect(atBottom().map(({ textContent }) => textContent)).toEqual([
        "Filling…",
      ]);
      expect(scrolled).not.toHaveBeenCalled();
      rerender({
        fillCount: 0,
        rows,
        outcome: { filled: 1, handedBack: 0, stopped: false },
      });
      expect(atBottom().map(({ textContent }) => textContent)).toEqual([
        "Mark applied",
      ]);
      const needed = host.querySelector("[data-slot='review-needed']");
      expect(scrolled).toHaveBeenCalledWith({ behavior: "smooth", top: 0 });
      expect(scrolledAncestor).not.toHaveBeenCalled();
      expect(document.activeElement?.getAttribute("data-slot")).toBe(
        "review-needed-title",
      );
      const list = host.querySelector("#autofill-fields-list")!;
      expect(scrolled.mock.contexts[0]).toBe(list);
      expect(list.className).toContain("overflow-y-auto");
      expect(list.contains(needed)).toBe(true);
      expect(list.previousElementSibling?.getAttribute("data-slot")).toBe(
        "fields-head",
      );
      const fold = host.querySelector<HTMLButtonElement>(
        "[data-slot='fields-fold']",
      )!;
      expect(fold.disabled).toBe(false);
      await act(async () => {
        fold.click();
      });
      expect(fold.getAttribute("aria-expanded")).toBe("false");
      expect((list as HTMLElement).hidden).toBe(true);
    });

    it("scrolls to Autofill complete once a run leaves nothing for the BDE", () => {
      const rows = [row("Email", true, "a@example.test")];
      show({ fillCount: 1, rows }, { onApply });
      rerender({ fillCount: 1, filling: true, rows });
      rerender({
        fillCount: 0,
        rows,
        outcome: { filled: 1, handedBack: 0, stopped: false },
      });
      const done = host.querySelector("[data-slot='autofill-done']");
      expect(scrolled.mock.contexts[0]).toBe(
        done?.closest("#autofill-fields-list"),
      );
      expect(done?.closest("#autofill-fields-list")).not.toBeNull();
    });

    it("scrolls to the note of a run that stopped, when Autofill complete isn't on show", () => {
      const rows = [row("Phone", true)];
      show({ fillCount: 1, rows }, { onApply });
      rerender({ fillCount: 1, filling: true, rows });
      rerender({
        fillCount: 1,
        rows,
        outcome: { filled: 1, handedBack: 1, stopped: true, reason: "access" },
      });
      expect(host.querySelector("[data-slot='autofill-done']")).toBeNull();
      expect(scrolled.mock.contexts[0]).toBe(
        host
          .querySelector("[data-slot='autofill-result']")
          ?.closest("#autofill-fields-list"),
      );
    });
  });
});

describe("Tailor for this job", () => {
  /** The connected job's saved record: `job_id` is the candidate's posting, which tailoring reads. */
  const job = {
    id: "app-1",
    candidate_id: "cand-1",
    status: "saved",
    title: "Java Developer",
    company: "Acme",
    url: null,
    location: null,
    job_id: "posting-1",
  } as Application;
  const twoResumes: Resumes = {
    status: "ready",
    choices: [tailored, base],
    picked: base,
  };
  const tailor = () => host.querySelector("[data-slot='tailor']");

  it("has a view of its own, its button fixed at the foot, says which base it reads, and starts from that base's version 1", async () => {
    show({ fillCount: 1 }, { details: job });
    expect(
      host.querySelector("[data-slot='tailoring-body']")!.contains(tailor()),
    ).toBe(true);
    expect(
      tailor()!.querySelector(
        "[data-slot='tailor-actions'] [data-slot='tailor-start']",
      ),
    ).not.toBeNull();
    // Under the button: which base it rewrites and how long it takes, also the button's tooltip and description.
    expect(
      tailor()!.querySelector("[data-slot='tailor-from']")!.textContent,
    ).toBe("Rewrites Base 1 (Active) to fit this job, about a minute");
    expect(named("Tailor resume for this job").getAttribute("title")).toBe(
      "Rewrites Base 1 (Active) to fit this job",
    );
    await click("Tailor resume for this job");
    expect(tailorStart).toHaveBeenCalledWith("res-1");
    expect(vi.mocked(useTailoring).mock.lastCall?.[0]).toMatchObject({
      firmId: "firm-1",
      candidateId: "cand-1",
      jobId: "posting-1",
    });
  });

  it("says Tailor again once that base has a résumé tailored for this job", () => {
    show({ fillCount: 1 }, { details: job }, twoResumes);
    expect(named("Tailor again")).toBeDefined();
  });

  it("isn't offered before the job's record is confirmed, or for a candidate with no résumé", () => {
    show({ fillCount: 1 }, { details: null });
    expect(tailor()).toBeNull();
    act(() => {
      root?.unmount();
    });
    host.remove();
    show(
      { fillCount: 1 },
      { details: job, applicationStatus: "loading" },
      { status: "loading" },
    );
    expect(tailor()).toBeNull();
    act(() => {
      root?.unmount();
    });
    host.remove();
    show(
      { fillCount: 0 },
      { details: job },
      { status: "ready", choices: [], picked: null },
    );
    expect(tailor()).toBeNull();
  });

  it("shows the step it's on, how far along it is, and its clock while it runs", () => {
    tailoring = {
      status: "running",
      runId: "run-1",
      step: "draft",
      startedAt: Date.now() - 65_000,
    };
    show({ fillCount: 1 }, { details: job });
    expect(tailor()!.querySelector("[role='status']")!.textContent).toBe(
      "Writing the draft…",
    );
    const bar = tailor()!.querySelector("[role='progressbar']")!;
    expect([
      bar.getAttribute("aria-valuenow"),
      bar.getAttribute("aria-valuetext"),
    ]).toEqual(["2", "Step 2 of 6: Writing the draft"]);
    expect(
      tailor()!.querySelector("[data-slot='tailor-clock']")!.textContent,
    ).toMatch(/^1:0\d$/);
    expect(tailor()!.querySelector("[data-slot='tailor-start']")).toBeNull();
  });

  it("names the job while it runs, and fixes the way back to Autofill at the foot: the run carries on", async () => {
    tailoring = {
      status: "running",
      runId: "run-1",
      step: "analyse",
      startedAt: Date.now() - 5_000,
    };
    show({ fillCount: 1 }, { details: job });
    await click("Résumé tailoring");
    expect(
      tailor()!.querySelector("[data-slot='tailor-running'] p")!.textContent,
    ).toContain("for Java Developer at Acme.");
    expect(
      tailor()!.querySelector("[data-slot='tailor-actions']")!.textContent,
    ).toContain("Back to Autofill");
    await click("Back to Autofill");
    expect(
      host
        .querySelector("[data-slot='job-view-autofill']")!
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(tailorDismiss).not.toHaveBeenCalled();
  });

  it("says why the tailoring view waits while the job isn't confirmed in BenchQ yet", () => {
    show({ fillCount: 1 }, { details: job, applicationStatus: "loading" });
    expect(tailor()).toBeNull();
    expect(host.querySelector("[data-slot='tailor-waits']")!.textContent).toBe(
      "Tailoring opens once BenchQ has confirmed this job.",
    );
  });

  it("offers the finished résumé to use, which picks it and so fills the form from it, once it's in the list", async () => {
    tailoring = { status: "completed", resumeId: "res-9" };
    show({ fillCount: 1 }, { details: job }, twoResumes);
    expect(tailor()!.textContent).toContain("Tailored resume ready");
    await click("Use this resume");
    expect(pick).toHaveBeenCalledWith("res-9");
    expect(tailor()!.querySelector("a")!.getAttribute("href")).toContain(
      "/resumes/res-9",
    );
    act(() => {
      root?.unmount();
    });
    host.remove();
    tailoring = { status: "completed", resumeId: "res-new" };
    show({ fillCount: 1 }, { details: job }, twoResumes);
    expect(named("Use this resume").disabled).toBe(true);
    expect(tailor()!.textContent).toContain("Adding it to the list");
  });

  it("says when the list couldn't be read again once it finished, and reads it again on Reload resumes (PR #140 review)", async () => {
    tailoring = { status: "completed", resumeId: "res-new" };
    refreshFailed = true;
    show({ fillCount: 1 }, { details: job }, twoResumes);
    expect(
      tailor()!.querySelector("[data-slot='tailor-reload']")!.textContent,
    ).toContain("Couldn’t reload résumés");
    expect(tailor()!.textContent).not.toContain("Adding it to the list");
    await click("Reload resumes");
    expect(refresh).toHaveBeenCalled();
  });

  it("says when the finished résumé is the one in use", () => {
    tailoring = { status: "completed", resumeId: "res-9" };
    show(
      { fillCount: 1 },
      { details: job },
      { ...twoResumes, picked: tailored },
    );
    expect(tailor()!.textContent).toContain("Tailored resume in use");
    expect(named("Use this resume")).toBeUndefined();
  });

  it("says why it failed, with Try again when that can help", async () => {
    tailoring = {
      status: "failed",
      message: "Tailoring didn't finish. Try again.",
      canRetry: true,
    };
    show({ fillCount: 1 }, { details: job });
    expect(tailor()!.querySelector("[role='alert']")!.textContent).toContain(
      "Tailoring didn't finish.",
    );
    await click("Try again");
    expect(tailorStart).toHaveBeenCalledWith("res-1");
    await click("Close");
    expect(tailorDismiss).toHaveBeenCalled();
  });
});

describe("what the panel shows first", () => {
  const body = () => host.querySelector("[data-slot='autofill-body']")!;

  it("shows no step list: the fixed actions say what's next, and the résumé sits over the fields", () => {
    show({ fillCount: 2, rows: [row("Email", true)] });
    expect(host.querySelector("[data-slot='next-steps']")).toBeNull();
    expect(
      body().querySelector(
        "[data-slot='autofill-cta'] [data-slot='autofill-run']",
      ),
    ).not.toBeNull();
    expect(
      host.querySelector(
        "[data-slot='autofill-actions'] [data-slot='autofill-run']",
      ),
    ).toBeNull();
    expect(
      host.querySelector(
        "[data-slot='autofill-body'] [data-slot='resume-picker']",
      ),
    ).not.toBeNull();
  });

  it("shows the job, then Autofill and the résumé, then the fields, which alone scroll, with the actions under them", () => {
    show({ fillCount: 2, rows: [row("Email", true)] }, { onApply: vi.fn() });
    expect(
      [...body().children].map((child) => child.getAttribute("data-slot")),
    ).toEqual(["job-card", "autofill-stage"]);
    // Before a run the main action sits with the pickers, right under the job.
    expect(
      body().querySelector(
        "[data-slot='autofill-pickers'] > [data-slot='autofill-cta']",
      ),
    ).not.toBeNull();
    const stage = body().querySelector("[data-slot='autofill-stage']")!;
    expect(
      [...stage.children].map((child) => child.getAttribute("data-slot")),
    ).toEqual(["autofill-pickers", "autofill-fields"]);
    expect(
      stage.querySelector(
        "[data-slot='autofill-pickers'] [data-slot='resume-picker']",
      ),
    ).not.toBeNull();
    // Before a run, only how many fields it fills: the fields themselves show once the form is filled.
    expect(
      host.querySelector("[data-slot='autofill-ready']")!.textContent,
    ).toBe("Ready to fill 2 fields.");
    expect(host.querySelector("[data-slot='review']")).toBeNull();
    expect(host.querySelector("[data-slot='form-progress']")).toBeNull();
    expect(
      host.querySelector(
        "[data-slot='autofill-fields'] [data-slot='autofill-actions']",
      ),
    ).toBeNull();
  });

  it("switches between Autofill and Résumé tailoring with the arrow keys, as tabs, and keeps the form's actions to Autofill", async () => {
    show({ fillCount: 2, rows: [row("Email", true)] }, { onApply: vi.fn() });
    const tab = (id: string) =>
      host.querySelector<HTMLButtonElement>(`[data-slot='job-view-${id}']`)!;
    expect([
      tab("autofill").getAttribute("aria-selected"),
      tab("autofill").tabIndex,
      tab("tailoring").tabIndex,
    ]).toEqual(["true", 0, -1]);
    await act(async () => {
      tab("autofill").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(tab("tailoring").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("tailoring"));
    expect([
      (body() as HTMLElement).hidden,
      host.querySelector<HTMLElement>("[data-slot='tailoring-body']")!.hidden,
    ]).toEqual([true, false]);
    expect(
      host.querySelector<HTMLElement>("[data-slot='autofill-actions']")!.hidden,
    ).toBe(true);
    await act(async () => {
      tab("tailoring").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    expect([
      tab("autofill").getAttribute("aria-selected"),
      (body() as HTMLElement).hidden,
    ]).toEqual(["true", false]);
  });

  it("asks for a site's permission alone, Mark applied kept, and shows the rest once it's given", () => {
    show(
      {
        fillCount: 0,
        rows: null,
        needsAccess: {
          origins: ["https://jobs.acme.test/*"],
          host: "jobs.acme.test",
        },
      },
      { onApply: vi.fn() },
    );
    expect(
      host.querySelector(
        "[data-slot='autofill-body'] [data-slot='resume-picker']",
      ),
    ).toBeNull();
    expect(body().querySelector("[data-slot='next-steps']")).toBeNull();
    expect(body().querySelector("[data-slot='autofill-run']")).toBeNull();
    expect(body().textContent).toContain("jobs.acme.test");
    expect(named("Mark applied")).toBeDefined();
    act(() => {
      root?.unmount();
    });
    host.remove();
    show({ fillCount: 2, rows: [row("Email", true)] }, { onApply: vi.fn() });
    expect(
      host.querySelector(
        "[data-slot='autofill-body'] [data-slot='resume-picker']",
      ),
    ).not.toBeNull();
  });

  it("closes the job's tab from the job card's Disconnect (2026-12-08)", () => {
    const onCloseTab = vi.fn();
    const onDisconnect = vi.fn();
    show({ fillCount: 2, rows: [row("Email", true)] }, { onApply: vi.fn() });
    element = cloneElement(element, { onCloseTab, onDisconnect } as never);
    act(() => {
      root!.render(element);
    });
    act(() => {
      host
        .querySelector<HTMLButtonElement>("[aria-label='Disconnect this tab from the job']")!
        .click();
    });
    expect(onCloseTab).toHaveBeenCalledTimes(1);
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it("says an expired job is over, then closes its tab two seconds later (2026-12-08)", () => {
    vi.useFakeTimers();
    try {
      const onCloseTab = vi.fn();
      show({ isExpired: true, rows: [] }, { onApply: vi.fn() });
      element = cloneElement(element, { onCloseTab } as never);
      act(() => {
        root!.render(element);
      });
      expect(
        body().querySelector("[data-slot='job-expired']")!.textContent,
      ).toContain("This job has expired.");
      act(() => {
        vi.advanceTimersByTime(1999);
      });
      expect(onCloseTab).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onCloseTab).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks to disconnect when the tab moved on to another job on the job's site, and shows nothing else until answered", async () => {
    const onDisconnect = vi.fn();
    show(
      { fillCount: 2, rows: [row("Email", true)] },
      { onApply: vi.fn(), tabUrl: "https://jobs.acme.test/jobs/98765" },
    );
    element = cloneElement(element, { onDisconnect } as never);
    act(() => {
      root!.render(element);
    });
    expect(
      body().querySelector("[data-slot='moved-away']")!.textContent,
    ).toContain("This tab now shows another job.");
    expect(
      host.querySelector(
        "[data-slot='autofill-body'] [data-slot='resume-picker']",
      ),
    ).toBeNull();
    expect(named("Mark applied")).toBeUndefined();
    // The notice's own Disconnect: the job card's closes the tab instead (2026-12-08).
    act(() => {
      body().querySelector<HTMLButtonElement>("[data-slot='moved-away'] button")!.click();
    });
    expect(onDisconnect).toHaveBeenCalled();
    await click("Keep it connected");
    expect(body().querySelector("[data-slot='moved-away']")).toBeNull();
    expect(
      host.querySelector(
        "[data-slot='autofill-body'] [data-slot='resume-picker']",
      ),
    ).not.toBeNull();
  });

  it("never asks on the job's own page, its application, or another site (an ATS the job sends the BDE to)", () => {
    for (const tabUrl of [
      "https://jobs.acme.test/1",
      "https://jobs.acme.test/1/apply",
      "https://boards.greenhouse.io/acme/jobs/555",
    ]) {
      show({ fillCount: 2, rows: [row("Email", true)] }, { tabUrl });
      expect(
        body().querySelector("[data-slot='moved-away']"),
        tabUrl,
      ).toBeNull();
      act(() => {
        root?.unmount();
      });
      host.remove();
    }
    show({ fillCount: 2, rows: [row("Email", true)] });
  });
});

describe("fills while the panel asks about another job (PR #140, second review)", () => {
  it("are held, automatic ones included, until the BDE keeps the tab", async () => {
    show(
      { fillCount: 2, rows: [row("Email", true)] },
      { tabUrl: "https://jobs.acme.test/jobs/98765" },
    );
    expect(vi.mocked(useAutofill).mock.lastCall?.[0].isHeld).toBe(true);
    await click("Keep it connected");
    expect(vi.mocked(useAutofill).mock.lastCall?.[0].isHeld).toBe(false);
  });
});
