import { useId, type ReactNode } from "react";
import { Folder, Info } from "lucide-react";
import { Checkbox } from "./Checkbox";
import { ICON_SIZE } from "./iconSize";
import { InlineStatus } from "./InlineStatus";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import type { ComboboxOptionProps } from "@/hooks/useComboboxListNav";
import "./ui.css";

/** Props for {@link PickList}. */
export interface PickListProps {
  /** The {@link PickRow}s. */
  children: ReactNode;
  /** Extra class for the list (e.g. a height cap). */
  className?: string;
  /** Id of the list: a single-select list's listbox id (`nav.listboxProps`). */
  id?: string;
  /** `listbox` for a single-select list of {@link PickOption}s. */
  role?: "listbox";
  /** Accessible name of the list. */
  "aria-label"?: string;
  /** Test hook on the `<ul>`. */
  "data-testid"?: string;
}

/**
 * A list of {@link PickRow}s: "which of these should come back?" (#8439). Both
 * startup pick lists (reopen tabs, restored-off) render through it, so they
 * share one row look.
 */
export function PickList({ children, className, ...rest }: PickListProps) {
  return (
    <ul className={className ? `ui-pick-list ${className}` : "ui-pick-list"} {...rest}>
      {children}
    </ul>
  );
}

/** The noun of a pick list, for its count and labels: "tab" / "tabs". */
export interface PickNoun {
  one: string;
  many: string;
}

/** "3 tabs", "1 tab". */
export function countedNoun(n: number, noun: PickNoun): string {
  return `${n} ${n === 1 ? noun.one : noun.many}`;
}

/** "2 of 7 tabs selected": the count line of a {@link PickAllHeader}. */
export function pickCountLabel(ticked: number, total: number, noun: PickNoun): string {
  return `${ticked} of ${countedNoun(total, noun)} selected`;
}

/** The tri-state of a box over `total` rows of which `ticked` are ticked. */
function pickBoxState(ticked: number, total: number): boolean | "indeterminate" {
  return ticked === 0 ? false : ticked === total ? true : "indeterminate";
}

/** Props for {@link PickAllHeader}. */
export interface PickAllHeaderProps {
  /** How many rows the box ticks; at zero the box is disabled. */
  total: number;
  /** How many of those rows are ticked. */
  ticked: number;
  /** Ticks (`true`) or clears (`false`) every row. */
  onCheckedChange: (checked: boolean) => void;
  noun: PickNoun;
  /**
   * The count line, when the list counts more than the box ticks (e.g. rows
   * that can only be ticked one by one). Build it with {@link pickCountLabel}
   * so it reads the same as everywhere else. Default: `ticked` of `total`.
   */
  label?: ReactNode;
  /** Accessible name of the box. Default: "Select all <noun.many>". */
  "aria-label"?: string;
  /** Id of a line that says why some rows are left out of "select all". */
  "aria-describedby"?: string;
  /**
   * Prefix of the test ids: `<prefix>-select-all` on the box, `<prefix>-count`
   * on the count.
   */
  testIdPrefix: string;
}

/**
 * The select-all header of a pick list (#8547): a tri-state box over the rows
 * and "2 of 7 tabs selected". Ticking it ticks every row; with every row
 * ticked it clears them all. The one header for every pick list — the export
 * picker, the reopen-tabs prompt and the restored-off dialog — same look,
 * same implementation. The import previews (SSH config, inventory, MobaXterm,
 * PuTTY) use it too (#8564).
 */
export function PickAllHeader({
  total,
  ticked,
  onCheckedChange,
  noun,
  label,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  testIdPrefix,
}: PickAllHeaderProps) {
  const boxId = useId();
  return (
    <div className="ui-pick-all" data-testid={`${testIdPrefix}-select-all-row`}>
      <Checkbox
        id={boxId}
        checked={pickBoxState(ticked, total)}
        // From indeterminate a click ticks everything.
        onCheckedChange={onCheckedChange}
        disabled={total === 0}
        aria-label={ariaLabel ?? `Select all ${noun.many}`}
        aria-describedby={ariaDescribedBy}
        data-testid={`${testIdPrefix}-select-all`}
      />
      <label
        htmlFor={boxId}
        className="ui-pick-all__label"
        data-disabled={total === 0 || undefined}
        data-testid={`${testIdPrefix}-count`}
      >
        {label ?? pickCountLabel(ticked, total, noun)}
      </label>
    </div>
  );
}

