import { ApiError } from "@/lib/api/client";

/**
 * Whether a preset save was refused only because OpenRouter couldn't be reached to test it (a 409 naming "Save
 * anyway"), so the dialog offers to save anyway. The text is tested here, never shown: its words show through
 * errorMessage. Used by the edit and history dialogs.
 */
export function asksToSaveAnyway(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.message.includes("Save anyway");
}
