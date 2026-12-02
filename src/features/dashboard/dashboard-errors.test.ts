import { createElement, type ComponentProps, type ComponentType } from "react";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// renderToString reads a zustand store through its server snapshot, the store's *initial* state
// (signed out: in the app the gates wait for the client). The BDE dashboard needs the signed-in principal,
// so in this server render it reads the live store instead. Everything else is real.
// The owner's dashboard keeps its tab and level in the URL; a server render has no app router, so it gets a still one.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/hyderabad-tech-staffing/dashboard",
}));
vi.mock("@/lib/stores/session-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stores/session-store")>();
  return { ...actual, useSignedInUser: () => actual.useSession.getState().user!, useSignedInPrincipal: () => actual.useSession.getState().principal! };
});
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { FirmProvider } from "@/lib/tenancy/firm-context";
import { firms } from "@/mocks/team";
import { fixtureCandidates as allCandidates } from "@/test/fixtures/candidates";
import { setStubJobs, stubBackendReads, stubJob } from "@/mocks/fixture-backend";
import { signInAs, signOutForTest } from "@/mocks/sign-in-as";
import { useSession } from "@/lib/stores/session-store";
import { OwnerDashboard } from "./owner-dashboard";
import { ManagerDashboard } from "./manager-dashboard";
import { BdeDashboard } from "./bde-dashboard";

/**
 * docs/04 §13 on the four dashboards: a card group whose data failed shows an error with Retry,
 * never a number; only when every query fails does the page show one page-level error. Rendered on
 * the real hooks and the mock backend; failures come from the dev fault switch.
 */

type Resource = "candidates" | "applications" | "team" | "memberInvites" | "jobs";
/** `as`: the seeded account the dashboard is rendered for (the OWNER one reads invites, which needs `team.view`). */
type Dashboard = { name: string; as: string; component: ComponentType; queries: Resource[]; groups: Record<string, { reads: Resource[]; labels: string[] }>; seed?: () => Promise<unknown> };

const floorGroups = {
  throughput: { reads: ["candidates", "applications", "team"] as Resource[], labels: ["Applied today", "Active BDEs", "Candidates on bench"] },
  performance: { reads: ["team", "candidates", "applications"] as Resource[], labels: ["Interviews"] },
  pipeline: { reads: ["applications"] as Resource[], labels: [] },
  risk: { reads: ["candidates", "applications"] as Resource[], labels: [] },
  needsBde: { reads: ["candidates", "team"] as Resource[], labels: [] }, // the "Needs a BDE" card (onboarding 05 §5)
};

const DASHBOARDS: Dashboard[] = [
  { name: "OWNER", as: "user_imran", component: OwnerDashboard, queries: ["candidates", "applications", "team", "memberInvites"], groups: { rollups: { reads: ["applications", "candidates", "team", "memberInvites"], labels: ["Time to offer", "BDE seats used", "Assigned candidates"] }, ...floorGroups } },
  { name: "VIEWER", as: "user_adnan", component: () => createElement(ManagerDashboard, { role: "VIEWER" }), queries: ["candidates", "applications", "team"], groups: floorGroups },
  { name: "BDE", as: "user_adnan", component: BdeDashboard, queries: ["candidates", "applications", "jobs"], groups: {
    numbers: { reads: ["candidates", "applications"], labels: ["Candidates", "Responses"] },
    attention: { reads: ["candidates", "applications"], labels: ["stuck in one status"] }, // "Needs attention": stuck applications
    mine: { reads: ["candidates", "applications"], labels: ["apps</span>"] }, // per-candidate app counts in the list body
    queue: { reads: ["candidates", "applications", "jobs"], labels: ["Tailor resume"] }, // the queue rows' action
    newAssignments: { reads: ["candidates"], labels: ["No new candidates this week."] }, // its empty state: no ASSIGN entries on mocks (05 §7)
  },
  // A job is a candidate's (docs/02 §6.z), and jobs are only the backend's: each of the BDE's candidates has one.
  seed: async () => setStubJobs(allCandidates.filter((c) => c.firmId === "firm_hts" && c.bdeId === "user_adnan").map((c, n) => stubJob("firm_hts", c.id, n, c.primaryRole ?? "Developer"))) },
];

const ERROR = "Something didn’t load";
const fault = globalThis as { __BENCHQ_MOCK_FAIL__?: string[] };

