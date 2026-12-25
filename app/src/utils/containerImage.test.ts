import { describe, it, expect } from "vitest";
import { containerImageOf } from "./containerImage";

describe("containerImageOf (#8754)", () => {
  it("names a new-container Docker connection's image", () => {
    expect(containerImageOf({ type: "docker", config: { image: " ubuntu:22.04 " } })).toBe(
      "ubuntu:22.04"
    );
    expect(
      containerImageOf({
        type: "remote-session",
        config: { sessionType: "docker", image: "alpine" },
      })
    ).toBe("alpine");
  });

  it("names none for an existing container, a blank image or another type", () => {
    expect(
      containerImageOf({ type: "docker", config: { containerMode: "existing", image: "x" } })
    ).toBeUndefined();
    expect(containerImageOf({ type: "docker", config: { image: "  " } })).toBeUndefined();
    expect(containerImageOf({ type: "ssh", config: { image: "x" } })).toBeUndefined();
    expect(containerImageOf({ type: "docker" })).toBeUndefined();
  });
});
