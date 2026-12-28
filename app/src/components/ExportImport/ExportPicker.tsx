import { useMemo } from "react";
import {
  Button,
  Callout,
  Checkbox,
  PickAllHeader,
  PickFolder,
  type PickNoun,
} from "@/components/ui";
import {
  buildPickTree,
  missingIncludes,
  setPicked,
  type PickFolder as PickTreeFolder,
  type PickItem,
  type PickNode,
} from "@/utils/exportPick";
import "../Sidebar/BulkSshImportDialog.css";
import "./ExportPicker.css";

export type { PickNoun };

/** Props of {@link ExportPicker}. */
export interface ExportPickerProps {
  items: readonly PickItem[];
  /** The list's folders; a list without folders (workspaces) leaves it out. */
  folders?: readonly PickTreeFolder[];
  /** The ticked item ids. */
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** What comes along when an item is ticked: the automations it runs (#8203). */
  includes?: (id: string) => readonly string[];
  noun: PickNoun;
  /** Prefix of the rows' test ids. */
  testIdPrefix: string;
}

/**
 * The one picker of the Settings exports (#8203): every item of a list with a
 * checkbox, in its folders, under the shared {@link PickAllHeader} (#8547), the
 * same rows as the import
 * previews, its folders the shared {@link PickFolder} rows (#9664). Everything starts ticked; a folder's box ticks all that is in it.
 * When an item runs others (`includes`), ticking it ticks them too, and a line
 * names any it runs that would be left out, with a button to add them.
 */
export function ExportPicker({
  items,
  folders = [],
  selected,
  onChange,
  includes,
  noun,
  testIdPrefix,
}: ExportPickerProps) {
  const tree = useMemo(() => buildPickTree(items, folders), [items, folders]);
  const ids = useMemo(() => items.map((i) => i.id), [items]);
  const ticked = ids.filter((id) => selected.has(id)).length;
  const missing = missingIncludes(ids, selected, includes);
  const names = new Map(items.map((i) => [i.id, i.name]));
  const pick = (pickIds: readonly string[], on: boolean) =>
    onChange(setPicked(selected, pickIds, on, includes));

  // A folder is the shared PickFolder row (#9664), nested like the sidebars'
  // folder trees: the schedule and trigger connection pickers draw theirs the
  // same way.
  const renderNode = (node: PickNode) => {
    if (node.kind === "folder") {
      const { folder, itemIds, children } = node;
      return (
        <PickFolder
          key={`folder-${folder.id}`}
          name={folder.name}
          total={itemIds.length}
          ticked={itemIds.filter((id) => selected.has(id)).length}
          onCheckedChange={(on) => pick(itemIds, on)}
          checkboxLabel={`Select folder ${folder.name}`}
          testIdPrefix={`${testIdPrefix}-folder-${folder.id}`}
        >
          {children.map(renderNode)}
        </PickFolder>
      );
    }
    const { item } = node;
    return (
      <li key={item.id}>
        <label
          className="bulk-ssh-import__row export-picker__row"
          data-testid={`${testIdPrefix}-row-${item.id}`}
        >
          <Checkbox
            checked={selected.has(item.id)}
            onCheckedChange={(on) => pick([item.id], on)}
            aria-label={`Select ${item.name}`}
            data-testid={`${testIdPrefix}-check-${item.id}`}
          />
          <span className="ssh-config-import__row-text">
            <span className="ssh-config-import__row-name">{item.name}</span>
            {item.detail && <span className="export-picker__detail">{item.detail}</span>}
          </span>
        </label>
      </li>
    );
  };

  return (
    <div className="export-picker" data-testid={testIdPrefix}>
      <PickAllHeader
        total={ids.length}
        ticked={ticked}
        onCheckedChange={(on) => pick(ids, on)}
        noun={noun}
        testIdPrefix={testIdPrefix}
      />
      {missing.length > 0 && (
        <Callout
          tone="warning"
          data-testid={`${testIdPrefix}-missing`}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => pick(missing, true)}
              data-testid={`${testIdPrefix}-add-missing`}
            >
              Add {missing.length === 1 ? "it" : "them"}
            </Button>
          }
        >
          Not ticked, but run by a ticked {noun.one}:{" "}
          {missing.map((id) => `“${names.get(id)}”`).join(", ")}. Without{" "}
          {missing.length === 1 ? "it" : "them"} that step does not work on the other computer.
        </Callout>
      )}
      <ul
        className="ssh-config-import__list export-picker__list"
        data-testid={`${testIdPrefix}-list`}
      >
        {tree.map(renderNode)}
      </ul>
    </div>
  );
}
