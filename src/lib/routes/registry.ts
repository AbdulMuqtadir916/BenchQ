import {
  Activity,
  Bell,
  Briefcase,
  Building2,
  Coins,
  FileText,
  KeyRound,
  Layers,
  LayoutDashboard,
  ShieldCheck,
  Sparkles,
  Mail,
  ScrollText,
  Send,
  Settings,
  SlidersHorizontal,
  SwatchBook,
  UserCog,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { FirmRole } from "@/lib/schemas/enums";
import type { Principal } from "@/lib/schemas/tenancy";

/**
 * The single list of routes and who may open them (docs/07-ROUTES-AND-RBAC.md §2).
 * Sidebar, command palette, `g` shortcuts, page titles and the route guard all
 * read from here. Adding a page means adding it here — registry.test.ts fails otherwise.
 */

/**
 * `team` (07 Q47): a MANAGER opens the page and sees their team's records only — the candidates they manage and their
 * BDEs' work; a record outside it renders as not-found.
 */
export type Access = "full" | "team" | "assigned" | "own" | "read" | "none";
export type RoleAccess = Record<FirmRole, Access>;

/**
 * docs/07 §5. `firm` routes live under `/[firm]/…` and render only inside the firm layout (§2.5);
 * `platform` routes live under `/admin` and render only inside the admin layout (PLATFORM_ADMIN only).
 */
export type Area = "public" | "firm" | "platform" | "dev";

/**
 * Who may open a route (docs/07 §5). Firm routes give each firm role an access level; a platform
 * admin reaches them only inside a read-only support view, with `support` (derived when absent: see
 * `supportAccess`). Platform routes are PLATFORM_ADMIN only. Public routes are open to everyone.
 */
export type RouteAccess = { kind: "public" } | { kind: "firm"; roles: RoleAccess; support?: Access } | { kind: "platform" };

export interface RouteDef {
  id: string;
  /** Same syntax as the app folder, route groups removed: "/[firm]/candidates/[id]". */
  path: string;
  title: string;
  area: Area;
  shell: "auth" | "app" | "studio" | "focus" | "admin";
  access: RouteAccess;
  /** What a role with "none" sees. Default: the Forbidden screen in place. */
  onDenied?: "forbidden" | "landing";
  nav?: { section: "workspace" | "preferences" | "settings" | "notifications" | "admin"; order: number; icon?: LucideIcon; /** The sidebar's name, when it isn't `title`. */ label?: string };
  /** Second key of a `g` shortcut, e.g. "c" for `g c`. */
  shortcut?: string;
  palette?: boolean;
  devOnly?: boolean;
}

export const ROLES: readonly FirmRole[] = FirmRole.options;

const everyone = (access: Access): RoleAccess => ({ OWNER: access, MANAGER: access, BDE: access, VIEWER: access });
const roles = (OWNER: Access, MANAGER: Access, BDE: Access, VIEWER: Access): RoleAccess => ({ OWNER, MANAGER, BDE, VIEWER });
const PUBLIC: RouteAccess = { kind: "public" };
const PLATFORM: RouteAccess = { kind: "platform" };
/** A firm route. `support` only where §2.2 overrides the derived Support column (acting and personal routes). */
const firm = (byRole: RoleAccess, support?: Access): RouteAccess => (support === undefined ? { kind: "firm", roles: byRole } : { kind: "firm", roles: byRole, support });

const ROUTE_DEFS = [
  // Auth and onboarding
  { id: "root", path: "/", title: "BenchQ", area: "public", shell: "auth", access: PUBLIC },
  { id: "sign-in", path: "/sign-in", title: "Sign in", area: "public", shell: "auth", access: PUBLIC },
  { id: "forgot-password", path: "/forgot-password", title: "Forgot password", area: "public", shell: "auth", access: PUBLIC },
  { id: "reset-password", path: "/reset-password", title: "Reset password", area: "public", shell: "auth", access: PUBLIC },
  { id: "invite", path: "/invite/[token]", title: "Accept invite", area: "public", shell: "auth", access: PUBLIC },
  // BenchQ Autofill Apply's privacy policy: public, because the Chrome Web Store listing links to it (docs/extension-store.md §4).
  { id: "privacy", path: "/privacy", title: "Privacy policy", area: "public", shell: "auth", access: PUBLIC },
  { id: "welcome", path: "/[firm]/welcome", title: "Welcome", area: "firm", shell: "auth", access: firm(roles("full", "none", "none", "none"), "none"), onDenied: "landing" },

  // Workspace
  { id: "dashboard", path: "/[firm]/dashboard", title: "Dashboard", area: "firm", shell: "app", access: firm(roles("full", "full", "full", "read")), nav: { section: "workspace", order: 1, icon: LayoutDashboard }, shortcut: "d", palette: true },
  // docs/07 Q60: the owner's managers, with their teams' numbers; a manager opens at their level of the dashboard.
  { id: "managers", path: "/[firm]/managers", title: "Managers", area: "firm", shell: "app", access: firm(roles("full", "none", "none", "none")), nav: { section: "workspace", order: 2, icon: UserCog }, shortcut: "m", palette: true },
  // A manager's BDEs: the team, with its numbers; each opens that BDE on the dashboard.
  { id: "bdes", path: "/[firm]/bdes", title: "BDEs", area: "firm", shell: "app", access: firm(roles("none", "team", "none", "none")), nav: { section: "workspace", order: 2, icon: UserRound }, shortcut: "b", palette: true },
  { id: "candidates", path: "/[firm]/candidates", title: "Candidates", area: "firm", shell: "app", access: firm(roles("full", "team", "assigned", "read")), nav: { section: "workspace", order: 3, icon: Users }, shortcut: "c", palette: true },
  { id: "candidates.new", path: "/[firm]/candidates/new", title: "New candidate", area: "firm", shell: "studio", access: firm(roles("full", "full", "none", "none"), "none") },
  { id: "candidates.detail", path: "/[firm]/candidates/[id]", title: "Candidate", area: "firm", shell: "app", access: firm(roles("full", "team", "assigned", "read")) },
  { id: "jobs", path: "/[firm]/jobs", title: "Jobs", area: "firm", shell: "app", access: firm(roles("full", "full", "full", "read")), nav: { section: "workspace", order: 4, icon: Briefcase }, shortcut: "j", palette: true },
  { id: "jobs.capture", path: "/[firm]/jobs/capture", title: "Capture job", area: "firm", shell: "app", access: firm(roles("none", "none", "full", "none"), "none") },
  { id: "jobs.detail", path: "/[firm]/jobs/[id]", title: "Job", area: "firm", shell: "app", access: firm(roles("full", "full", "full", "read")) },
  { id: "applications", path: "/[firm]/applications", title: "Applications", area: "firm", shell: "app", access: firm(roles("full", "team", "own", "read")), nav: { section: "workspace", order: 5, icon: Send }, shortcut: "a", palette: true },
  { id: "applications.detail", path: "/[firm]/applications/[id]", title: "Application", area: "firm", shell: "app", access: firm(roles("full", "team", "own", "read")) },
  { id: "resumes", path: "/[firm]/resumes", title: "Resume Builder", area: "firm", shell: "app", access: firm(roles("full", "team", "assigned", "read")), nav: { section: "workspace", order: 6, icon: FileText }, palette: true },
  { id: "resumes.studio", path: "/[firm]/resumes/[id]", title: "Resume", area: "firm", shell: "studio", access: firm(roles("full", "team", "assigned", "read")) },
  // One version's Autofill screen (07 Q6, Q13): the studio's access; editing follows canChangeResume, as saving does.
  { id: "resumes.autofill", path: "/[firm]/resumes/[id]/autofill", title: "Autofill answers", area: "firm", shell: "studio", access: firm(roles("full", "team", "assigned", "read")) },
  { id: "outreach", path: "/[firm]/outreach", title: "Outreach", area: "firm", shell: "app", access: firm(roles("full", "team", "own", "read")), nav: { section: "workspace", order: 7, icon: Mail }, palette: true },
  { id: "ledger", path: "/[firm]/ledger", title: "Activity logs", area: "firm", shell: "app", access: firm(roles("full", "team", "own", "read")), nav: { section: "workspace", order: 8, icon: ScrollText, label: "Activity" }, palette: true },
  { id: "focus", path: "/[firm]/focus", title: "Focus mode", area: "firm", shell: "focus", palette: true, access: firm(roles("none", "none", "full", "none"), "none") }, // BDE only (Zuhair 2026-11-12, replaces Q3)

  // Preferences
  // Super Admin only, and only when NEXT_PUBLIC_SHOW_DEV_ROUTES=true (devOnly): in the admin sidebar's Preferences.
  { id: "design-system", path: "/dev/design-system", title: "Design system", area: "dev", shell: "app", access: PLATFORM, nav: { section: "preferences", order: 0, icon: SwatchBook }, devOnly: true },
  { id: "settings", path: "/[firm]/settings", title: "Settings", area: "firm", shell: "app", access: firm(everyone("full")), nav: { section: "preferences", order: 2, icon: Settings }, palette: true },
  { id: "settings.firm", path: "/[firm]/settings/firm", title: "Firm", area: "firm", shell: "app", access: firm(roles("full", "none", "none", "none")), nav: { section: "settings", order: 1, icon: Building2 }, palette: true },
  // docs/07 Q15, Q47: OWNER manages the team; a MANAGER opens the page read-only and sees their own team (`team`), plus
  // assigning candidates to BDEs. The per-control rules are in can() (member.*, candidate.assign, team.view).
  { id: "settings.team", path: "/[firm]/settings/team", title: "Team", area: "firm", shell: "app", access: firm(roles("full", "team", "none", "none")), nav: { section: "settings", order: 2, icon: Users }, palette: true },
  { id: "settings.templates", path: "/[firm]/settings/templates", title: "Templates", area: "firm", shell: "app", access: firm(roles("full", "full", "none", "none")), nav: { section: "settings", order: 3, icon: FileText }, palette: true },
  { id: "settings.preferences", path: "/[firm]/settings/preferences", title: "Preferences", area: "firm", shell: "app", access: firm(everyone("full"), "none"), nav: { section: "settings", order: 4, icon: SlidersHorizontal }, palette: true },
  { id: "notifications", path: "/[firm]/notifications", title: "Notifications", area: "firm", shell: "app", access: firm(everyone("full"), "none"), nav: { section: "preferences", order: 3, icon: Bell }, palette: true },
  // The inboxes in Notifications' own sidebar (07 Q54; notifications-shell.tsx). Only Requests for now.
  { id: "notifications.requests", path: "/[firm]/notifications/requests", title: "Requests", area: "firm", shell: "app", access: firm(everyone("full"), "none"), nav: { section: "notifications", order: 1, icon: KeyRound }, palette: true },

  // Platform tier (docs/07 §2.3): PLATFORM_ADMIN only; everyone else gets not-found from the admin layout.
  // `g` keys here are the admin map (docs/04 §14.1): they apply only in the admin shell, so `g a`
  // can mean Applications in the firm area (shortcutsFor takes the area).
  { id: "admin", path: "/admin", title: "Overview", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 1, icon: ShieldCheck }, shortcut: "o", palette: true },
  { id: "admin.firms", path: "/admin/firms", title: "Firms", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 2, icon: Building2 }, shortcut: "f", palette: true },
  { id: "admin.firms.new", path: "/admin/firms/new", title: "New firm", area: "platform", shell: "admin", access: PLATFORM },
  { id: "admin.firms.detail", path: "/admin/firms/[firmId]", title: "Firm", area: "platform", shell: "admin", access: PLATFORM },
  { id: "admin.firms.detail.users", path: "/admin/firms/[firmId]/users", title: "Firm users", area: "platform", shell: "admin", access: PLATFORM },
  { id: "admin.firms.detail.plan", path: "/admin/firms/[firmId]/plan", title: "Firm plan", area: "platform", shell: "admin", access: PLATFORM },
  { id: "admin.firms.detail.activity", path: "/admin/firms/[firmId]/activity", title: "Firm activity", area: "platform", shell: "admin", access: PLATFORM },
  { id: "admin.plans", path: "/admin/plans", title: "Plans", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 3, icon: Layers }, shortcut: "p", palette: true },
  { id: "admin.audit", path: "/admin/audit", title: "Activity logs", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 4, icon: ScrollText, label: "Activity" }, shortcut: "a", palette: true },
  { id: "admin.system", path: "/admin/system", title: "System", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 5, icon: Activity }, shortcut: "s", palette: true },
  { id: "admin.team", path: "/admin/team", title: "Team", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 6, icon: Users }, shortcut: "t", palette: true },
  { id: "admin.aiPresets", path: "/admin/ai-presets", title: "AI presets", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 7, icon: Sparkles }, shortcut: "i", palette: true },
  { id: "admin.usage", path: "/admin/usage", title: "Usage", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "admin", order: 8, icon: Coins }, shortcut: "u", palette: true },
  { id: "admin.notifications", path: "/admin/notifications", title: "Notifications", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "preferences", order: 1, icon: Bell }, palette: true },
  { id: "admin.notifications.requests", path: "/admin/notifications/requests", title: "Requests", area: "platform", shell: "admin", access: PLATFORM, nav: { section: "notifications", order: 1, icon: KeyRound }, palette: true },
] as const satisfies readonly RouteDef[];

