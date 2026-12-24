import { RefreshCw, Info } from "lucide-react";
import { Modal } from "@/components/ui";
import { RegionErrorBoundary } from "@/components/CrashScreens/RegionErrorBoundary";
import { useAppStore } from "@/store/appStore";
import { UpdateSettings } from "./UpdateSettings";
import { AboutSettings } from "./AboutSettings";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./OverlayViewPanel.css";

const VIEW_META = {
  updates: { label: "Updates", Icon: RefreshCw },
  about: { label: "About termiHub", Icon: Info },
} as const;

/** Modal that shows the Updates or About view, opened from the settings menu. */
export function OverlayViewPanel() {
  const overlayView = useAppStore((s) => s.overlayView);
  const closeOverlayView = useAppStore((s) => s.closeOverlayView);

  if (!overlayView) return null;

  const { label, Icon } = VIEW_META[overlayView];

  return (
    <Modal
      open={true}
      size="lg"
      onOpenChange={(open) => {
        if (!open) closeOverlayView();
      }}
      data-testid="overlay-view"
      title={
        <span className="overlay-view__title-row">
          <Icon size={ICON_SIZE.sm} className="overlay-view__icon" />
          {label}
        </span>
      }
    >
      {/* A crash in the view stays in this dialog; the panels keep running (#7018). */}
      <RegionErrorBoundary
        key={overlayView}
        title={`The ${label} view crashed`}
        hint="Your sessions and panels are still running."
        keepsFailingHint="This keeps failing: report it, then close this view."
        label={`overlay ${overlayView}`}
        testId="overlay-view-crash"
      >
        {/* The dialog title names the view, so the view drops its own heading (#8409). */}
        {overlayView === "updates" && <UpdateSettings showHeading={false} />}
        {overlayView === "about" && <AboutSettings />}
      </RegionErrorBoundary>
    </Modal>
  );
}
