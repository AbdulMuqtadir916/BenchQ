"use client";

import { FileText, Loader2 } from "lucide-react";
import { describeError } from "@/lib/api/error-text";
import { resumeFileName } from "@/lib/derive/resume-name";
import { useDownloadWord } from "@/lib/hooks/use-resumes";
import { useShowToast } from "@/lib/stores/toast-store";
import { Button } from "@/components/ui/button";

/**
 * Download Word beside Download PDF (the user's item 6, 2026-12-10): the saved version as an editable .docx, laid out
 * by the backend in the version's template (its fonts, sizes, colours, rules, spacing and margins; Two Column as a
 * two-column table). A failure shows as a toast in BenchQ's words; the button stays, to try again.
 */
export function DownloadWordButton({ candidateId, versionId, fileName, label }: { candidateId: string; versionId: string; fileName: string; label: string }) {
  const download = useDownloadWord();
  const show = useShowToast();

  function start() {
    download.mutate({ candidateId, versionId, fallbackName: resumeFileName(fileName) }, {
      onError: (error) => {
        const text = describeError(error, { fallback: "BenchQ couldn't make the Word file. Try again." });
        show(text.message, { tone: "danger", reference: text.reference });
      },
    });
  }

  return (
    <Button variant="secondary" size="sm" aria-label={label} disabled={download.isPending} onClick={start}>
      {download.isPending ? <Loader2 size={13} className="animate-spin" aria-hidden /> : <FileText size={13} aria-hidden />}
      {download.isPending ? "Preparing…" : "Download Word"}
    </Button>
  );
}
