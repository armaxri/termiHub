import type { OpenTabPlace } from "@/store/openTabPlaces";
import type { TabStatus } from "@/utils/tabStatus";
import { STATUS_LABELS } from "@/components/Terminal/tabStatusIcons";
import { TabStatusMark } from "@/components/Terminal/TabStatusMark";
import { PaletteTarget } from "./PaletteTarget";

/** Props of {@link OpenTabTrail}. */
interface OpenTabTrailProps {
  place: OpenTabPlace;
  /** Its session's status mark, if it has a session. */
  status: TabStatus | undefined;
  /** Where it is, in words; empty when there is nothing to tell apart. */
  text: string;
}

/** An open tab row's end (#7930): where it is, its status mark, and "Tab". */
export function OpenTabTrail({ place, status, text }: OpenTabTrailProps): React.ReactElement {
  return (
    <>
      {text ? <PaletteTarget text={text} /> : null}
      {status ? (
        <TabStatusMark
          status={status}
          label={STATUS_LABELS[status]}
          testId={`command-palette-tab-status-${place.tab.id}`}
          className="command-palette__tab-status"
        />
      ) : null}
      <span className="command-palette__type">Tab</span>
    </>
  );
}
