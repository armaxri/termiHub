import { useEffect, useMemo, useRef, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  collectImportedItems,
  isImportConfirmed,
  withImportConfirmed,
  type ImportedItem,
} from "@/services/workspaceImportTrust";
import type { WorkspaceTabGroupDef } from "@/types/workspace";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./ImportedItemsSection.css";

interface ImportedItemsSectionProps {
  /** The workspace's tab groups as currently edited. */
  tabGroupDefs: WorkspaceTabGroupDef[];
  /**
   * Scroll the section into view and focus it; a new value asks again. Set by
   * the import notice's Review (#8545).
   */
  reveal?: number;
}

/**
 * Lists the commands and inline connections an imported workspace carries
 * (#4434) with whether each is confirmed on this machine, and lets the user
 * confirm them here before launching. Confirming records the exact text (or
 * connection config) in the machine-local `workspaceImportAllowlist`; editing
 * it later needs a new confirmation. Renders nothing for a workspace with no
 * imported items, so locally created workspaces are unaffected.
 */
export function ImportedItemsSection({ tabGroupDefs, reveal }: ImportedItemsSectionProps) {
  const settings = useProjectedSettings();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const items = useMemo(() => collectImportedItems(tabGroupDefs), [tabGroupDefs]);
  // The resolved keys, tagged with the item list they were hashed for. Row ids
  // are positional, so keys hashed for a previous list (e.g. before the command
  // text was edited) must not be read for the current one (#4483).
  const [resolved, setResolved] = useState<{
    items: ImportedItem[];
    keys: Record<string, string>;
  } | null>(null);
  const keys = resolved?.items === items ? resolved.keys : {};

  useEffect(() => {
    let cancelled = false;
    void Promise.all(items.map(async (item) => [item.id, await item.key()] as const)).then(
      (pairs) => {
        if (!cancelled) setResolved({ items, keys: Object.fromEntries(pairs) });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [items]);

  // The import notice's Review asked for this section (#8545). It waits for the
  // loaded workspace: the section renders only once it has items.
  const sectionRef = useRef<HTMLElement>(null);
  const hasItems = items.length > 0;
  useEffect(() => {
    if (reveal === undefined || !hasItems) return;
    const section = sectionRef.current;
    section?.scrollIntoView?.({ block: "start" });
    section?.focus();
  }, [reveal, hasItems]);

  if (items.length === 0) return null;

  const confirm = async (item: ImportedItem) => {
    // Hash the clicked item itself: it carries the exact text the row showed.
    const key = await item.key();
    await updateSettingsWith((s) => ({
      ...s,
      workspaceImportAllowlist: withImportConfirmed(s.workspaceImportAllowlist, key),
    }));
  };

  return (
    <section
      ref={sectionRef}
      className="imported-items"
      data-testid="workspace-imported-items"
      tabIndex={-1}
      aria-label="Imported commands and connections"
    >
      <div className="imported-items__header">
        <span className="workspace-editor__label">Imported commands and connections</span>
        <span className="imported-items__hint">
          This workspace was imported. These do not run or connect until you confirm them on this
          machine. Changing one needs a new confirmation.
        </span>
      </div>
      <ul className="imported-items__list">
        {items.map((item) => {
          const key = keys[item.id];
          const confirmed =
            key !== undefined && isImportConfirmed(settings.workspaceImportAllowlist, key);
          return (
            <li
              key={item.id}
              className="imported-items__row"
              data-testid={`workspace-imported-item-${item.id}`}
            >
              {confirmed ? (
                <ShieldCheck size={ICON_SIZE.sm} className="imported-items__icon--ok" aria-hidden />
              ) : (
                <ShieldAlert
                  size={ICON_SIZE.sm}
                  className="imported-items__icon--warn"
                  aria-hidden
                />
              )}
              <div className="imported-items__body">
                <span className="imported-items__tab">
                  {item.tabLabel} · {item.kind === "command" ? "runs" : "opens"}
                </span>
                <code className="imported-items__text">{item.text}</code>
              </div>
              {confirmed ? (
                <span className="imported-items__status">Confirmed on this machine</span>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={key === undefined}
                  onClick={() => confirm(item)}
                  data-testid={`workspace-imported-confirm-${item.id}`}
                >
                  Confirm
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
