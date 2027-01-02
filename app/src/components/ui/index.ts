/**
 * Shared UI primitive layer.
 *
 * Compose app UI from these token-driven primitives rather than hand-rolling
 * buttons, inputs, dialogs, or toggles. Later phases add the async Button
 * lifecycle and migrate existing call sites.
 */
export { Button } from "./Button";
export type { ButtonProps, ButtonVariant, ButtonSize } from "./Button";

export { Input } from "./Input";
export type { InputProps } from "./Input";

export { ColorInput } from "./ColorInput";
export type { ColorInputProps } from "./ColorInput";

export { SearchInput } from "./SearchInput";
export type { SearchInputProps } from "./SearchInput";

export { Combobox } from "./Combobox";
export type { ComboboxProps, ComboboxOption } from "./Combobox";
export { DetectedTargetPicker } from "./DetectedTargetPicker";
export type { DetectedTargetPickerProps, DetectedTargetStatus } from "./DetectedTargetPicker";

export { NumberInput } from "./NumberInput";
export type { NumberInputProps } from "./NumberInput";

export { Textarea } from "./Textarea";
export type { TextareaProps } from "./Textarea";

export { Field } from "./Field";
export type { FieldProps } from "./Field";
export { FieldErrorMessage } from "./FieldErrorMessage";
export type { FieldErrorMessageProps } from "./FieldErrorMessage";

export { SecretField } from "./SecretField";
export type { SecretFieldProps } from "./SecretField";

export { Select, SelectItem, SelectGroup, SelectSeparator, SelectLabel } from "./Select";
export type {
  SelectProps,
  SelectOption,
  SelectItemProps,
  SelectGroupProps,
  SelectSeparatorProps,
  SelectLabelProps,
} from "./Select";

export {
  ContextMenuRoot,
  ContextMenuTrigger,
  ContextMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  DropdownMenuContent,
  MenuItem,
  MenuCheckboxItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuItemIndicator,
  MenuTick,
  MenuSeparator,
  MenuLabel,
  MenuGroup,
  MenuSub,
  MenuSubTrigger,
  MenuSubContent,
} from "./Menu";
export type {
  MenuWidth,
  ContextMenuContentProps,
  DropdownMenuContentProps,
  MenuItemProps,
  MenuCheckboxItemProps,
  MenuRadioGroupProps,
  MenuRadioItemProps,
  MenuItemIndicatorProps,
  MenuSeparatorProps,
  MenuLabelProps,
  MenuGroupProps,
  MenuSubProps,
  MenuSubTriggerProps,
  MenuSubContentProps,
} from "./Menu";

export { RowMenu, RowMenuButton, useMenuAfterClose, MenuAfterCloseContext } from "./RowMenu";
export type { RowMenuProps, RowMenuButtonProps } from "./RowMenu";
export {
  EditMenuItem,
  RenameMenuItem,
  DuplicateMenuItem,
  ShowInHistoryMenuItem,
  DeleteMenuItem,
  MoveMenuItems,
} from "./RowMenuItems";
export type { RowMenuItemProps, DeleteMenuItemKind, MoveMenuItemsProps } from "./RowMenuItems";
export { InlineRenameInput } from "./InlineRenameInput";
export type { InlineRenameInputProps, InlineRenameCancelReason } from "./InlineRenameInput";

export { Modal, ModalClose, UnsavedChangesDialog, useModalPortalContainer } from "./Modal";
export type { ModalProps, UnsavedChangesDialogProps, UnsavedChangesSubject } from "./Modal";

export { ConfirmDialog, ConfirmName } from "./ConfirmDialog";
export type {
  ConfirmDialogProps,
  ConfirmDialogVariant,
  ConfirmDontAskAgain,
  ConfirmAlternateAction,
} from "./ConfirmDialog";

export { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";

export { Toggle } from "./Toggle";
export type { ToggleProps } from "./Toggle";

export { Checkbox } from "./Checkbox";
export type { CheckboxProps, CheckboxChecked } from "./Checkbox";

export { RadioGroup, RadioGroupItem } from "./RadioGroup";
export type {
  RadioGroupProps,
  RadioGroupOption,
  RadioGroupItemProps,
  RadioGroupVariant,
} from "./RadioGroup";

export { HelpTip, helpTipLabel } from "./HelpTip";
export type { HelpTipProps } from "./HelpTip";

export { TOOLTIP_DELAY_MS, Tooltip, TooltipLines, TooltipProvider } from "./Tooltip";
export { ActionKeyTooltip } from "./ActionKeyTooltip";
export type { ActionKeyTooltipProps } from "./ActionKeyTooltip";
export type { TooltipLinesProps, TooltipProps, TooltipProviderProps } from "./Tooltip";

export { MenuEntries, ResponsiveToolbar } from "./ResponsiveToolbar";
export type {
  MenuEntriesProps,
  ResponsiveToolbarProps,
  ToolbarAction,
  ToolbarMenuEntry,
  ToolbarLayout,
  ToolbarLayoutMode,
  ToolbarLayoutInput,
} from "./ResponsiveToolbar";

export { CutName, MiddleCutText, TruncatedText } from "./TruncatedText";
export { UrlCut } from "./UrlCut";
export type { UrlCutProps } from "./UrlCut";
export type { CutNameProps, TruncatedTextProps } from "./TruncatedText";

export { BreakableToken } from "./BreakableToken";
export type { BreakableTokenProps } from "./BreakableToken";

export { Disclosure } from "./Disclosure";
export type { DisclosureProps } from "./Disclosure";

export { Progress, progressToneClass } from "./Progress";
export type { ProgressProps, ProgressTone } from "./Progress";

export { Spinner } from "./Spinner";
export type { SpinnerProps, SpinnerSize } from "./Spinner";

export { EmptyState } from "./EmptyState";
export type { EmptyStateProps, EmptyStateVariant } from "./EmptyState";
export {
  SidebarEmptyState,
  SidebarPrimaryElsewhere,
  useSidebarFirstStepVariant,
} from "./SidebarEmptyState";
export type {
  SidebarEmptyStateProps,
  SidebarEmptyAction,
  SidebarPrimaryElsewhereProps,
} from "./SidebarEmptyState";
export { ListEmptyState } from "./ListEmptyState";
export type { ListEmptyStateProps } from "./ListEmptyState";
export { MatchText } from "./MatchText";
export type { MatchTextProps } from "./MatchText";
export { SidebarSearch } from "./SidebarSearch";
export type { SidebarSearchProps } from "./SidebarSearch";
export { SidebarNoResults } from "./SidebarNoResults";
export type { SidebarNoResultsProps } from "./SidebarNoResults";
export { SearchNoMatch } from "./SearchNoMatch";
export type { SearchNoMatchProps } from "./SearchNoMatch";

export { Chip } from "./Chip";
export { DragHandle } from "./DragHandle";
export type { DragHandleProps } from "./DragHandle";
export { ResizeHandle, resizeHandleHint } from "./ResizeHandle";
export type { ResizeDoubleClick, ResizeHandleProps } from "./ResizeHandle";
export type { ChipProps } from "./Chip";
export { Badge, BADGE_TONES } from "./Badge";
export type { BadgeProps, BadgeTone } from "./Badge";
export { NewMark } from "./NewMark";
export { ShowOnlyChips, ShowOnlyShown } from "./ShowOnly";
export type { ShowOnlyChip, ShowOnlyChipsProps, ShowOnlyShownProps } from "./ShowOnly";

export { StatusDot } from "./StatusDot";
export { AttentionMark, ATTENTION_MEANING } from "./AttentionMark";
export type { AttentionMarkProps } from "./AttentionMark";
export {
  ROW_ACTIONS_CLASS,
  ROW_ACTIONS_PINNED_CLASS,
  ROW_CLASS,
  ROW_CURRENT_CLASS,
  ROW_FOCUS_CLASS,
  ROW_JUST_SAVED_CLASS,
  ROW_JUST_SAVED_MS,
  ROW_LIST_CLASS,
  ROW_REVEAL_CLASS,
  rowActionsClassName,
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowClassName,
} from "./rowState";
export type { RowDensity, RowState } from "./rowState";
export { ListRow, LIST_ROW_CLASS, LIST_ROW_HOVER_CLASS } from "./ListRow";
export type { ListRowProps } from "./ListRow";
export type { StatusDotProps, StatusTone, StatusDotSize } from "./StatusDot";

export { ContentOverlay } from "./ContentOverlay";
export type { ContentOverlayProps } from "./ContentOverlay";
export { PaneNotice, PANE_NOTICE_ICON_SIZE } from "./PaneNotice";
export type { PaneNoticeIconTone, PaneNoticeProps, PaneNoticeTone } from "./PaneNotice";

export { Callout } from "./Callout";
export type { CalloutElement, CalloutProps, CalloutTone } from "./Callout";
export { InlineStatus } from "./InlineStatus";
export { OffReasonNote } from "./OffReasonNote";
export { ModalFootStatus } from "./ModalFootStatus";
export type { ModalFootStatusProps } from "./ModalFootStatus";
export type { OffReason, OffReasonNoteProps } from "./OffReasonNote";
export type { InlineStatusProps } from "./InlineStatus";

export { Announcer } from "./Announcer";
export type { AnnouncerProps } from "./Announcer";
export { LiveRegion } from "./LiveRegion";
export type { LiveRegionProps, LiveRegionPoliteness } from "./LiveRegion";

export {
  ToastProvider,
  toast,
  TOAST_AVOID_PROPS,
  TOAST_AVOID_FORM_PROPS,
  openNotificationHistory,
  useToastHistory,
} from "./Toast";
export type { ToastApi, ToastFailure, ToastOptions, ToastPromiseMessages } from "./Toast";

export { ErrorBoundary } from "./ErrorBoundary";
export type { ErrorBoundaryProps, ErrorBoundaryCrashInfo } from "./ErrorBoundary";

export { CrashFallback, KEEPS_FAILING_AFTER } from "./CrashFallback";
export type { CrashFallbackProps, CrashFallbackAction } from "./CrashFallback";

export { TrustPrompt } from "./TrustPrompt";
export { FingerprintText } from "./FingerprintText";
export { FingerprintFact } from "./FingerprintFact";
export { FingerprintCopyButton } from "./FingerprintCopyButton";
export type { FingerprintCopyButtonProps } from "./FingerprintCopyButton";
export type { FingerprintFactProps } from "./FingerprintFact";
export type { TrustPromptProps, TrustFact } from "./TrustPrompt";
export type { FingerprintTextProps } from "./FingerprintText";

export { StopIcon } from "./StopIcon";

export {
  PickList,
  PickRow,
  PickAllHeader,
  PickGroup,
  PickFolder,
  PickOption,
  PickOptionFolder,
  pickActionLabel,
  pickCountLabel,
  countedNoun,
} from "./PickList";
export type {
  PickListProps,
  PickRowProps,
  PickRowStatus,
  PickAllHeaderProps,
  PickGroupProps,
  PickFolderProps,
  PickOptionProps,
  PickOptionFolderProps,
  PickOptionStatus,
  PickNoun,
} from "./PickList";
export { MoreBelow } from "./MoreBelow";
export type { MoreBelowProps } from "./MoreBelow";

export { DetailsList, DetailsRow } from "./DetailsList";
export type { DetailsListProps, DetailsRowProps } from "./DetailsList";

export { KeyCap, Shortcut, shortcutSteps } from "./KeyCap";
export type { KeyCapProps, ShortcutProps } from "./KeyCap";
