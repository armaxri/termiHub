/**
 * The actions beside a failed Test's result line in the connection editor
 * (#6645): a "Go to <field>" link that focuses the field the failure points
 * at, in the Still-needed links' look (#9104), and a "Details" disclosure holding the hint and the backend's own words.
 * The disclosure opens above the footer, so the footer row keeps its height.
 */
import { Copy } from "lucide-react";
import { Button, Disclosure } from "@/components/ui";
import { FieldLink } from "@/components/ui/FieldLink";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { CommandBlock, copyError } from "@/components/Terminal/ConnectFailure";
import { t } from "@/i18n/catalog";
import type { TestFailure } from "./testResultCopy";

/** Props for {@link TestFailureActions}. */
export interface TestFailureActionsProps {
  /** The classified failure. */
  failure: TestFailure;
  /** The label of the field the failure points at; `null` hides the action. */
  fieldLabel: string | null;
  /** Focus the field the failure points at. */
  onGoToField: () => void;
}

/** The "Go to <field>" step and the "Details" disclosure of a failed Test. */
export function TestFailureActions({ failure, fieldLabel, onGoToField }: TestFailureActionsProps) {
  const hasDetails = failure.hint !== null || failure.command !== null || failure.raw !== "";
  return (
    <div className="connection-editor__test-failure" data-testid="connection-editor-test-failure">
      {fieldLabel !== null && (
        <FieldLink onGoToField={onGoToField} testId="connection-editor-test-fix">
          {`Go to ${fieldLabel}`}
        </FieldLink>
      )}
      {hasDetails && (
        <Disclosure
          className="connection-editor__test-details"
          data-testid="connection-editor-test-details"
          summary={t("connection.details.show")}
        >
          <div className="connection-editor__test-details-panel">
            {failure.hint && <p className="connection-editor__test-hint">{failure.hint}</p>}
            {failure.command && (
              <CommandBlock command={failure.command} testId="connection-editor-test-command" />
            )}
            {failure.raw && (
              <div className="terminal-connection-overlay__command-row">
                <code
                  className="terminal-connection-overlay__hint-code"
                  data-testid="connection-editor-test-raw"
                >
                  {failure.raw}
                </code>
                <Button
                  variant="ghost"
                  iconOnly
                  size="sm"
                  icon={<Copy size={ICON_SIZE.sm} aria-hidden />}
                  aria-label={t("connection.details.copy")}
                  tooltip={t("connection.details.copy")}
                  data-testid="connection-editor-test-copy"
                  onClick={() => copyError(failure.raw)}
                />
              </div>
            )}
          </div>
        </Disclosure>
      )}
    </div>
  );
}
