import type { ReactNode } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppInfo } from "@/hooks/useAppInfo";
import { copyBuildInfo } from "@/services/helpActions";
import { buildInfoRows, type BuildInfoKey } from "@/services/helpLinks";
import { formatBuildDate } from "@/utils/formatters";
import { getPlatform } from "@/utils/platform";
import { BuildInfoRow } from "./BuildInfoRow";
import "./BuildInfoBlock.css";

/** Props for {@link BuildInfoBlock}. */
export interface BuildInfoBlockProps {
  /** Test id of the block; its rows are `<id>-<key>` unless a row test id names them. */
  "data-testid": string;
  /**
   * Test ids for single rows' values, kept stable for the system tests. They are
   * flat string props (not a map) so the test-id catalog scanner sees them.
   */
  versionTestId?: string;
  /** Test id of the build row's value. */
  buildTestId?: string;
  /** Test id of the build-date row's value. */
  buildDateTestId?: string;
  /** Test id of the Copy button; `<id>-copy` by default. */
  copyTestId?: string;
  /**
   * More rows in the same label column, as `BuildInfoRow`s (#8409). They show
   * after the build facts and are not copied.
   */
  children?: ReactNode;
}

/** Rows whose value is an identifier, shown in monospace (#8454). */
const IDENTIFIER_KEYS: ReadonlySet<BuildInfoKey> = new Set(["version", "build", "branch"]);

/**
 * The one build-info block (#7020): version, build, build date, branch and OS,
 * with the one Copy that copies exactly these rows (redacted on the way out
 * like everything else, #7017). About, Settings ▸ Updates and Report a problem
 * all show this block, so every screen shows and copies the same build facts.
 * The build date reads in the user's locale; Copy keeps the raw UTC time.
 */
export function BuildInfoBlock({
  "data-testid": testId,
  versionTestId,
  buildTestId,
  buildDateTestId,
  copyTestId,
  children,
}: BuildInfoBlockProps) {
  const rowTestIds: Partial<Record<BuildInfoKey, string>> = {
    version: versionTestId,
    build: buildTestId,
    buildDate: buildDateTestId,
  };
  const appInfo = useAppInfo();
  const platform = getPlatform();
  const rows = buildInfoRows(appInfo, platform);

  const shown = (key: BuildInfoKey, value: string) => {
    // Until the build info loads, its rows show a dash, not "unknown".
    if (!appInfo && key !== "os") return "—";
    if (key === "buildDate") return formatBuildDate(value) || value;
    return value;
  };

  return (
    <div className="build-info" data-testid={testId}>
      <dl className="build-info__rows">
        {rows.map((row) => (
          <BuildInfoRow
            key={row.key}
            label={row.label}
            identifier={IDENTIFIER_KEYS.has(row.key)}
            valueTestId={rowTestIds[row.key] ?? `${testId}-${row.key}`}
            title={row.key === "buildDate" && appInfo ? `${row.value} (commit time)` : undefined}
          >
            {shown(row.key, row.value)}
          </BuildInfoRow>
        ))}
        {children}
      </dl>
      <Button
        variant="secondary"
        size="sm"
        icon={<Copy size={ICON_SIZE.xs} />}
        onClick={() => copyBuildInfo(appInfo, platform)}
        errorToast={false}
        disabled={!appInfo}
        className="build-info__copy"
        data-testid={copyTestId ?? `${testId}-copy`}
      >
        Copy build info
      </Button>
    </div>
  );
}
