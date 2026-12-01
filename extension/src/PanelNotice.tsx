import type { ReactNode } from "react";
import { ALERT_ICON } from "./autofill/icons";
import { ALERT, WARNING } from "./ui";

export default function PanelNotice({ title, children, actions, warning = false }: {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  warning?: boolean;
}) {
  return <div className={`w-full text-left ${warning ? WARNING : ALERT}`}>
    <div role={warning ? "status" : "alert"} className="flex items-start gap-2">
      <span aria-hidden="true" className="mt-0.5 flex-none [&_svg]:size-[var(--icon-sm)]">{ALERT_ICON}</span>
      <div className="min-w-0 wrap-anywhere">
        <p className="text-body-strong">{title}</p>
        {children && <p className="mt-0.5 text-caption text-[var(--color-text-2)]">{children}</p>}
      </div>
    </div>
    {actions && <div className="mt-2 ml-5.5 flex flex-wrap gap-1.5">{actions}</div>}
  </div>;
}
