import { splitAddress } from "./addressParts";

interface AddressTextProps {
  text: string;
}

/** How many last characters of a host always stay, beside the port. */
const HOST_TAIL = 3;

/**
 * An address on one line that fits a narrow row (#6326): when it does not fit,
 * only its host loses its middle, with an ellipsis; the scheme and the port
 * (and any path) stay whole, so the port is always readable. The whole text
 * stays in the DOM for selecting and for a screen reader.
 */
export function AddressText({ text }: AddressTextProps) {
  const { scheme, host, rest } = splitAddress(text);
  const chars = Array.from(host);
  const cut = chars.length > HOST_TAIL * 2 ? chars.length - HOST_TAIL : chars.length;
  return (
    <span className="service-address">
      {scheme && <span className="service-address__fixed">{scheme}</span>}
      <span className="service-address__host" data-part="host">
        {chars.slice(0, cut).join("")}
      </span>
      {cut < chars.length && (
        <span className="service-address__fixed">{chars.slice(cut).join("")}</span>
      )}
      {rest && (
        <span className="service-address__fixed service-address__port" data-part="port">
          {rest}
        </span>
      )}
    </span>
  );
}