/** Props for {@link PickGroup}. */
export interface PickGroupProps {
  /** The group's heading, e.g. "Main window · 4 tabs". */
  label: ReactNode;
  /** How many rows the group holds. */
  total: number;
  /** How many of them are ticked. */
  ticked: number;
  /** Ticks (`true`) or clears (`false`) every row of the group. */
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name of the group's box. */
  checkboxLabel: string;
  /** The group's {@link PickRow}s. */
  children: ReactNode;
  /**
   * Prefix of the test ids: `<prefix>` on the `<li>`, `<prefix>-check` on the
   * box, `<prefix>-label` on the heading.
   */
  testIdPrefix: string;
}

/**
 * A titled group of {@link PickRow}s inside a {@link PickList} (#8684), e.g.
 * the tabs of one window in the reopen-tabs prompt. Its box works like the
 * {@link PickAllHeader}'s, for the group's rows only: tri-state, ticking it
 * ticks every row of the group, with all ticked it clears them.
 */
export function PickGroup({
  label,
  total,
  ticked,
  onCheckedChange,
  checkboxLabel,
  children,
  testIdPrefix,
}: PickGroupProps) {
  const boxId = useId();
  return (
    <li className="ui-pick-group" data-testid={testIdPrefix}>
      <div className="ui-pick-group__head">
        <Checkbox
          id={boxId}
          checked={pickBoxState(ticked, total)}
          onCheckedChange={onCheckedChange}
          disabled={total === 0}
          aria-label={checkboxLabel}
          data-testid={`${testIdPrefix}-check`}
        />
        <label
          htmlFor={boxId}
          className="ui-pick-group__label"
          data-disabled={total === 0 || undefined}
          data-testid={`${testIdPrefix}-label`}
        >
          {label}
        </label>
      </div>
      <ul className="ui-pick-list">{children}</ul>
    </li>
  );
}

/** Props for {@link PickFolder}. */
export interface PickFolderProps {
  /** The folder's name (or its path, e.g. "Work / Dev"). */
  name: ReactNode;
  /** How many pickable rows the folder holds, nested folders included. */
  total: number;
  /** How many of them are ticked. */
  ticked: number;
  /** Ticks (`true`) or clears (`false`) everything in the folder. */
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name of the folder's box. */
  checkboxLabel: string;
  /** What is in the folder: rows and nested {@link PickFolder}s. */
  children: ReactNode;
  /**
   * Prefix of the test ids: `<prefix>` on the `<li>`, `<prefix>-check` on the
   * box, `<prefix>-label` on the name.
   */
  testIdPrefix: string;
}

/**
 * A folder inside a pick list (#9664): folder icon, a tri-state box over
 * everything in it, and its rows indented under it, like the sidebars' folder
 * trees. Ticking the box ticks everything in the folder; with all ticked it
 * clears them. The one folder row of every "pick connections by folder" list
 * (the export picker, the schedule and trigger connection pickers) — same look,
 * same implementation. A group that is not a folder (a window's tabs) is a
 * {@link PickGroup}.
 */
export function PickFolder({
  name,
  total,
  ticked,
  onCheckedChange,
  checkboxLabel,
  children,
  testIdPrefix,
}: PickFolderProps) {
  const boxId = useId();
  return (
    <li className="ui-pick-folder" data-testid={testIdPrefix}>
      <div className="ui-pick-folder__head">
        <Checkbox
          id={boxId}
          checked={pickBoxState(ticked, total)}
          onCheckedChange={onCheckedChange}
          disabled={total === 0}
          aria-label={checkboxLabel}
          data-testid={`${testIdPrefix}-check`}
        />
        <Folder size={ICON_SIZE.sm} aria-hidden className="ui-pick-folder__icon" />
        <label
          htmlFor={boxId}
          className="ui-pick-folder__label"
          data-disabled={total === 0 || undefined}
          data-testid={`${testIdPrefix}-label`}
        >
          {name}
        </label>
      </div>
      <ul className="ui-pick-folder__children" data-testid={`${testIdPrefix}-children`}>
        {children}
      </ul>
    </li>
  );
}

