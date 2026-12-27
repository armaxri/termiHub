import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import type { newServiceGroups } from "./newServiceEntries";
import { NewEntryLabel } from "./NewEntryLabel";

/** The entries of the New menu as buttons, for a list without rows. */
export function NewButtons({ groups }: { groups: ReturnType<typeof newServiceGroups> }) {
  return (
    <div className="services-sidebar__start">
      {groups.map((group) => (
        <div key={group.id} className="services-sidebar__start-group">
          <span className="services-sidebar__start-label">{group.label}</span>
          {group.entries.map((entry) => (
            <Button
              key={entry.id}
              variant="secondary"
              fullWidth
              className="services-sidebar__start-button"
              icon={<entry.icon size={ICON_SIZE.sm} />}
              onClick={entry.open}
              data-testid={`services-empty-${entry.id}`}
            >
              <NewEntryLabel entry={entry} />
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
