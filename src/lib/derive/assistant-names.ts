/** A firm placeholder as the admin assistant writes it (docs/02 §3.6): FIRM- and six hex digits. */
const PLACEHOLDER = /\bFIRM-[0-9A-F]{6}\b/g;

/** `text` with each placeholder this screen knows shown as the firm's name; one it doesn't know stays as it is. */
export function withNames(text: string, names: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (placeholder) => names[placeholder] ?? placeholder);
}

/** `text` split at **bold** marks, as the model writes them, so the chat can show bold without reading HTML. */
export function boldParts(text: string): { text: string; isBold: boolean }[] {
  return text.split(/(\*\*[^*\n]+\*\*)/).filter(Boolean).map((part) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? { text: part.slice(2, -2), isBold: true } : { text: part, isBold: false });
}
