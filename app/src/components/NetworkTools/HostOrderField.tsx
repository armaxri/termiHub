import type { HostOrder } from "./useHostOrder";
import { ResultsViewField } from "./ResultsViewField";

const ORDER_OPTIONS = [
  { value: "address", label: "Address" },
  { value: "response", label: "Response order" },
];

interface HostOrderFieldProps {
  /** Unique id for the trigger (label target). */
  id: string;
  order: HostOrder;
  onChange: (order: HostOrder) => void;
  "data-testid"?: string;
}

/**
 * "Order" control for Network Tools host lists (#5067): numeric address order
 * or the order hosts responded in. It changes only how the results are listed,
 * so it sits in the results bar above the table (#9811), not in the run form.
 */
export function HostOrderField({
  id,
  order,
  onChange,
  "data-testid": testId,
}: HostOrderFieldProps) {
  return (
    <ResultsViewField
      id={id}
      label="Order"
      value={order}
      options={ORDER_OPTIONS}
      onChange={(value) => onChange(value === "response" ? "response" : "address")}
      ariaLabel="Result order"
      data-testid={testId}
    />
  );
}
