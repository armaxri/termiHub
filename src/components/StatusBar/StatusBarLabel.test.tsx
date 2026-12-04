/** The status bar's name and count labels (#6390). */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StatusBarCount, StatusBarName } from "./StatusBarLabel";
import { hostWithoutUser } from "./StatusBar";

describe("StatusBarCount", () => {
  it("keeps the number outside the label, so a short form still shows it", () => {
    const html = renderToStaticMarkup(<StatusBarCount text="2 running · 1 error" />);
    expect(html).toBe(
      '<span class="status-bar__count">2</span> <span class="status-bar__label">running · 1 error</span>'
    );
  });

  it("is all label when there is no number first", () => {
    expect(renderToStaticMarkup(<StatusBarCount text="Schedules" />)).toBe(
      '<span class="status-bar__label">Schedules</span>'
    );
  });
});

describe("StatusBarName", () => {
  it("cuts a long name in its middle, keeping the domain end whole", () => {
    const html = renderToStaticMarkup(
      <StatusBarName text="build-server-in-the-frankfurt-datacenter.example.com" />
    );
    // One host rule app-wide (#6413): the registrable domain stays whole.
    expect(html).toContain('<span class="ui-truncate__tail">example.com</span>');
    expect(html).toContain("ui-truncate--middle");
  });

  it("cuts a host at a label boundary, like the SSH chip (#6415)", () => {
    const host = renderToStaticMarkup(
      <StatusBarName text="build-server-in-the-frankfurt-datacenter.example.com" host />
    );
    const ssh = renderToStaticMarkup(
      <StatusBarName
        text="SSH: deploy@build-server-in-the-frankfurt-datacenter.example.com:22"
        host
      />
    );
    expect(host).toContain('<span class="ui-truncate__tail">example.com</span>');
    expect(ssh).toContain('<span class="ui-truncate__tail">example.com:22</span>');
    // Its short form is the icon and the domain end, not a fragment of the head.
    expect(host).toContain("status-bar__label--host");
  });

  it("can leave its short form to a chip beside it that names the same host (#6415)", () => {
    const html = renderToStaticMarkup(
      <StatusBarName text="build-server-in-the-frankfurt-datacenter.example.com" host hideCompact />
    );
    expect(html).not.toContain("status-bar__label--shrink");
    expect(html).toContain("example.com");
  });

  it("leaves a short name in one piece", () => {
    expect(renderToStaticMarkup(<StatusBarName text="db-1" />)).toBe(
      '<span class="status-bar__label status-bar__label--shrink ui-truncate">db-1</span>'
    );
  });
});

describe("hostWithoutUser", () => {
  it("names the machine, not who signs in", () => {
    expect(hostWithoutUser("deploy@build-box.example.com")).toBe("build-box.example.com");
    expect(hostWithoutUser("build-box")).toBe("build-box");
  });
});