/** A status line under a {@link PickRow}'s name: an offline warning, a failure. */
export interface PickRowStatus {
  /** Tone and glyph: the shared {@link InlineStatus} kinds. */
  kind: "warning" | "error";
  /** What to say. */
  message: ReactNode;
  /** `alert` for a failure the user just caused; `status` (default) otherwise. */
  role?: "status" | "alert";
  /** Test hook on the status line. */
  testId?: string;
}

/** Props for {@link PickRow}. */
export interface PickRowProps {
  /** Id of the row's checkbox; the name is its `<label>`. */
  id: string;
  /** Whether the row is ticked. */
  checked: boolean;
  /** Called with the next value when the user ticks or unticks the row. */
  onCheckedChange: (checked: boolean) => void;
  /** The name (a `CutName` for one-line names, a `BreakableToken` for long ones). */
  name: ReactNode;
  /** What kind of thing it is ("SSH", "Tunnel"), at the end of the name line. */
  kind?: ReactNode;
  /** Pills between the name and the kind (e.g. "Keeps in background"). */
  badges?: ReactNode;
  /** Secondary lines under the name: what starts it, where it runs. */
  details?: ReactNode;
  /** A warning or failure, on its own line under the details, glyph included. */
  status?: PickRowStatus;
  /** More under the row's text (e.g. a "What it does" disclosure). */
  children?: ReactNode;
  /** Accessible name for the checkbox when the visible name is not enough. */
  checkboxLabel?: string;
  /** Test hook on the checkbox. */
  checkboxTestId?: string;
  /**
   * Marks the checkbox invalid, for a list whose choice failed validation: a
   * `group` takes no `aria-invalid`, so each box carries it.
   */
  checkboxInvalid?: boolean;
  /**
   * Why the row cannot be picked right now, in words ("Not connected"). Set,
   * it disables the box, dims the name like every disabled choice's label and
   * shows the reason as a muted word after the name, which is also the box's
   * description (#9950): a greyed row always says why, never by colour alone.
   * Its test hook is `<checkboxTestId>-reason`.
   */
  disabledReason?: string;
  /** Test hook on the `<li>`. */
  "data-testid"?: string;
}

/**
 * One row of a {@link PickList} (#8439): check box, name with its kind at the
 * end of the line, detail lines and a status line below the name. The one row
 * implementation for every "pick which come back" dialog — same look, same
 * implementation.
 */
export function PickRow({
  id,
  checked,
  onCheckedChange,
  name,
  kind,
  badges,
  details,
  status,
  children,
  checkboxLabel,
  checkboxTestId,
  checkboxInvalid,
  disabledReason,
  ...rest
}: PickRowProps) {
  const reasonId = useId();
  const off = !!disabledReason;
  return (
    <li className="ui-pick-row" {...rest}>
      <span className="ui-pick-row__check">
        <Checkbox
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          aria-label={checkboxLabel}
          aria-invalid={checkboxInvalid || undefined}
          disabled={off}
          aria-describedby={off ? reasonId : undefined}
          data-testid={checkboxTestId}
        />
      </span>
      <div className="ui-pick-row__body">
        <div className="ui-pick-row__head">
          <label htmlFor={id} className="ui-pick-row__name" data-disabled={off || undefined}>
            {name}
          </label>
          {off && (
            <span
              id={reasonId}
              className="ui-pick-row__reason"
              data-testid={checkboxTestId ? `${checkboxTestId}-reason` : undefined}
            >
              {disabledReason}
            </span>
          )}
          {badges}
          {kind != null && <span className="ui-pick-row__kind">{kind}</span>}
        </div>
        {details != null && <div className="ui-pick-row__details">{details}</div>}
        {children}
        {status && (
          <div className="ui-pick-row__status">
            <InlineStatus
              kind={status.kind}
              role={status.role}
              testId={status.testId}
              message={status.message}
            />
          </div>
        )}
      </div>
    </li>
  );
}

/** A note under a {@link PickOption}'s name: why it cannot be picked, what it waits for. */
export interface PickOptionStatus {
  /** Tone and glyph, as the shared inline status draws them. */
  kind: "info" | "warning";
  /** What to say. */
  message: ReactNode;
}

const PICK_OPTION_STATUS_ICONS = { info: Info, warning: MEANING_ICONS.warning } as const;

