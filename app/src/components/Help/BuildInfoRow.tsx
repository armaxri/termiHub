import type { ReactNode } from "react";

/** Props for {@link BuildInfoRow}. */
export interface BuildInfoRowProps {
  /** The row's label, in the block's one label column. */
  label: ReactNode;
  /** The value; it carries its own test id where the tests read it. */
  children: ReactNode;
}

/**
 * One more label/value row inside a {@link BuildInfoBlock}, such as License or
 * Latest version (#8409). It shares the block's grid, so its value lines up
 * with the build facts above it. Copy build info never includes it.
 */
export function BuildInfoRow({ label, children }: BuildInfoRowProps) {
  return (
    <div className="build-info__row">
      <dt className="build-info__label">{label}</dt>
      <dd className="build-info__value build-info__value--text">{children}</dd>
    </div>
  );
}
