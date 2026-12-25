import { Checkbox, Field, InlineStatus, PickList, PickRow } from "@/components/ui";
import type {
  KeybindingImportItem,
  KeybindingImportPlan,
  ModifierConversion,
} from "@/services/keybindingIo";
import { modifierConversionLabel } from "@/services/keybindingIo";
import { metaKeyDisplayName } from "@/services/keybindings";
import { quoteName } from "@/utils/joinWords";

/**
 * The body of the Import shortcuts confirm (#8911): what the file changes,
 * which keys it would take from other actions (skipped unless ticked) and
 * which entries are skipped and why — shown before anything changes. Built
 * from the shared list, pick-list and status primitives.
 */

interface KeybindingImportPreviewProps {
  plan: KeybindingImportPlan;
  /** The Cmd/Ctrl conversion the file offers, or `null` for none. */
  conversion: ModifierConversion | null;
  /** Whether the conversion is on. */
  convert: boolean;
  onConvertChange: (convert: boolean) => void;
  /**
   * How many entries use Cmd in a file that does not say which platform it
   * came from, read on Windows or Linux; `0` hides the note.
   */
  unknownPlatformMeta: number;
  /** The conflicts the user chose to take (by action). */
  take: ReadonlySet<string>;
  onTakeChange: (action: string, take: boolean) => void;
}

/** "Toggle Sidebar: Ctrl+B → Alt+B". */
function changeText(item: KeybindingImportItem): string {
  return `${item.label}: ${item.before} → ${item.after}`;
}

/** A titled section of the preview. */
function Section({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <section className="keybinding-import__section" data-testid={testId}>
      <h4 className="keyboard-settings__group-title">{title}</h4>
      {children}
    </section>
  );
}

export function KeybindingImportPreview({
  plan,
  conversion,
  convert,
  onConvertChange,
  unknownPlatformMeta,
  take,
  onTakeChange,
}: KeybindingImportPreviewProps) {
  const { changes, conflicts, skipped, backToDefault } = plan;
  return (
    <div className="keybinding-import" data-testid="keybinding-import-preview">
      {unknownPlatformMeta > 0 && (
        <InlineStatus
          kind="warning"
          testId="keybinding-import-unknown-platform"
          message={
            `This file does not say which system it came from. ` +
            `${unknownPlatformMeta} of its shortcuts use Cmd, which is the ` +
            `${metaKeyDisplayName()} key here.`
          }
        />
      )}
      {conversion && (
        <Field
          label={modifierConversionLabel(conversion)}
          layout="checkbox"
          htmlFor="keybinding-import-convert"
        >
          <Checkbox
            id="keybinding-import-convert"
            checked={convert}
            onCheckedChange={onConvertChange}
            data-testid="keybinding-import-convert"
          />
        </Field>
      )}

      {changes.length > 0 && (
        <Section title="Will change" testId="keybinding-import-changes">
          <ul className="settings-panel__list">
            {changes.map((change) => (
              <li
                key={change.entry.action}
                className="settings-panel__list-item"
                data-testid={`keybinding-import-change-${change.entry.action}`}
              >
                <span className="settings-panel__list-item-body">
                  <span>{changeText(change)}</span>
                  {change.staysWithShell && (
                    <span className="settings-panel__list-item-meta">
                      Stays with the shell while a terminal has the focus.
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {conflicts.length > 0 && (
        <Section title="Keys other actions use" testId="keybinding-import-conflicts">
          <PickList>
            {conflicts.map((conflict) => {
              const id = `keybinding-import-take-${conflict.entry.action}`;
              return (
                <PickRow
                  key={conflict.entry.action}
                  id={id}
                  checked={take.has(conflict.entry.action)}
                  onCheckedChange={(checked) => onTakeChange(conflict.entry.action, checked)}
                  name={changeText(conflict)}
                  details={`Takes ${conflict.after} from ${quoteName(conflict.otherLabel)}. Skipped unless ticked.`}
                  checkboxTestId={id}
                  data-testid={`keybinding-import-conflict-${conflict.entry.action}`}
                />
              );
            })}
          </PickList>
        </Section>
      )}

      {skipped.length > 0 && (
        <Section title="Skipped" testId="keybinding-import-skipped">
          <ul className="settings-panel__list">
            {skipped.map((skip, i) => (
              // An action may be listed twice: the position keeps them apart.
              <li
                key={i}
                className="settings-panel__list-item"
                data-testid={`keybinding-import-skip-${skip.entry.action}`}
              >
                <span className="settings-panel__list-item-body">
                  <span>
                    {skip.label}: {skip.after}
                  </span>
                  <span className="settings-panel__list-item-meta">{skip.text}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {backToDefault.length > 0 && (
        <Section title="Back to default" testId="keybinding-import-back-to-default">
          <ul className="settings-panel__list">
            {backToDefault.map((item) => (
              <li key={item.entry.action} className="settings-panel__list-item">
                {item.label}: {item.before} → default
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
