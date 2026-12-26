import { useEffect, useId, useState } from "react";
import { ConfirmDialog, Field, NumberInput } from "@/components/ui";
import { t } from "@/i18n/catalog";
import { parseBaudRate } from "@/services/serialLine";
import { switchBaudRate, useBaudRatePrompt } from "@/services/serialBaudRate";

/**
 * The "Custom rate…" dialog of a serial tab's baud rate menus (#6931): one
 * number field, validated to a positive whole number, that switches the open
 * port to the typed rate. Opened through {@link useBaudRatePrompt}, since the
 * menu that offers it has closed by then; mounted once, in the status bar.
 */
export function SerialBaudRateDialog() {
  const tab = useBaudRatePrompt((s) => s.tab);
  const close = useBaudRatePrompt((s) => s.close);
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const inputId = useId();

  useEffect(() => {
    if (tab) {
      setText("");
      setTouched(false);
    }
  }, [tab]);

  const rate = parseBaudRate(text);
  const error = touched && rate === null ? t("baudRate.invalid") : undefined;

  return (
    <ConfirmDialog
      confirmVariant="primary"
      open={tab !== null}
      title={t("serialLine.baudRate.dialogTitle")}
      confirmLabel={t("serialLine.baudRate.dialogConfirm")}
      confirmDisabled={rate === null}
      testIdBase="serial-baud-dialog"
      onConfirm={async () => {
        if (!tab || rate === null) return;
        close();
        await switchBaudRate(tab, rate);
      }}
      onCancel={close}
    >
      <Field label={t("baudRate.customLabel")} htmlFor={inputId} error={error}>
        <NumberInput
          id={inputId}
          autoFocus
          min={1}
          step={1}
          inputMode="numeric"
          value={text === "" || Number.isNaN(Number(text)) ? "" : Number(text)}
          onValueChange={(v) => {
            setTouched(true);
            setText(v === "" ? "" : String(v));
          }}
          placeholder={t("baudRate.customPlaceholder")}
          error={!!error}
          data-testid="serial-baud-dialog-input"
        />
      </Field>
    </ConfirmDialog>
  );
}
