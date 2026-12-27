import { t } from "@/i18n/catalog";
import { useAppStore } from "@/store/appStore";

/** What a service is, and what one through SSH needs while there is none. */
export function EmptyText({ noConnection }: { noConnection: boolean }) {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  return (
    <>
      {t("service.empty.text")}
      {noConnection && (
        <>
          {" "}
          {t("service.empty.noConnection")}{" "}
          <button
            type="button"
            className="service-row__next"
            onClick={() => openConnectionEditorTab("new")}
            data-testid="services-empty-connection"
          >
            {t("service.empty.newConnection")}
          </button>
        </>
      )}
    </>
  );
}
