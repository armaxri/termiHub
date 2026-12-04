import { SHORT_HOST_CHARS } from "@/utils/middleTruncation";
import { splitAddress } from "./addressParts";

interface AddressTextProps {
  text: string;
}

/** How many last characters of a host always stay, beside the port. */
const HOST_TAIL = 3;

/**
 * An address on one line that fits a narrow row (#6326): when it does not fit,
 * only its host loses its middle, with an ellipsis; the scheme and the port
 * (and any path) stay whole. A short host is never cut (#6388): its scheme is
 * dropped instead — whole, never cut to a stub — so the port is always
 * readable. The whole text
 * stays in the DOM for selecting and for a screen reader.
 */
export function AddressText({ text }: AddressTextProps) {
  const { scheme, host, rest } = splitAddress(text);
  const chars = Array.from(host);
  // A short host is never cut (#6388): `192.1….20` names nothing. Only its
  // scheme may give way then.
  const short = chars.length < SHORT_HOST_CHARS;
  const cut = !short && chars.length > HOST_TAIL * 2 ? chars.length - HOST_TAIL : chars.length;
  return (
    <span className={`service-address${short && scheme ? " service-address--whole-scheme" : ""}`}>
      {scheme && (
        <span
          className={short ? "service-address__scheme" : "service-address__fixed"}
          data-part="scheme"
        >
          {scheme}
        </span>
      )}
      <span className={short ? "service-address__fixed" : "service-address__host"} data-part="host">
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
