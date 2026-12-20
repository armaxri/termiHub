import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { TabMark } from "@/utils/tabStatus";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import { TabStatusMark } from "@/components/Terminal/TabStatusMark";
import { PaletteTrail } from "./PaletteTrail";

/** Props of {@link OpenTabTrail}. */
interface OpenTabTrailProps {
  place: OpenTabPlace;
  /** Its session's status mark, if it has a session. */
  mark: TabMark | undefined;
  /** Where it is, in words; empty when there is nothing to tell apart. */
  text: string;
}

/** An open tab row's end (#7930): where it is, then its status mark and "Tab". */
export function OpenTabTrail({ place, mark, text }: OpenTabTrailProps): React.ReactElement {
  return (
    <PaletteTrail
      target={text}
      mark={
        mark ? (
          <TabStatusMark
            status={mark.status}
            endKind={mark.endKind}
            label={mark.label ?? STATUS_LABELS[mark.status]}
            testId={`command-palette-tab-status-${place.tab.id}`}
            className="command-palette__tab-status"
          />
        ) : null
      }
      kind="Tab"
    />
  );
}