/** Props for {@link PickOption}. */
export interface PickOptionProps {
  /**
   * The combobox's props for the option (`nav.getOptionProps(index)`). Without
   * them the option is shown but cannot be picked (`aria-disabled`).
   */
  option?: ComboboxOptionProps;
  /** The leading glyph: the connection's icon, the sidebar's. */
  icon?: ReactNode;
  /** The name. */
  name: ReactNode;
  /** What kind of thing it is ("SSH", "Local shell"), at the end of the name line. */
  kind?: ReactNode;
  /** A secondary line under the name: the host. */
  details?: ReactNode;
  /** A note under the details, glyph included. */
  status?: PickOptionStatus;
  /** Test hook on the `<li>`. */
  "data-testid"?: string;
}

/**
 * A single-select row of a {@link PickList} (#9946): the {@link PickRow} look
 * without its check box, as a listbox option a combobox drives (focus stays in
 * the search box, the active option is `aria-selected`). Glyph, name with its
 * kind at the end of the line, a detail line and a note below. The row of
 * every "pick one connection" list — same look, same implementation.
 */
export function PickOption({
  option,
  icon,
  name,
  kind,
  details,
  status,
  ...rest
}: PickOptionProps) {
  const StatusIcon = status ? PICK_OPTION_STATUS_ICONS[status.kind] : null;
  const optionAttrs = option ?? { role: "option" as const, "aria-selected": false };
  return (
    <li
      className="ui-pick-row ui-pick-option"
      {...optionAttrs}
      aria-disabled={option ? undefined : true}
      {...rest}
    >
      {icon != null && <span className="ui-pick-row__icon">{icon}</span>}
      <div className="ui-pick-row__body">
        <div className="ui-pick-row__head">
          <span className="ui-pick-row__name">{name}</span>
          {kind != null && <span className="ui-pick-row__kind">{kind}</span>}
        </div>
        {details != null && <div className="ui-pick-row__details">{details}</div>}
        {status && StatusIcon && (
          <div className="ui-pick-row__status ui-inline-status" data-kind={status.kind}>
            <StatusIcon
              className={`ui-inline-status__icon${status.kind === "warning" ? ` ${MEANING_TONE_CLASS.warning}` : ""}`}
              aria-hidden="true"
            />
            <span className="ui-inline-status__text">{status.message}</span>
          </div>
        )}
      </div>
    </li>
  );
}

/** Props for {@link PickOptionFolder}. */
export interface PickOptionFolderProps {
  /** The folder's name (or its path, e.g. "Work / Dev"): the group's name. */
  name: ReactNode;
  /** The head's glyph; the folder icon by default. */
  icon?: ReactNode;
  /** A mark after the name (e.g. an agent's "Not connected"). */
  mark?: ReactNode;
  /** Its {@link PickOption}s. */
  children: ReactNode;
  /** Test hook on the `<li>`. */
  "data-testid"?: string;
}

/**
 * A folder in a single-select pick list (#9946): the {@link PickFolder} row —
 * folder icon, name, its rows indented one tree step — without the box, as a
 * listbox `group` named by its head. A remote agent's connections group under
 * the same row with the agent's glyph.
 */
export function PickOptionFolder({
  name,
  icon,
  mark,
  children,
  "data-testid": testId,
}: PickOptionFolderProps) {
  const labelId = useId();
  return (
    <li className="ui-pick-folder" role="group" aria-labelledby={labelId} data-testid={testId}>
      <div className="ui-pick-folder__head">
        <span className="ui-pick-folder__icon">
          {icon ?? <Folder size={ICON_SIZE.sm} aria-hidden />}
        </span>
        <span id={labelId} className="ui-pick-folder__label ui-pick-folder__label--static">
          {name}
        </span>
        {mark}
      </div>
      <ul className="ui-pick-folder__children" role="none">
        {children}
      </ul>
    </li>
  );
}

/**
 * The primary label of a pick dialog (#8439): counted once something is ticked
 * ("Turn on 2 selected"), uncounted at zero ("Turn on selected") — a counted
 * button at zero reads as a broken label. The button is disabled at zero with
 * its reason beside it.
 */
export function pickActionLabel(verb: string, count: number): string {
  return count === 0 ? `${verb} selected` : `${verb} ${count} selected`;
}
