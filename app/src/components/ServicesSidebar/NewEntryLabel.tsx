import type { NewServiceEntry } from "./newServiceEntries";

/** "Reach something through a server" with an example and the technical name. */
export function NewEntryLabel({ entry }: { entry: NewServiceEntry }) {
  return (
    <span className="services-sidebar__new-entry">
      <span>{entry.label}</span>
      <span className="services-sidebar__technical">
        {entry.example && <span>{entry.example} </span>}
        <span>{entry.technical}</span>
      </span>
    </span>
  );
}
