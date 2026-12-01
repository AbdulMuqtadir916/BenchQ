/** Follow a row within the field list so the heading and the rest of the side panel stay put. */
export function revealReviewRow(row: HTMLElement, align: "start" | "nearest", behavior: ScrollBehavior = "auto"): boolean {
  const list = row.closest<HTMLElement>("#autofill-fields-list");
  if (!list || list.hidden) return false;
  const bounds = list.getBoundingClientRect();
  const target = row.getBoundingClientRect();
  const start = target.top - bounds.top;
  const offset = align === "start" || start < 0 ? start : Math.max(0, target.bottom - bounds.bottom);
  if (offset !== 0 || align === "start") list.scrollTo?.({ top: list.scrollTop + offset, behavior });
  return true;
}
