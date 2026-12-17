/**
 * Test helper (#8056): whether `el` sits in a settings row's shared actions
 * slot — the one place every Settings page puts a row's buttons.
 */
export function inRowActionsSlot(el: Element | null | undefined): boolean {
  return !!el?.closest(".settings-form__field--actions .settings-form__field-actions");
}
