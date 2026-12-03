/**
 * The parts of a service address as its row lays them out (#6326): only the
 * host may lose its middle, the scheme before it and the port and path after
 * it always stay whole.
 */

/** An address split for the row. */
export interface AddressParts {
  /** `http://`, `socks5://`, ... or empty; never cut. */
  scheme: string;
  /** The host, `[::1]` with its brackets; the only part that may be cut. */
  host: string;
  /** `:port` and any path after the host; never cut. */
  rest: string;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Split `address` into its scheme, host and the rest (port and path). */
export function splitAddress(address: string): AddressParts {
  const scheme = SCHEME.exec(address)?.[0] ?? "";
  const after = address.slice(scheme.length);
  let end: number;
  if (after.startsWith("[")) {
    const close = after.indexOf("]");
    end = close < 0 ? after.length : close + 1;
  } else {
    const stop = after.search(/[:/]/);
    end = stop < 0 ? after.length : stop;
  }
  return { scheme, host: after.slice(0, end), rest: after.slice(end) };
}
