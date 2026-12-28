import type { ReactNode } from "react";

import { Callout } from "@/components/ui";

/**
 * What the TCP fallback does, in the same words in Ping and Ping sweep (#8814).
 * The core probes port 80 (`TCP_FALLBACK_PORT` in `crates/core/src/network/ping.rs`).
 */
export const TCP_FALLBACK_NOTICE =
  "ICMP isn't allowed here, so termiHub times a TCP connection to port 80 instead. " +
  "A host that blocks port 80 looks unreachable.";

interface TcpFallbackNoticeProps {
  /** A tool-specific sentence after the shared notice. */
  children?: ReactNode;
  "data-testid"?: string;
}

/** The note a ping tool shows when its probes fell back to TCP: an info `Callout` (#9813). */
export function TcpFallbackNotice({ children, "data-testid": testId }: TcpFallbackNoticeProps) {
  return (
    <Callout tone="info" data-testid={testId}>
      {TCP_FALLBACK_NOTICE}
      {children ? <> {children}</> : null}
    </Callout>
  );
}
