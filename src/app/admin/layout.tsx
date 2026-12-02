import type { ReactNode } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { PlatformGate } from "@/components/routes/platform-gate";
import { enforcePlatform } from "@/lib/server/principal";
import { SupportDialogHost } from "@/features/admin/support-dialog";
import { AssistantProvider } from "@/features/admin/assistant/assistant-context";
import { AskAiButton, AssistantPanel } from "@/features/admin/assistant/assistant-panel";

/**
 * docs/07 §2.3 / P2: the platform tier. PLATFORM_ADMIN only; the same frosted shell with the admin nav.
 * The server decides first (Phase D): sign-in, or a real 404 for anyone else.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  await enforcePlatform();
  return (
    <PlatformGate>
      {/* The Ask AI chat lives here, so it survives moving between admin pages (docs/04 §14.9c). */}
      <AssistantProvider>
        <AppShell variant="admin" topbarActions={<AskAiButton />} aside={<AssistantPanel />}>
          {children}
          <SupportDialogHost />
        </AppShell>
      </AssistantProvider>
    </PlatformGate>
  );
}
