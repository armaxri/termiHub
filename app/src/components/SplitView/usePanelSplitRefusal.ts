import { useLayoutRenderTree } from "@/store/layoutSelectors";
import { useSplitRefusal, type SplitDirection } from "@/utils/panelSplitFit";

/**
 * Why panel `panelId` of the shown layout cannot be split `direction`, or
 * `null` when it can (#9034). Reactive: it follows the panel's rendered size.
 * The split buttons and menu rows disable themselves with this reason.
 */
export function usePanelSplitRefusal(
  panelId: string | null | undefined,
  direction: SplitDirection
): string | null {
  const root = useLayoutRenderTree();
  return useSplitRefusal(root, panelId, direction);
}
