import { RefreshCw, RotateCcw } from "lucide-react";
import type { PluginIndexError } from "@/types/plugin";
import { Button, Callout } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { errorMessage } from "@/utils/errorMessage";

/** Every `kind` the backend's `fetch_plugin_index` fails with (#9847). */
const PLUGIN_INDEX_ERROR_KINDS: ReadonlySet<string> = new Set<PluginIndexError["kind"]>([
  "unreachable",
  "signatureMissing",
  "signatureInvalid",
  "invalidIndex",
  "other",
]);

/** Type guard: whether a caught rejection is a structured {@link PluginIndexError}. */
export function isPluginIndexError(err: unknown): err is PluginIndexError {
  if (typeof err !== "object" || err === null) return false;
  const { kind, message } = err as { kind?: unknown; message?: unknown };
  return (
    typeof kind === "string" && PLUGIN_INDEX_ERROR_KINDS.has(kind) && typeof message === "string"
  );
}

/**
 * A caught index-load rejection as a typed {@link PluginIndexError}: a
 * structured backend error as is, anything else as `other` with its message.
 */
export function toPluginIndexError(err: unknown): PluginIndexError {
  return isPluginIndexError(err) ? err : { kind: "other", message: errorMessage(err) };
}

/** The reason line: the first line of the backend's cause, first letter capitalised. */
function reasonLine(message: string): string {
  const first = message.trim().split(/\r?\n/, 1)[0].trim();
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/** The host of a custom index URL, or the URL itself when it does not parse. */
function indexHost(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** The one next step that fits the cause of a failed index load. */
function nextStep(kind: PluginIndexError["kind"], customIndexUrl: string | null): string {
  if (kind === "signatureMissing" || kind === "signatureInvalid") {
    return "The index was refused because it could not be verified. Nothing was installed.";
  }
  if (customIndexUrl) return `Using a custom index: ${indexHost(customIndexUrl)}`;
  return "You can still install a plugin From file… or From URL….";
}

/** Props for {@link PluginIndexLoadError}. */
export interface PluginIndexLoadErrorProps {
  /** Why the index could not be loaded. */
  error: PluginIndexError;
  /** The saved custom index URL, or `null` when the default index is in use. */
  customIndexUrl: string | null;
  /** Load the index again. */
  onRetry: () => void;
  /** Clear the custom index URL and load the default index. */
  onUseDefault: () => void;
}

/**
 * A failed Browse… of the plugin index, in place (#9847): the shared failure
 * callout with the title "Couldn't load the plugin index", the backend's
 * reason under it, Retry, and the one next step that fits the typed cause — a
 * signature refusal says plainly that nothing was installed, a custom index
 * names its host and offers the default index, otherwise the From file / From
 * URL routes are pointed out.
 */
export function PluginIndexLoadError({
  error,
  customIndexUrl,
  onRetry,
  onUseDefault,
}: PluginIndexLoadErrorProps) {
  return (
    <Callout
      tone="danger"
      role="alert"
      title="Couldn't load the plugin index"
      data-testid="plugin-catalog-error"
      data-kind={error.kind}
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshCw size={ICON_SIZE.sm} />}
            onClick={onRetry}
            errorToast={false}
            data-testid="plugin-catalog-error-retry"
          >
            Retry
          </Button>
          {customIndexUrl && (
            <Button
              variant="ghost"
              size="sm"
              icon={<RotateCcw size={ICON_SIZE.sm} />}
              onClick={onUseDefault}
              errorToast={false}
              data-testid="plugin-catalog-error-use-default"
            >
              Use the default index
            </Button>
          )}
        </>
      }
    >
      <p data-testid="plugin-catalog-error-reason">{reasonLine(error.message)}</p>
      <p data-testid="plugin-catalog-error-step">{nextStep(error.kind, customIndexUrl)}</p>
    </Callout>
  );
}
