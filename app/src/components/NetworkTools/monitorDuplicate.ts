import { toast } from "@/components/ui";
import { networkHttpMonitorReorder, networkHttpMonitorStart } from "@/services/networkApi";
import { useAppStore } from "@/store/appStore";
import type { HttpMonitorState } from "@/types/network";
import { quoteName } from "@/utils/joinWords";
import { placeInFolder } from "./monitorFolders";
import { monitorRowName } from "./monitorRow";

/**
 * Duplicate (#9686): a new monitor with the same settings, named "Copy of
 * …" as every list names a copy, right after its original and in its folder
 * (#9935). Like any new monitor it starts checking; its row is the
 * confirmation (#5859).
 */
export async function duplicateMonitor(original: HttpMonitorState): Promise<void> {
  const c = original.config;
  const label = monitorRowName(original);
  try {
    // A copy its agent refused is saved and listed all the same (#10199).
    const { monitorId: copyId } = await networkHttpMonitorStart(
      c.url,
      c.intervalMs,
      c.method,
      c.expectedStatus,
      c.timeoutMs,
      c.host,
      c.allowPrivateNetwork,
      `Copy of ${label}`,
      c.description
    );
    const ids = useAppStore
      .getState()
      .httpMonitors.map((m) => m.config.id)
      .filter((other) => other !== copyId);
    const at = ids.indexOf(c.id);
    ids.splice(at < 0 ? ids.length : at + 1, 0, copyId);
    await networkHttpMonitorReorder(ids);
    await placeInFolder(copyId, c.folderId ?? null);
  } catch (err) {
    toast.failure({ title: `Couldn't duplicate ${quoteName(label)}`, reason: err });
  }
}
