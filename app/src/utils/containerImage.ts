/**
 * The image a new-container Docker connection pulls (#8754), named in the
 * heading of a pull that failed. Derived from the tab's config like the rest
 * of the connect overlay's identity: a direct Docker connection, or an
 * agent-hosted session whose inner type is Docker.
 */
export function containerImageOf(config: { type: string; config?: unknown }): string | undefined {
  const inner = (config.config ?? {}) as Record<string, unknown>;
  const sessionType = config.type === "remote-session" ? inner.sessionType : config.type;
  if (sessionType !== "docker" || inner.containerMode === "existing") return undefined;
  const image = typeof inner.image === "string" ? inner.image.trim() : "";
  return image !== "" ? image : undefined;
}
