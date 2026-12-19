import { useMemo } from "react";
import { Folder } from "lucide-react";
import { Button, Checkbox } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import {
  buildPickTree,
  folderChecked,
  missingIncludes,
  setPicked,
  type PickFolder,
  type PickItem,
  type PickNode,
} from "@/utils/exportPick";
import "../Sidebar/BulkSshImportDialog.css";
import "./ExportPicker.css";

/** The noun of the list, for the count and the labels: "connection" / "connections". */
export interface PickNoun {
  one: string;
  many: string;
}

/** Props of {@link ExportPicker}. */
export interface ExportPickerProps {
  items: readonly PickItem[];
  /** The list's folders; a list without folders (workspaces) leaves it out. */
  folders?: readonly PickFolder[];
  /** The ticked item ids. */
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  /** What comes along when an item is ticked: the automations it runs (#8203). */
  includes?: (id: string) => readonly string[];
  noun: PickNoun;
  /** Prefix of the rows' test ids. */
  testIdPrefix: string;
}

function counted(n: number, noun: PickNoun): string {
  return `${n} ${n === 1 ? noun.one : noun.many}`;
}

/**
 * The one picker of the Settings exports (#8203): every item of a list with a
 * checkbox, in its folders, under a select-all box, the same rows as the import
 * previews. Everything starts ticked; a folder's box ticks all that is in it.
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

  const renderNode = (node: PickNode, depth: number) => {
    // Nested like the sidebars' folder trees.
    const indent = { paddingLeft: treeRowPaddingLeft(depth) };
    if (node.kind === "folder") {
      const { folder, itemIds, children } = node;
      return (
        <li key={`folder-${folder.id}`}>
          <label
            className="bulk-ssh-import__row export-picker__folder"
            style={indent}
            data-testid={`${testIdPrefix}-folder-${folder.id}`}
          >
            <Checkbox
              checked={folderChecked(itemIds, selected)}
              onCheckedChange={(on) => pick(itemIds, on)}
              aria-label={`Select folder ${folder.name}`}
              data-testid={`${testIdPrefix}-folder-check-${folder.id}`}
            />
            <Folder size={ICON_SIZE.sm} aria-hidden className="export-picker__folder-icon" />
            <span className="ssh-config-import__row-name">{folder.name}</span>
          </label>
          <ul className="export-picker__children">
            {children.map((c) => renderNode(c, depth + 1))}
          </ul>
        </li>
      );
    }
    const { item } = node;
    return (
      <li key={item.id}>
        <label
          className="bulk-ssh-import__row"
          style={indent}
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
      <div className="bulk-ssh-import__selectall">
        <Checkbox
          checked={ticked === 0 ? false : ticked === ids.length ? true : "indeterminate"}
          onCheckedChange={(on) => pick(ids, on)}
          disabled={ids.length === 0}
          aria-label={`Select all ${noun.many}`}
          data-testid={`${testIdPrefix}-select-all`}
        />
        <span className="bulk-ssh-import__selectall-label" data-testid={`${testIdPrefix}-count`}>
          {ticked} of {counted(ids.length, noun)} selected
        </span>
      </div>
      {missing.length > 0 && (
        <div className="export-picker__missing" data-testid={`${testIdPrefix}-missing`}>
          <span>
            Not ticked, but run by a ticked {noun.one}:{" "}
            {missing.map((id) => `“${names.get(id)}”`).join(", ")}. Without{" "}
            {missing.length === 1 ? "it" : "them"} that step does not work on the other computer.
          </span>
          <Button
            variant="link"
            size="sm"
            onClick={() => pick(missing, true)}
            data-testid={`${testIdPrefix}-add-missing`}
          >
            Add {missing.length === 1 ? "it" : "them"}
          </Button>
        </div>
      )}
      <ul
        className="ssh-config-import__list export-picker__list"
        data-testid={`${testIdPrefix}-list`}
      >
        {tree.map((node) => renderNode(node, 0))}
      </ul>
    </div>
  );
}
