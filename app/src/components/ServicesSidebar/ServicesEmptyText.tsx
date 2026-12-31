import { MissingStep } from "@/components/Sidebar/MissingStep";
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
          <MissingStep
            needs={t("service.empty.noConnection")}
            step={t("service.empty.newConnection")}
            onStep={() => openConnectionEditorTab("new")}
            testId="services-empty-connection"
          />
        </>
      )}
    </>
  );
}
