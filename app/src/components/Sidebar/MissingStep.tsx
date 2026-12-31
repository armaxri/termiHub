import "@/components/ServiceListItem/ServiceListItem.css";

/** Props of {@link MissingStep}. */
export interface MissingStepProps {
  /** What is missing, as one sentence ("… needs a saved SSH connection."). */
  needs: string;
  /** The step that makes it, as a link-styled button ("New connection"). */
  step: string;
  /** Runs the step. */
  onStep: () => void;
  /** Test hook of the step's button. */
  testId: string;
}

/**
 * What an empty area still needs, and the one step that makes it (#9987): the
 * sentence and a link-styled button after it, as the Services empty state first
 * said it. Every empty state that waits on something else uses this, so the
 * look and the wording pattern stay one.
 */
export function MissingStep({ needs, step, onStep, testId }: MissingStepProps) {
  return (
    <>
      {needs}{" "}
      <button type="button" className="service-row__next" onClick={onStep} data-testid={testId}>
        {step}
      </button>
    </>
  );
}
