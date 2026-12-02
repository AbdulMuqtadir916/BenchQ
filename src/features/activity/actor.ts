import { ROLE_LABEL } from "@/lib/auth/roles";
import type { LedgerEntry } from "@/lib/schemas/analytics";

type ActorFields = Pick<LedgerEntry, "actorType" | "actorName" | "actorRole" | "onBehalfOfName" | "attemptCount">;

/** How the backend marks an AI agent's work started in the extension: "AI agent (Adnan Shaikh, Extension)". */
const EXTENSION_AGENT = ", Extension)";

/**
 * A person's row is their name and role ("Adnan Shaikh (Extension)" when sent from the extension). An AI agent's is
 * the person it worked for, tagged, with "(Extension)" when started there; the system has only a tag.
 */
export function actorDisplay(entry: ActorFields): { name: string; role: string | null; hasTag: boolean } {
  const tries = entry.attemptCount && entry.attemptCount > 1 ? ` (${entry.attemptCount})` : "";
  const viaExtension = entry.actorType === "AGENT" && entry.onBehalfOfName && entry.actorName.endsWith(EXTENSION_AGENT) ? " (Extension)" : "";
  return {
    name: `${entry.onBehalfOfName ?? entry.actorName}${viaExtension}${tries}`,
    role: entry.actorRole ? ROLE_LABEL[entry.actorRole] : null,
    hasTag: entry.actorType === "AGENT" || entry.actorType === "SYSTEM",
  };
}
