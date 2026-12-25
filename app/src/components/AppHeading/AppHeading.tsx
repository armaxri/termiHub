import { useAppStore } from "@/store/appStore";
import { sidebarShown } from "@/store/slices/uiChromeSlice";
import { SIDEBAR_VIEW_TITLES } from "@/components/Sidebar/sidebarViewTitles";

/** The app's name, the first part of the window's heading. */
export const APP_NAME = "termiHub";

/**
 * The window's heading text: the app name and the active sidebar view
 * ("termiHub, Connections"), or the app name alone while the sidebar is
 * collapsed or hidden.
 */
export function appHeadingText(view: string | undefined): string {
  const title = view ? SIDEBAR_VIEW_TITLES[view] : undefined;
  return title ? `${APP_NAME}, ${title}` : APP_NAME;
}

/**
 * The window's one `h1` (#8594), visually hidden: heading navigation starts at
 * it, then reaches the sidebar's title and the open editor's or Settings'
 * title (`h2`).
 */
export function AppHeading() {
  const view = useAppStore((s) =>
    !sidebarShown(s) || !s.layoutConfig.sidebarVisible ? undefined : s.sidebarView
  );
  return (
    <h1 className="sr-only" data-testid="app-heading">
      {appHeadingText(view)}
    </h1>
  );
}
