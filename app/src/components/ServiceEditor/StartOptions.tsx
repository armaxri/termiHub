/**
 * The "Start" group of a service editor (#8790): how a tunnel or a file server
 * starts, under one labelled group with the same checkbox and hint look in both
 * editors. The file-server editor showed its options as loose checkboxes.
 */
import { useId, type ReactNode } from "react";
import { Checkbox } from "@/components/ui";
import { t } from "@/i18n/catalog";

/** Props of {@link StartGroup}. */
export interface StartGroupProps {
  /** Its {@link StartCheck}s and hints. */
  children: ReactNode;
  /** Test hook of the group. */
  testId?: string;
}

/** The labelled "Start" group of a service editor. */
export function StartGroup({ children, testId }: StartGroupProps) {
  const labelId = useId();
  return (
    <div
      className="service-editor__group"
      role="group"
      aria-labelledby={labelId}
      data-testid={testId}
    >
      <span className="service-editor__label" id={labelId}>
        {t("tunnel.editor.start")}
      </span>
      {children}
    </div>
  );
}

/** Props of {@link StartCheck}. */
export interface StartCheckProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId: string;
}

/** One start option of a {@link StartGroup}: the shared checkbox and its label. */
export function StartCheck({ label, checked, onChange, testId }: StartCheckProps) {
  return (
    <label className="service-editor__check">
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => onChange(next === true)}
        aria-label={label}
        data-testid={testId}
      />
      <span>{label}</span>
    </label>
  );
}

/** A hint under a {@link StartCheck}, in the editor's hint style. */
export function StartHint({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="service-editor__hint" data-testid={testId}>
      {children}
    </p>
  );
}
