import { useEffect, useId, useState } from "react";
import {
  BreakableToken,
  Button,
  Disclosure,
  Modal,
  PickAllHeader,
  PickList,
  PickRow,
  pickActionLabel,
} from "@/components/ui";
import { runPreview } from "@/components/Automations/runPreview";
import { useScheduleLabels } from "@/components/Schedules/useScheduleLabels";
import { dismissRestoredOff } from "@/services/api";
import { useAppStore } from "@/store/appStore";
import type { Automation } from "@/types/generated/Automation";
import type { RestoredStart } from "@/types/backup";
import { errorMessage } from "@/utils/errorMessage";
import { startKey, startKind, startLines } from "@/utils/restoredStarts";
import { showExactly } from "@/utils/showExactly";
import { turnOnRestored } from "./turnOnRestored";
import "./RestoredOff.css";

export interface RestoredOffDialogProps {
  open: boolean;
  /** What the restore left switched off. */
  entries: RestoredStart[];
  /** Closed for now: the list stays. */
  onLater: () => void;
  /** Dealt with: what could not be turned on is left. */
  onDone: (left: RestoredStart[]) => void;
}

/** Why "Turn on" is greyed while nothing is ticked, beside the button (#8366). */
const NOTHING_CHOSEN_TEXT = "Tick at least one entry to turn it on.";

/** Every step of an automation, a line each. */
function stepLines(automation: Automation | undefined, library: readonly Automation[]): string[] {
  return (automation?.steps ?? []).flatMap((step) => runPreview({ steps: [step] }, library));
}

/**
 * What the last restore left switched off (#6056): each entry with what would start it
 * and what it does, nothing ticked, and one action that turns on what was read.
 * The shared {@link PickAllHeader} over the rows ticks or clears them all (#8547).
 */
export function RestoredOffDialog({ open, entries, onLater, onDone }: RestoredOffDialogProps) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /** Why an entry stays off, by its key: shown on its own row (#8366). */
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const nothingChosenId = useId();
  const library = useAppStore((s) => s.automations);
  const schedules = useAppStore((s) => s.schedules);
  const labels = useScheduleLabels();

  useEffect(() => {
    setChosen(new Set());
    setErrors(new Map());
  }, [open]);

  const rows = entries.map((entry) => {
    const schedule =
      entry.section === "schedules" ? schedules.find((s) => s.id === entry.id) : undefined;
    const automationId = entry.section === "automations" ? entry.id : schedule?.action.automationId;
    const targets = schedule ? labels.targets(schedule.targets) : null;
    return {
      entry,
      key: startKey(entry),
      hosts: targets?.hosts ?? [],
      gone: schedule ? (labels.blockedReason(schedule) ?? null) : null,
      connects: schedule?.connectIfNeeded === true,
      steps: stepLines(
        library.find((a) => a.id === automationId),
        library
      ),
    };
  });

  const toggle = (key: string, on: boolean) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  const turnOn = async () => {
    const failed: RestoredStart[] = [];
    const reasons = new Map<string, string>();
    for (const entry of entries.filter((e) => chosen.has(startKey(e)))) {
      try {
        await turnOnRestored(entry);
      } catch (err) {
        failed.push(entry);
        reasons.set(startKey(entry), errorMessage(err));
      }
    }
    setErrors(reasons);
    if (failed.length > 0) {
      setChosen(new Set());
      // What was turned on is not listed any more; the rest stays to be decided.
      const on = new Set(
        entries.filter((e) => chosen.has(startKey(e)) && !failed.includes(e)).map(startKey)
      );
      onDone(entries.filter((e) => !on.has(startKey(e))));
      throw new Error(
        failed
          .map((e) => `“${showExactly(e.name)}” stays off: ${reasons.get(startKey(e))}`)
          .join(" ")
      );
    }
    await dismissRestoredOff();
    onDone([]);
  };

  const keepOff = async () => {
    await dismissRestoredOff();
    onDone([]);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onLater();
      }}
      title="Restored, switched off"
      data-testid="restored-off-dialog"
      footer={
        <>
          {chosen.size === 0 && (
            <span
              className="ui-modal__foot-note"
              id={nothingChosenId}
              data-testid="restored-off-nothing-chosen"
            >
              {NOTHING_CHOSEN_TEXT}
            </span>
          )}
          <Button variant="secondary" onClick={keepOff} data-testid="restored-off-keep">
            Keep all off
          </Button>
          <Button
            variant="primary"
            onClick={turnOn}
            errorToast={false}
            disabled={chosen.size === 0}
            aria-describedby={chosen.size === 0 ? nothingChosenId : undefined}
            pendingLabel="Turning on…"
            data-testid="restored-off-turn-on"
          >
            {/* Counts what it acts on, like the startup prompt's "Reopen 4 selected";
                uncounted at zero, where the note says why it is off (#8439). */}
            {pickActionLabel("Turn on", chosen.size)}
          </Button>
        </>
      }
    >
      <div className="restored-off">
        <p className="restored-off__intro">
          These would start by themselves, so the restore switched them off on this computer. Tick
          what you want to run here; the rest stays off.
        </p>
        <PickAllHeader
          total={rows.length}
          ticked={rows.filter((r) => chosen.has(r.key)).length}
          onCheckedChange={(on) => setChosen(new Set(on ? rows.map((r) => r.key) : []))}
          noun={{ one: "entry", many: "entries" }}
          testIdPrefix="restored-off"
        />
        <PickList>
          {rows.map(({ entry, key, hosts, gone, connects, steps }) => {
            const reason = errors.get(key);
            return (
              <PickRow
                key={key}
                id={`restored-off-${key}`}
                checked={chosen.has(key)}
                onCheckedChange={(on) => toggle(key, on)}
                checkboxTestId={`restored-off-check-${key}`}
                data-testid={`restored-off-row-${key}`}
                name={<BreakableToken text={showExactly(entry.name)} />}
                kind={startKind(entry)}
                details={
                  <ul className="restored-off__starts">
                    {startLines(entry).map((line) => (
                      <li key={line}>
                        <BreakableToken text={line} />
                      </li>
                    ))}
                    {gone && (
                      <li data-testid={`restored-off-gone-${key}`}>
                        <BreakableToken text={gone} />
                      </li>
                    )}
                    {connects && <li>Connects to hosts that are not connected</li>}
                  </ul>
                }
                status={
                  reason === undefined
                    ? undefined
                    : {
                        // The failure on its own row, glyph and tone included (#8366).
                        kind: "error",
                        role: "alert",
                        testId: `restored-off-error-${key}`,
                        message: (
                          <>
                            <span className="sr-only">{`“${showExactly(entry.name)}”: `}</span>
                            <BreakableToken text={`Stays off: ${reason}`} />
                          </>
                        ),
                      }
                }
              >
                {(steps.length > 0 || hosts.length > 1) && (
                  <Disclosure
                    className="restored-off__steps"
                    summary="What it does"
                    summaryProps={{ "data-testid": `restored-off-steps-${key}` }}
                  >
                    {hosts.length > 1 && (
                      <p>
                        <BreakableToken text={`On ${hosts.map(showExactly).join(", ")}`} />
                      </p>
                    )}
                    <ol>
                      {steps.map((line, i) => (
                        <li key={i}>
                          <BreakableToken text={showExactly(line)} />
                        </li>
                      ))}
                    </ol>
                  </Disclosure>
                )}
              </PickRow>
            );
          })}
        </PickList>
      </div>
    </Modal>
  );
}