/** Every registered route id. A mistyped id fails the typecheck instead of failing at render time. */
export type RouteId = (typeof ROUTE_DEFS)[number]["id"];

export const ROUTES: readonly RouteDef[] = ROUTE_DEFS;

const BY_ID = new Map<string, RouteDef>(ROUTES.map((route) => [route.id, route]));

export function routeById(id: string): RouteDef {
  const route = BY_ID.get(id);
  if (!route) throw new Error(`Unknown route id: ${id}`);
  return route;
}

export type RouteParams = Record<string, string | number>;
export type RouteQuery = Record<string, string | number | undefined>;

/**
 * The URL for a route id (or a route from the registry): `[param]` segments are filled from `params`, `query` is appended
 * (undefined values are skipped). The only place a path string is turned into a link.
 * Throws if a param is missing, `firm` included: components use `useHref()`, which fills the firm from
 * the URL's firm (docs/07 §5).
 */
export function hrefFor(target: RouteId | RouteDef, params: RouteParams = {}, query?: RouteQuery): string {
  const route = typeof target === "string" ? routeById(target) : target;
  const path = route.path.replace(/\[([^\]]+)\]/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`hrefFor("${route.id}") is missing the "${name}" param`);
    return encodeURIComponent(String(value));
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) search.set(key, String(value));
  }
  const queryString = search.toString();
  return queryString ? `${path}?${queryString}` : path;
}

