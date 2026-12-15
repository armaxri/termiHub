import { BreakableToken } from "@/components/ui";
import { formatBytes } from "@/utils/formatters";
import { t, tf } from "@/i18n/catalog";
import type { TransferInfo } from "@/types/embeddedServer";
import "./ServerAccessLog.css";

interface Props {
  serverId: string;
  /** The transfers in flight; nothing renders when there are none. */
  transfers: readonly TransferInfo[];
}

/**
 * Who is transferring from a file server right now (T-005): the device and
 * the amount so far, then the method and path, which wrap only at their
 * joints (#6406). Split out of {@link ServerAccessLog} so the token-wrapping
 * gallery can show it without a backend (#6416).
 */
export function CurrentTransfers({ serverId, transfers }: Props) {
  if (transfers.length === 0) return null;
  return (
    <div className="server-activity__top" data-testid={`server-activity-transfers-${serverId}`}>
      <span className="ui-section-label server-activity__heading">{t("server.activity.now")}</span>
      <ul>
        {transfers.map((transfer) => (
          <li key={transfer.id} className="server-activity__transfer">
            <span className="server-activity__who">
              {tf("server.activity.transfer", {
                client: transfer.client ?? t("server.activity.someone"),
                amount: formatBytes(transfer.bytes),
              })}
            </span>
            <BreakableToken
              className="server-activity__mono"
              text={`${transfer.method} ${transfer.path ?? ""}`}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
