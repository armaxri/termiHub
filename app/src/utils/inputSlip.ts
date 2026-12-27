/**
 * The one fallback for an input slip that has no place to show in (#9501).
 *
 * A slip is input the user can fix, not something that failed: a drop the
 * target already refused while the drag was held over it, a run reached with
 * no terminal to type into. Where the slip happened shows it first (a field
 * error, a refused drop target, a run picker). When the action still reaches
 * the code, this says why nothing happened: a warning that goes away on its
 * own and stays out of Recent notifications, never a persistent error toast.
 */
import { toast } from "@/components/ui";

/** How long an input slip's warning stays: a plain toast's lifetime. */
export const INPUT_SLIP_DURATION = 4000;

/** Say why an input slip did nothing, with a short-lived warning. */
export function toastInputSlip(message: string): string | number {
  return toast.warning(message, { duration: INPUT_SLIP_DURATION, history: false });
}
