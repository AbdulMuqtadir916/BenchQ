"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import type { TestSample } from "@/lib/api/ai-presets";
import { useAiTestRun } from "@/lib/hooks/use-ai-presets";
import type { AiPreset, AiUseCase } from "@/lib/schemas/ai-presets";
import { AdminDialog, Field, errorMessage, fieldAria } from "../admin-dialog";

type SampleField = { name: keyof TestSample; label: string; isLong?: boolean };

const FIELDS: Record<string, SampleField[]> = {
  resume_parse: [{ name: "resume", label: "Sample résumé text", isLong: true }],
  resume_tailor: [{ name: "resume", label: "Sample résumé text", isLong: true }, { name: "posting", label: "Sample job posting", isLong: true }],
  search_titles: [{ name: "targetRole", label: "Target role" }],
  email_classification: [{ name: "subject", label: "Sample subject" }, { name: "body", label: "Sample email", isLong: true }],
};

const BUILT_IN_SAMPLES: Readonly<Record<string, string>> = {
  autofill_routing: "The sample asks for a worker’s current job title. The expected match is current-title.",
  autofill_draft: "The sample asks for a short description of a fictional Python project that checks inventory data.",
};

/** Whether a use case has a test run here; the admin assistant is tried in the Ask AI panel. */
export const hasTestRun = (useCaseKey: string) => Object.hasOwn(FIELDS, useCaseKey) || Object.hasOwn(BUILT_IN_SAMPLES, useCaseKey);

/** A preset on a sample (08 Q7), with its cost logged as a platform test. */
export function TestRunDialog({ useCase, preset, onClose }: { useCase: AiUseCase; preset: AiPreset; onClose: () => void }) {
  const run = useAiTestRun(preset.id);
  const [sample, setSample] = useState<TestSample>({});
  const fields = FIELDS[useCase.key] ?? [];
  const builtInSample = BUILT_IN_SAMPLES[useCase.key];
  const isReady = fields.every((field) => sample[field.name]?.trim());

  return (
    <AdminDialog
      open
      wide
      onClose={onClose}
      title={`Test ${preset.name}`}
      description={<p>{builtInSample ?? "Use made-up or anonymized text. Nothing is saved."}{useCase.key === "resume_tailor" ? " This runs the first tailoring step." : ""}</p>}
      confirmLabel="Run test"
      pendingLabel="Running…"
      isPending={run.isPending}
      canConfirm={isReady}
      error={errorMessage(run.error)}
      onConfirm={() => run.mutate(sample)}
    >
      {fields.map((field) => {
        const id = `test-${field.name}`;
        const value = sample[field.name] ?? "";
        const change = (next: string) => setSample((current) => ({ ...current, [field.name]: next }));
        return (
          <Field key={field.name} id={id} label={field.label}>
            {field.isLong
              ? <textarea {...fieldAria(id)} rows={6} value={value} onChange={(event) => change(event.target.value)} className="bq-input h-auto w-full py-2" />
              : <Input {...fieldAria(id)} value={value} onChange={(event) => change(event.target.value)} />}
          </Field>
        );
      })}
      {run.isSuccess ? (
        <div className="space-y-1.5">
          <p className="text-label text-[var(--color-text-2)]">Output</p>
          <pre tabIndex={0} className="max-h-64 overflow-auto rounded-[var(--radius-md)] bg-[var(--color-surface-2)] p-2 font-mono text-caption">{JSON.stringify(run.data, null, 2)}</pre>
        </div>
      ) : null}
    </AdminDialog>
  );
}