/** Dev-only routes exist only when NEXT_PUBLIC_SHOW_DEV_ROUTES=true, in `pnpm dev` and in a build alike. */
export function devRoutesEnabled(): boolean {
  return process.env.NEXT_PUBLIC_SHOW_DEV_ROUTES === "true";
}

const segments = (path: string) => path.split("/").filter(Boolean);
const isDynamic = (segment: string) => segment.startsWith("[") && segment.endsWith("]");

/** The route a pathname belongs to. Static segments beat dynamic ones: /candidates/new is not /candidates/[id]. */
export function matchRoute(pathname: string): RouteDef | null {
  const actual = segments(pathname.split(/[?#]/)[0] ?? "");
  let best: RouteDef | null = null;
  let bestDynamic = Infinity;
  for (const route of ROUTES) {
    const pattern = segments(route.path);
    if (pattern.length !== actual.length) continue;
    if (!pattern.every((segment, i) => isDynamic(segment) || segment === actual[i])) continue;
    const dynamic = pattern.filter(isDynamic).length;
    if (dynamic < bestDynamic) {
      best = route;
      bestDynamic = dynamic;
    }
  }
  return best;
}

/**
 * A platform admin's access to a firm route inside a read-only support view (docs/07 §2.2 "Support"):
 * `read` wherever OWNER has access, except where the route sets `support` (acting and personal routes
 * are `none`). Every action stays hidden whatever this says (§4; `can()` in Phase C).
 */
export function supportAccess(route: RouteDef): Access {
  if (route.access.kind !== "firm") return "none";
  if (route.access.support !== undefined) return route.access.support;
  return route.access.roles.OWNER === "none" ? "none" : "read";
}

export function accessFor(route: RouteDef, principal: Principal): Access {
  const access = route.access;
  switch (access.kind) {
    case "public":
      return "full";
    case "platform":
      return principal.kind === "platform" ? "full" : "none";
    case "firm":
      if (principal.kind === "firm") return access.roles[principal.role];
      return principal.support ? supportAccess(route) : "none";
  }
}

/**
 * The route a pathname belongs to and the principal's access to it. Fails closed: a path that matches
 * no registry entry is `none`, so nothing renders for it until it is registered (docs/07 A2.6).
 */
export function accessForPath(pathname: string, principal: Principal): { route: RouteDef | null; access: Access } {
  const route = matchRoute(pathname);
  return { route, access: route ? accessFor(route, principal) : "none" };
}

/**
 * Is `routeId` the page at `pathname`, or an ancestor of it? Matches on route ids, never on raw
 * paths, so it keeps working when paths gain `[firm]` (docs/07 Phase T). A dotted id is a child of
 * the id before its last dot: `candidates.detail` is under `candidates`, `settings.team` under
 * `settings` (registry.test.ts enforces that every dotted id has a registered parent).
 */
export function isRouteActive(routeId: RouteId, pathname: string): boolean {
  const current = matchRoute(pathname);
  if (!current) return false;
  return current.id === routeId || current.id.startsWith(`${routeId}.`);
}

/**
 * Which of `routes` (a nav list) is the current page's: the most specific one that `isRouteActive`.
 * The admin Overview is `admin`, the parent of every admin route, so it must not light up on /admin/firms.
 */
export function activeNavId(routes: readonly RouteDef[], pathname: string): string | null {
  let best: string | null = null;
  for (const route of routes) {
    if (isRouteActive(route.id as RouteId, pathname) && (best === null || route.id.length > best.length)) best = route.id;
  }
  return best;
}

export function canOpen(route: RouteDef, principal: Principal): boolean {
  if (route.devOnly && !devRoutesEnabled()) return false;
  return accessFor(route, principal) !== "none";
}

export function navFor(principal: Principal, section: NonNullable<RouteDef["nav"]>["section"]): RouteDef[] {
  return ROUTES.filter((route) => route.nav?.section === section && canOpen(route, principal)).sort(
    (a, b) => (a.nav?.order ?? 0) - (b.nav?.order ?? 0),
  );
}

/**
 * The ⌘K navigation where the principal is (docs/04 §14.1): firm routes in the firm area (a support view
 * included: only routes it can open, read-only), admin routes in the admin shell — never both.
 */
export function paletteRoutesFor(principal: Principal, area: "firm" | "platform"): RouteDef[] {
  return ROUTES.filter((route) => route.palette && route.area === area && canOpen(route, principal));
}

/**
 * The `g` shortcuts where the principal is: the firm map in the firm area (a support view included),
 * the admin map in the admin shell (docs/04 §14.1). Keys are unique within an area.
 */
export function shortcutsFor(principal: Principal, area: "firm" | "platform"): { key: string; route: RouteDef }[] {
  return ROUTES.filter((route) => route.shortcut && route.area === area && canOpen(route, principal)).map((route) => ({ key: route.shortcut!, route }));
}

/**
 * Where a principal lands (docs/07 §2.1, T7). A platform admin: the admin overview. A firm user: an
 * OWNER's first run opens the welcome page, everyone else the dashboard (or, failing that, their
 * preferences); fill `[firm]` with the user's own firm. "First run" = never active (`lastActiveAt`
 * null), true right after an OWNER accepts the firm's invite.
 */
export function landingFor(principal: Principal, options: { isFirstRun?: boolean } = {}): RouteId {
  if (principal.kind === "platform") return "admin";
  if (options.isFirstRun && canOpen(routeById("welcome"), principal)) return "welcome";
  return canOpen(routeById("dashboard"), principal) ? "dashboard" : "settings.preferences";
}