/** Render, let every query the dashboard created settle (some failing), render again. */
async function render(component: ComponentType, failing: Resource[]): Promise<string> {
  // retryOnMount off: a fresh render would otherwise report a failed query as loading again (it retries on mount).
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } });
  const tree = () => renderToString(createElement(QueryClientProvider, { client }, createElement(FirmProvider, { firm: firms.find((firm) => firm.id === "firm_hts")! } as ComponentProps<typeof FirmProvider>, createElement(component))));
  tree(); // creates the queries the dashboard reads
  fault.__BENCHQ_MOCK_FAIL__ = failing.map((resource) => `${resource}.list`);
  // A query that waits for another (the BDE's queue reads its candidate's jobs once the candidates are in) is created
  // by a later render: settle what's new, render, until nothing new appears.
  for (let pass = 0; pass < 3; pass++) {
    // A disabled query (`enabled: false`, e.g. no candidate yet) is never fetched by the app, so it isn't here either.
    const fresh = client.getQueryCache().getAll().filter((query) => (query.options as { enabled?: unknown }).enabled !== false
      && query.state.dataUpdatedAt === 0 && query.state.errorUpdatedAt === 0);
    if (fresh.length === 0) break;
    await Promise.all(fresh.map((query) => query.fetch().catch(() => undefined)));
    tree();
  }
  fault.__BENCHQ_MOCK_FAIL__ = [];
  return tree();
}
const count = (html: string, text: string) => html.split(text).length - 1;

afterEach(() => {
  fault.__BENCHQ_MOCK_FAIL__ = [];
});

describe.each(DASHBOARDS)("$name dashboard (docs/04 §13)", { timeout: 20_000 }, ({ as, component, queries, groups, seed }) => {
  // Signed in as a member of firm A, in the mock backend (it checks membership, T8) and in the client
  // store (the BDE dashboard reads the signed-in user), as the app is after /sign-in.
  beforeAll(async () => {
    stubBackendReads();
    useSession.getState().setSession(await signInAs(as));
    await seed?.();
  });
  afterAll(() => {
    vi.restoreAllMocks();
    useSession.getState().reset();
    signOutForTest();
  });

  it("renders every group, with no error, when the data loads", async () => {
    const html = await render(component, []);
    expect(count(html, ERROR)).toBe(0);
    for (const group of Object.values(groups)) for (const label of group.labels) expect(html, label).toContain(label);
  });

  it.each(queries)("one failing query (%s): exactly the groups that read it show an error with Retry, and none of their numbers", async (failing) => {
    const html = await render(component, [failing]);
    const hit = Object.entries(groups).filter(([, group]) => group.reads.includes(failing));
    expect(count(html, ERROR)).toBe(hit.length);
    expect(count(html, ">Retry<")).toBe(hit.length);
    for (const [, group] of hit) for (const label of group.labels) expect(html, label).not.toContain(label);
    for (const [, group] of Object.entries(groups).filter(([, g]) => !g.reads.includes(failing))) for (const label of group.labels) expect(html, label).toContain(label);
  });

  it("reads jobs only for one candidate, never every candidate's (Zuhair 2026-11-12)", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const tree = () => renderToString(createElement(QueryClientProvider, { client }, createElement(FirmProvider, { firm: firms.find((firm) => firm.id === "firm_hts")! } as ComponentProps<typeof FirmProvider>, createElement(component))));
    tree();
    for (let pass = 0; pass < 3; pass++) {
      const fresh = client.getQueryCache().getAll().filter((query) => (query.options as { enabled?: unknown }).enabled !== false && query.state.dataUpdatedAt === 0);
      if (fresh.length === 0) break;
      await Promise.all(fresh.map((query) => query.fetch().catch(() => undefined)));
      tree();
    }
    const jobLists = client.getQueryCache().getAll().filter((query) => query.queryKey[1] === "jobs" && query.queryKey[2] === "list" && query.state.dataUpdatedAt > 0);
    for (const query of jobLists) expect((query.queryKey[3] as { candidateId?: string }).candidateId).toBeTruthy();
    if (queries.includes("jobs")) expect(jobLists.length).toBeGreaterThan(0);
  });

  it("every query failing: one page-level error, no cards", async () => {
    const html = await render(component, queries);
    expect(count(html, ERROR)).toBe(1);
    expect(count(html, ">Retry<")).toBe(1);
    for (const group of Object.values(groups)) for (const label of group.labels) expect(html, label).not.toContain(label);
  });
});
