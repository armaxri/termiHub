import { writeText as writeClipboard } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "@/components/ui";
import { t, tf } from "@/i18n/catalog";
import type { ServiceAddress } from "@/utils/serviceAddress";

/**
 * Put a running service's address on the clipboard and say so; a failure is
 * said, then rejects so a button can show it. A row's Copy address and the
 * command palette's (#8419) both copy here, so they say the same.
 */
export async function copyServiceAddress(address: ServiceAddress | undefined): Promise<void> {
  if (!address?.copy) return;
  try {
    await writeClipboard(address.copy);
  } catch (err) {
    toast.failure({ title: "Couldn't copy the address", reason: err });
    throw err;
  }
  // toast-policy: no-in-place-surface — the address is on the clipboard
  toast.success(
    address.on
      ? tf("service.addressCopied.onlyOn", { machine: address.on })
      : t("service.addressCopied")
  );
}
