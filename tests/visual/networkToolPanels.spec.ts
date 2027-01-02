/**
 * The network-tool panels (#6479, #6502): ping, port scan, DNS lookup, ping
 * sweep, traceroute, open ports and Wake-on-LAN, idle, running, with results
 * and failed, at 800x600 and 1280x800, dark and light. Each run button ends
 * its field row, after the last input, and each tool tab shows the tool's own
 * icon, never the terminal's. Screenshots and
 * `index.json` land in screens/network-tools/ for review.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./visualTest";

import type { VisualHandle } from "./harness/visualHandle";
import type { VisualScenario } from "./harness/mockBackend";
import { auditLayout } from "./layoutAudit";
import { SCREENS } from "./surfaces";
import { styledPrimitiveClasses } from "./uiClasses";
import { parkPointer } from "./parkPointer";

declare global {
  interface Window {
    __visual: VisualHandle;
    __VISUAL_SCENARIO__?: VisualScenario;
  }
}

const STYLED_CLASSES = styledPrimitiveClasses();
const DIR = join(SCREENS, "network-tools");
const WINDOWS = [
  { width: 800, height: 600 },
  { width: 1280, height: 800 },
];
const THEMES = ["dark", "light"];
const id = (testId: string) => `[data-testid="${testId}"]`;
const TASK = "task-1";

const STATES = {
  "ping--idle": "Ping before a run: the host, interval and count, then Start.",
  "ping--running": "A ping in progress: replies so far, the live stats, and Stop.",
  "ping--results": "A finished ping: every reply, the latency graph and the closing stats.",
  "ping--stopped":
    "A ping the user stopped (#9810): the neutral 'Ping stopped after N replies' line where the running line was, and the closing stats.",
  "ping--error": "A ping that failed: host name not found, with a DNS lookup as the next step.",
  "port-scan--idle":
    "A port check before a run: its heading, Run on below it, host, ports, timeout and concurrency, then Start.",
  "port-scan--running":
    "A port check in progress: checked N of total with a bar, the ports found so far, and Stop.",
  "port-scan--results":
    "A finished port check: the whole port list in Ports, Order and Show above the results (#9811), open, closed and filtered ports, and the summary.",
  "port-scan--error":
    "A port check that failed: host name not found, with a DNS lookup as the next step.",
  "dns--idle":
    "A DNS lookup before a run: the name, record type and DNS server (system default), then Start.",
  "dns--results":
    "A DNS lookup's records with their TTLs and the query time; a long AAAA and a DKIM token wrap, so every TTL and row '…' stays in view at 800x600 (#9811); names break only at dots and colons (#10078).",
  "dns--error": "A DNS lookup that failed: the name does not exist.",
  "dns--no-records":
    "A DNS lookup whose name exists but has no record of the asked type (#8815): an empty answer with Try A / Try ANY.",
  "ping-sweep--idle":
    "A ping sweep before a run: range, timeout and concurrency, then Start; Order comes with the results (#9811).",
  "ping-sweep--running":
    "A ping sweep in progress: swept N of total with a bar, the hosts up so far, and Stop.",
  "ping-sweep--results": "A finished ping sweep: the hosts that answered, and the up/down summary.",
  "ping-sweep--error":
    "A ping sweep that failed: the range is not valid, the backend's reason naming the value, the range field marked.",
  "traceroute--idle": "A traceroute before a run: the host and max hops, then Start.",
  "traceroute--running":
    "A traceroute in progress: hop N of up to the limit with a bar, the hops so far, and Stop.",
  "traceroute--results":
    "A finished traceroute: named and unnamed routers, each name over its address and broken only at dots at 800x600 (#10078), a silent hop as No reply, and whether it reached the target.",
  "traceroute--no-reply": "A silent hop's No reply, focused: the note that silence is normal.",
  "traceroute--copied":
    "A finished traceroute after Copy (#7087): Copy beside Export flashes and confirms the copy.",
  "traceroute--row-menu":
    "A hop's menu (#7087): Copy address and Copy row above the tools it opens.",
  "dns--row-menu":
    "A DNS record's menu (#7087, #9812): Copy value and Copy row above Ping, Traceroute and Check ports on the address.",
  "dns--ip-hint":
    "An IP address asked for an A record (#9813): the failure, then the info callout saying to ask for its PTR record, with Try PTR as its action.",
  "ping-sweep--tcp-fallback":
    "A finished ping sweep whose probes fell back to TCP (#9813): the shared info callout explains the port 80 fallback above the results.",
  "dns--stopped":
    "A DNS lookup the user stopped (#9810): the neutral 'Lookup stopped' footer, no failure notice, and Start back.",
  "traceroute--error":
    "A traceroute that failed: host name not found, with a DNS lookup as the next step.",
  "open-ports--running": "Open ports while the first listing loads, right after the tab opens.",
  "open-ports--results":
    'The listening TCP and UDP ports with their processes, each row\'s "…" menu, and Export, Copy and Refresh.',
  "open-ports--exported":
    "Open ports just exported (#10200): the shared saved-file toast names the file, shows its path, and offers Open and the file-manager link.",
  "open-ports--export-failed":
    "Open ports whose export could not be saved (#10196): the shared failure toast “Couldn't export results” with the reason, the results still in view.",
  "open-ports--empty": "Open ports when nothing is listening.",
  "open-ports--partial":
    "Open ports listed without the rights to see every owner: the amber notice says some processes are hidden and why, the blank cells explain themselves, and the footer counts the hidden ones (#9211).",
  "open-ports--error":
    "Open ports when listing needs more rights: an amber notice that none can be listed on this computer, and a safe way on.",
  "wol--idle":
    "Wake-on-LAN before a send: MAC, broadcast and port, and the saved devices' first-use empty with Save current as its primary (#9739).",
  "wol--results": "Wake-on-LAN after a send: the sent confirmation and two saved devices.",
  "wol--row-hover":
    "A saved Wake-on-LAN device hovered: Wake and “…” show next to its name, in a list capped at the panel-list width (#9739).",
  "wol--row-menu":
    "A saved Wake-on-LAN device's row menu, opened from its “…”: Wake, Edit…, Rename, Duplicate, Move and Delete… (#9739).",
  "wol--delete-confirm":
    "The shared delete confirm for a saved Wake-on-LAN device, before the Undo toast (#9739).",
  "wol--error": "Wake-on-LAN when the send failed.",
  "http-monitor--error":
    "A new HTTP monitor that could not be saved: the shared failure notice naming the action, a plain sentence, Details and Retry, in view above Save and start (#8434).",
} as const;
type State = keyof typeof STATES;

const DNS_RESULT = {
  queryMs: 23,
  records: [
    { recordType: "A", name: "example.com", value: "93.184.215.14", ttl: 3600 },
    { recordType: "A", name: "example.com", value: "93.184.215.15", ttl: 3600 },
    {
      recordType: "AAAA",
      name: "example.com",
      value: "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
      ttl: 3600,
    },
    // One unbreakable token, like a DKIM key (#9811): it wraps, never widens the table.
    {
      recordType: "TXT",
      name: "selector1._domainkey.example.com",
      value:
        "v=DKIM1;k=rsa;p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu5GkQ8b1zX9vT3mJqW0yPmLhRk4sNfE2cVdA7tYgH",
      ttl: 300,
    },
  ],
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
}

/** Boot the app and open one tool's tab. */
async function boot(
  page: Page,
  theme: string,
  tool: string,
  scenario: Pick<VisualScenario, "answers" | "rejects" | "pending"> = {}
): Promise<void> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript((s) => {
    window.__VISUAL_SCENARIO__ = { populated: true, ...s };
  }, scenario);
  await page.goto("/tests/visual/harness/index.html");
  await page.waitForFunction(() => window.__visual !== undefined);
  await page.locator(id("sidebar")).waitFor();
  await page.evaluate(
    ({ t, tool: name }) => {
      const store = window.__visual.store.getState() as unknown as {
        setSidebarView(view: string): void;
        openNetworkDiagnosticTab(tool: string): void;
      };
      store.setSidebarView("network-tools");
      store.openNetworkDiagnosticTab(name);
      window.__visual.applyTheme(t);
    },
    { t: theme, tool }
  );
  await page.locator(id(`network-diagnostic-${tool}`)).waitFor();
  await settle(page);
}

async function emit(page: Page, event: string, payload: unknown): Promise<void> {
  await page.evaluate(([e, p]) => window.__visual.emit(e as string, p), [event, payload]);
}

/**
 * Every row's last short cell and its "…" sit inside the results pane (#9811):
 * the table fits, so nothing hides behind a sideways scroll.
 */
async function expectRowsInPane(page: Page, prefix: string, lastKey: string): Promise<void> {
  const report = await page.evaluate(
    ({ prefix: p, lastKey: key }) => {
      const wrapper = document.querySelector(".network-panel__table-wrapper");
      if (!wrapper) return ["no results table"];
      const pane = wrapper.getBoundingClientRect();
      const problems: string[] = [];
      if (wrapper.scrollWidth > wrapper.clientWidth + 1) {
        problems.push(`table ${wrapper.scrollWidth}px wider than pane ${wrapper.clientWidth}px`);
      }
      const rows = document.querySelectorAll(`tr[data-testid^="${p}-"]`);
      if (rows.length === 0) problems.push("no rows");
      rows.forEach((row, i) => {
        const cells = row.querySelectorAll("td");
        const columnIndex = [...document.querySelectorAll(".network-panel__table thead th")]
          .map((th) => th.textContent)
          .indexOf(key);
        const cell = cells[columnIndex];
        const more = row.querySelector(`[data-testid="row-actions-${p}-${i}"]`);
        for (const [name, el] of [
          [key, cell],
          ["…", more],
        ] as const) {
          if (!el) {
            problems.push(`row ${i}: no ${name}`);
            continue;
          }
          const box = el.getBoundingClientRect();
          if (box.left < pane.left - 1 || box.right > pane.right + 1) {
            problems.push(`row ${i}: ${name} outside the pane`);
          }
        }
      });
      return problems;
    },
    { prefix, lastKey }
  );
  expect(report, `${prefix} rows fit the pane`).toEqual([]);
}

/** A text field shows its whole value, nothing cut at the right edge (#9811). */
async function expectWholeValue(page: Page, selector: string): Promise<void> {
  const cut = await page
    .locator(selector)
    .evaluate((input: HTMLInputElement) => input.scrollWidth > input.clientWidth);
  expect(cut, `${selector} shows its whole value`).toBe(false);
}

/** Tab from a panel's last field reaches its run button (#6479). */
async function expectTabReachesRun(page: Page, last: string, run: string): Promise<void> {
  await page.locator(last).focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(run)).toBeFocused();
}

/** Every field of the panel's form comes before its run button (#6479). */
async function expectRunAfterFields(page: Page, run: string): Promise<void> {
  const ordered = await page.evaluate((runSelector) => {
    const button = document.querySelector(runSelector);
    const fields = document.querySelectorAll(
      ".network-panel__form input, .network-panel__form [role='combobox']"
    );
    if (!button || fields.length === 0) return false;
    return [...fields].every(
      (field) => field.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    );
  }, run);
  expect(ordered, `${run} follows every field`).toBe(true);
  // On this computer the run location never holds Start back (#8337): no
  // offline notice, no run-location block.
  await expect(page.locator(run)).not.toHaveAttribute("data-blocked", "run-location");
  await expect(page.locator(".network-panel__runon .ui-pane-notice")).toHaveCount(0);
}

/**
 * A failed tool shows a heading and one next step, with the raw text behind a
 * collapsed Details (#6836).
 */
async function expectErrorStep(
  page: Page,
  tool: string,
  heading: string,
  step: string
): Promise<void> {
  await expect(page.locator(".network-error__heading")).toHaveText(heading);
  await expectFailureGlyph(page);
  await expect(page.locator(id(`${tool}-error-step`))).toHaveText(step);
  await expect(page.locator(id(`${tool}-error-details`))).not.toHaveAttribute("open", "");
}

/**
 * The tool's tab carries its run mark (#8438): every network tool reports its
 * run to the tab strip, so a failed run is seen from a background tab. `null`
 * means no mark (a finished run's mark goes once its shown tab is seen).
 */
async function expectToolTabMark(page: Page, mark: "failed" | null): Promise<void> {
  const dot = page.locator('[data-testid=tab-bar] [data-testid^="tab-state-dot-"]');
  if (mark) await expect(dot).toHaveClass(new RegExp(`tab__state-dot--${mark}`));
  else await expect(dot).toHaveCount(0);
}

/**
 * A failed tool's notice is the shared notice with the failure octagon in the
 * failure tone (#8338), not a one-off banner.
 */
async function expectFailureGlyph(page: Page): Promise<void> {
  const notice = page.locator(".network-error .ui-pane-notice--error");
  await expect(notice).toBeVisible();
  await expect(notice.locator("svg.lucide-octagon-x.ui-meaning-tone--failure")).toHaveCount(1);
}

/** The tool's tab shows a lucide icon of its own, not a connection icon. */
async function expectToolIcon(page: Page, cls: string): Promise<void> {
  const icon = page.locator(".tab--active [data-testid^='tab-icon-']");
  await expect(icon).toHaveAttribute("class", new RegExp(cls));
}

const ping = (seq: number, latencyMs: number | null) => ({
  taskId: TASK,
  result: {
    seq,
    latencyMs,
    ttl: latencyMs === null ? null : 56,
    timedOut: latencyMs === null,
    tcpFallback: false,
  },
});
const LATENCIES = [12.4, 13.1, 11.8, null, 14.6, 12.9, 13.3, 12.2];

const scan = (port: number, state: string, latencyMs: number | null = null) => ({
  taskId: TASK,
  host: "192.168.1.10",
  port,
  state,
  latencyMs,
});
const PORTS = [
  scan(22, "open", 1.2),
  scan(80, "open", 0.9),
  scan(443, "open", 1.1),
  scan(3306, "closed"),
  scan(8080, "filtered"),
];

const sweep = (host: string, latencyMs: number, hostname: string | null = null) => ({
  taskId: TASK,
  host,
  latencyMs,
  hostname,
});
const SWEEP = [
  sweep("192.168.1.1", 0.8, "router.lan"),
  sweep("192.168.1.10", 1.4, "nas.lan"),
  sweep("192.168.1.23", 3.2),
  sweep("192.168.1.42", 12.7, "printer.lan"),
  sweep("192.168.1.77", 2.1),
];

type Rtt = number | null;
const hop = (n: number, ip: string | null, rttMs: [Rtt, Rtt, Rtt], host: string | null = null) => ({
  taskId: TASK,
  hop: { hop: n, ip, host, rttMs },
});
// Named and unnamed routers and a silent hop (#6835).
const HOPS = [
  hop(1, "192.168.1.1", [0.9, 0.8, 1.0], "fritz.box"),
  hop(2, "10.20.0.1", [7.4, 7.9, 7.2]),
  hop(3, null, [null, null, null]),
  hop(4, "72.14.215.85", [14.1, 13.8, 14.6], "ae-12.core1.fra.isp.example.net"),
  hop(5, "93.184.215.14", [21.3, 20.9, 21.8]),
];

const OPEN_PORTS = {
  ports: [
    { protocol: "TCP", localAddr: "0.0.0.0:22", pid: 412, process: "sshd" },
    { protocol: "TCP", localAddr: "127.0.0.1:5432", pid: 1881, process: "postgres" },
    { protocol: "TCP", localAddr: "[::]:8080", pid: 30412, process: "node" },
    { protocol: "UDP", localAddr: "0.0.0.0:5353", pid: 288, process: "mDNSResponder" },
    { protocol: "UDP", localAddr: "0.0.0.0:68", pid: null, process: null },
  ],
  partial: null,
};

/** A listing without root on Linux: other users' owners are hidden (#9211). */
const OPEN_PORTS_PARTIAL = {
  ports: [
    { protocol: "TCP", localAddr: "0.0.0.0:22", pid: null, process: null },
    { protocol: "TCP", localAddr: "127.0.0.1:5432", pid: null, process: null },
    { protocol: "TCP", localAddr: "[::]:8080", pid: 30412, process: "node" },
  ],
  partial: { reason: "otherUsersProcessesHidden", user: "arne", hiddenOwners: 2 },
};

const WOL_DEVICES = [
  {
    id: "wol-1",
    name: "Office NAS",
    mac: "AA:BB:CC:DD:EE:01",
    broadcast: "192.168.1.255",
    port: 9,
  },
  {
    id: "wol-2",
    name: "Workstation",
    mac: "AA:BB:CC:DD:EE:02",
    broadcast: "255.255.255.255",
    port: 9,
  },
];

test.beforeAll(() => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    join(DIR, "index.json"),
    `${JSON.stringify(
      Object.entries(STATES).map(([name, situation]) => ({
        name,
        situation,
        screenshots: WINDOWS.flatMap((w) =>
          THEMES.map((theme) => `${name}--${w.width}x${w.height}--${theme}.png`)
        ),
      })),
      null,
      2
    )}\n`
  );
});

for (const viewport of WINDOWS) {
  const size = `${viewport.width}x${viewport.height}`;
  for (const theme of THEMES) {
    test.describe(`network tools at ${size}, ${theme}`, () => {
      test.use({ viewport });

      async function shot(page: Page, state: State): Promise<void> {
        await settle(page);
        await page.screenshot({ path: join(DIR, `${state}--${size}--${theme}.png`) });
        const issues = await page.evaluate(auditLayout, {
          // The HTTP monitor page is the service editors' shell (#9934).
          root: state.startsWith("http-monitor") ? id("http-monitor-panel") : ".network-panel",
          styledClasses: STYLED_CLASSES,
        });
        expect.soft(issues, state).toEqual([]);
      }

      async function startPing(page: Page): Promise<void> {
        await boot(page, theme, "ping", { answers: { network_ping_start: TASK } });
        await page.locator(id("ping-host")).fill("example.com");
        await page.locator(id("ping-start")).click();
        await page.locator(id("ping-stop")).waitFor();
      }

      test("ping", async ({ page }) => {
        await boot(page, theme, "ping");
        await expectToolIcon(page, "lucide-activity");
        await expectRunAfterFields(page, id("ping-start"));
        // Tab from the last field reaches Start (#6479).
        await page.locator(id("ping-host")).fill("example.com");
        await page.locator(id("ping-count")).focus();
        await page.keyboard.press("Tab");
        await expect(page.locator(id("ping-start"))).toBeFocused();
        await page.locator(id("ping-host")).focus();
        await shot(page, "ping--idle");
      });

      test("ping running and finished", async ({ page }) => {
        await startPing(page);
        for (const [i, ms] of LATENCIES.slice(0, 5).entries()) {
          await emit(page, "network-ping-result", ping(i + 1, ms));
        }
        await expect(page.locator(id("ping-stats"))).toBeVisible();
        await shot(page, "ping--running");
        for (const [i, ms] of LATENCIES.slice(5).entries()) {
          await emit(page, "network-ping-result", ping(i + 6, ms));
        }
        await emit(page, "network-ping-complete", {
          taskId: TASK,
          canceled: false,
          stats: {
            sent: 8,
            received: 7,
            lossPercent: 12.5,
            minMs: 11.8,
            avgMs: 12.9,
            maxMs: 14.6,
            jitterMs: 0.8,
          },
        });
        await expect(page.locator(id("ping-start"))).toBeVisible();
        // #8340: the lost reply's dashed marker is named in the legend.
        await expect(page.locator(id("latency-chart-drop-key"))).toHaveText("Lost reply");
        await shot(page, "ping--results");
      });

      test("ping stopped", async ({ page }) => {
        await startPing(page);
        for (const [i, ms] of LATENCIES.slice(0, 4).entries()) {
          await emit(page, "network-ping-result", ping(i + 1, ms));
        }
        await page.locator(id("ping-stop")).click();
        await emit(page, "network-ping-complete", {
          taskId: TASK,
          canceled: true,
          stats: {
            sent: 4,
            received: 4,
            lossPercent: 0,
            minMs: 11.8,
            avgMs: 12.6,
            maxMs: 13.4,
            jitterMs: 0.6,
          },
        });
        await expect(page.locator(id("ping-stopped"))).toHaveText("Ping stopped after 4 replies");
        await expect(page.locator(id("ping-start"))).toBeVisible();
        await shot(page, "ping--stopped");
      });

      test("ping failed", async ({ page }) => {
        await startPing(page);
        await emit(page, "network-ping-error", {
          taskId: TASK,
          error: "Could not resolve host nowhere.invalid",
        });
        await expect(page.locator(id("ping-error-details"))).toContainText("Could not resolve");
        await expectErrorStep(page, "ping", "Host name not found", "Look up the name");
        await shot(page, "ping--error");
      });

      async function startScan(page: Page): Promise<void> {
        await boot(page, theme, "port-scanner", { answers: { network_port_scan: TASK } });
        await page.locator(id("port-scanner-host")).fill("192.168.1.10");
        await page.locator(id("port-scanner-ports")).fill("22,80,443,3306,8080");
        await page.locator(id("port-scanner-run")).click();
        await expect(page.locator(id("port-scanner-run"))).toHaveCount(0);
      }

      test("port scan", async ({ page }) => {
        await boot(page, theme, "port-scanner");
        await expectToolIcon(page, "lucide-scan-line");
        await expectRunAfterFields(page, id("port-scanner-run"));
        await page.locator(id("port-scanner-host")).focus();
        await shot(page, "port-scan--idle");
      });

      test("port scan running and finished", async ({ page }) => {
        await startScan(page);
        await emit(page, "network-scan-progress", { taskId: TASK, done: 0, total: 5 });
        for (const result of PORTS.slice(0, 2)) await emit(page, "network-scan-result", result);
        // #9210: how far the check is, as a count and a bar.
        await expect(page.locator(id("port-scanner-footer"))).toContainText("Checked 2 of 5");
        await expect(page.locator(id("port-scanner-progress"))).toBeVisible();
        await shot(page, "port-scan--running");
        for (const result of PORTS.slice(2)) await emit(page, "network-scan-result", result);
        await emit(page, "network-scan-complete", {
          taskId: TASK,
          summary: { total: 5, open: 3, closed: 1, filtered: 1, elapsedMs: 1840 },
        });
        await expect(page.locator(id("port-scanner-footer"))).toContainText("3 open");
        // The whole port list shows; Order and Show sit with the results (#9811).
        await expectWholeValue(page, id("port-scanner-ports"));
        for (const control of ["port-scanner-order", "port-scanner-show"]) {
          await expect(
            page.locator(`.network-panel__results-bar ${id(control)}`),
            `${control} in the results bar`
          ).toBeVisible();
          await expect(page.locator(`.network-panel__form ${id(control)}`)).toHaveCount(0);
        }
        await expectRowsInPane(page, "port-scanner-result", "Latency");
        await shot(page, "port-scan--results");
      });

      test("port scan failed", async ({ page }) => {
        await startScan(page);
        await emit(page, "network-scan-error", {
          taskId: TASK,
          error: "Could not resolve host nowhere.invalid",
        });
        await expect(page.locator(id("port-scanner-error-details"))).toContainText(
          "Could not resolve"
        );
        await expectErrorStep(page, "port-scanner", "Host name not found", "Look up the name");
        // Start began the run; it never claims the failed run worked (#6886).
        await expect(page.locator(id("port-scanner-run"))).not.toHaveClass(/ui-btn--success/);
        await shot(page, "port-scan--error");
      });

      test("dns", async ({ page }) => {
        await boot(page, theme, "dns-lookup", { answers: { network_dns_lookup: DNS_RESULT } });
        await expectToolIcon(page, "lucide-signpost");
        await expectRunAfterFields(page, id("dns-run"));
        await page.locator(id("dns-hostname")).fill("example.com");
        await shot(page, "dns--idle");
        await page.locator(id("dns-run")).click();
        await expect(page.locator(".network-panel")).toContainText("93.184.215.14");
        // A long AAAA and a DKIM token wrap: every TTL and "…" in view (#9811).
        await expectRowsInPane(page, "dns-result", "TTL");
        await shot(page, "dns--results");
        await page.locator(id("dns-result-0")).click({ button: "right" });
        await expect(page.locator(id("row-copy-dns-result-value"))).toBeVisible();
        // An address leads on to the host tools, under the copies (#9812).
        await expect(page.locator(id("row-action-dns-result-ping"))).toBeVisible();
        await expect(page.locator(id("row-action-dns-result-traceroute"))).toBeVisible();
        await expect(page.locator(id("row-action-dns-result-scan-ports"))).toBeVisible();
        await shot(page, "dns--row-menu");
      });

      test("dns stopped", async ({ page }) => {
        await boot(page, theme, "dns-lookup", { pending: ["network_dns_lookup"] });
        await page.locator(id("dns-hostname")).fill("example.com");
        await page.locator(id("dns-run")).click();
        // While it runs, Stop takes Start's place (#9810).
        await expect(page.locator(id("dns-run"))).toHaveCount(0);
        await page.locator(id("dns-cancel")).click();
        await expect(page.locator(id("dns-footer"))).toHaveText("Lookup stopped");
        await expect(page.locator(id("dns-lookup-error"))).toHaveCount(0);
        await expect(page.locator(id("dns-run"))).toBeVisible();
        await shot(page, "dns--stopped");
      });

      test("dns failed", async ({ page }) => {
        await boot(page, theme, "dns-lookup", {
          rejects: { network_dns_lookup: "No records found for nowhere.invalid (NXDOMAIN)" },
        });
        await page.locator(id("dns-hostname")).fill("nowhere.invalid");
        await page.locator(id("dns-run")).click();
        await expect(page.locator(".network-error")).toContainText("NXDOMAIN");
        await expect(page.locator(".network-error__heading")).toHaveText("Name not found");
        await expect(page.locator(id("dns-lookup-error-step"))).toHaveCount(0);
        await expect(page.locator(id("dns-run"))).not.toHaveClass(/ui-btn--success/);
        await shot(page, "dns--error");
      });

      test("dns ip address asked for an address record", async ({ page }) => {
        await boot(page, theme, "dns-lookup", {
          rejects: { network_dns_lookup: "No records found for 8.8.8.8 (NXDOMAIN)" },
        });
        await page.locator(id("dns-hostname")).fill("8.8.8.8");
        await page.locator(id("dns-run")).click();
        // The shared info callout, its Try PTR in the actions (#9813).
        const hint = page.locator(id("dns-ip-hint"));
        await expect(hint).toHaveClass(/ui-callout--info/);
        await expect(hint.locator(`.ui-callout__actions ${id("dns-try-ptr")}`)).toBeVisible();
        await shot(page, "dns--ip-hint");
      });

      test("dns no records of that type", async ({ page }) => {
        await boot(page, theme, "dns-lookup", {
          answers: { network_dns_lookup: { records: [], queryMs: 9 } },
        });
        await page.locator(id("dns-hostname")).fill("github.com");
        await page.locator(id("dns-record-type")).click();
        await page.getByRole("option", { name: "AAAA", exact: true }).click();
        await page.locator(id("dns-run")).click();
        await expect(page.locator(id("dns-no-records"))).toContainText(
          "No AAAA records for github.com."
        );
        await expect(page.locator(".network-error")).toHaveCount(0);
        await expect(page.locator(id("dns-try-a"))).toBeVisible();
        await expect(page.locator(id("dns-try-any"))).toBeVisible();
        await shot(page, "dns--no-records");
      });

      async function startSweep(page: Page): Promise<void> {
        await boot(page, theme, "ping-sweep", { answers: { network_ping_sweep: TASK } });
        await page.locator(id("ping-sweep-host")).fill("192.168.1.0/24");
        await page.locator(id("ping-sweep-run")).click();
        await page.locator(id("ping-sweep-stop")).waitFor();
      }

      test("ping sweep", async ({ page }) => {
        await boot(page, theme, "ping-sweep");
        await expectToolIcon(page, "lucide-radar");
        await expectRunAfterFields(page, id("ping-sweep-run"));
        await page.locator(id("ping-sweep-host")).fill("192.168.1.0/24");
        // Order sits with the results (#9811): Concurrency ends the run form.
        await expect(page.locator(id("ping-sweep-order"))).toHaveCount(0);
        await expectTabReachesRun(page, id("ping-sweep-concurrency"), id("ping-sweep-run"));
        await page.locator(id("ping-sweep-host")).focus();
        await shot(page, "ping-sweep--idle");
      });

      test("ping sweep running and finished", async ({ page }) => {
        await startSweep(page);
        for (const result of SWEEP.slice(0, 3)) await emit(page, "network-sweep-result", result);
        await emit(page, "network-sweep-progress", { taskId: TASK, done: 96, total: 254 });
        // #9210: how far the sweep is, as a count and a bar.
        await expect(page.locator(id("ping-sweep-footer"))).toContainText("Swept 96 of 254 · 3 up");
        await expect(page.locator(id("ping-sweep-progress"))).toBeVisible();
        await shot(page, "ping-sweep--running");
        for (const result of SWEEP.slice(3)) await emit(page, "network-sweep-result", result);
        await emit(page, "network-sweep-complete", {
          taskId: TASK,
          canceled: false,
          summary: { total: 254, up: 5, down: 249, elapsedMs: 3120, tcpFallback: false },
        });
        await expect(page.locator(id("ping-sweep-footer"))).toContainText("5 up, 249 down");
        // #8339: Export beside Copy, and each responder's status as the shared state cell.
        await expect(page.locator(id("ping-sweep-export"))).toBeEnabled();
        await expect(
          page.locator(`${id("ping-sweep-result-0")} .network-result-state[data-state="up"] svg`)
        ).toBeVisible();
        await shot(page, "ping-sweep--results");
      });

      test("ping sweep fell back to tcp", async ({ page }) => {
        await startSweep(page);
        for (const result of SWEEP) await emit(page, "network-sweep-result", result);
        await emit(page, "network-sweep-complete", {
          taskId: TASK,
          canceled: false,
          summary: { total: 254, up: 5, down: 249, elapsedMs: 3120, tcpFallback: true },
        });
        // The fallback note is the shared info callout (#9813).
        await expect(page.locator(id("ping-sweep-tcp-fallback"))).toHaveClass(/ui-callout--info/);
        await shot(page, "ping-sweep--tcp-fallback");
      });

      test("ping sweep failed", async ({ page }) => {
        await startSweep(page);
        await emit(page, "network-sweep-error", {
          taskId: TASK,
          error: "Invalid range 192.168.1.0/24: no usable addresses on this interface",
        });
        // The reason names the value (#8338); the range field is marked.
        await expect(page.locator(".network-error__heading")).toHaveText("Check the input");
        await expect(page.locator(".network-error__text")).toHaveText(
          "Invalid range 192.168.1.0/24: no usable addresses on this interface"
        );
        await expectFailureGlyph(page);
        await expect(page.locator(id("ping-sweep-host"))).toHaveAttribute("aria-invalid", "true");
        await shot(page, "ping-sweep--error");
      });

      async function startTrace(page: Page): Promise<void> {
        await boot(page, theme, "traceroute", { answers: { network_traceroute: TASK } });
        await page.locator(id("traceroute-host")).fill("example.com");
        await page.locator(id("traceroute-run")).click();
        await expect(page.locator(id("traceroute-run"))).toHaveCount(0);
      }

      test("traceroute", async ({ page }) => {
        await boot(page, theme, "traceroute");
        await expectToolIcon(page, "lucide-route");
        await expectRunAfterFields(page, id("traceroute-run"));
        await page.locator(id("traceroute-host")).fill("example.com");
        // Export is disabled until there are hops, so Tab skips it to Start.
        await expectTabReachesRun(page, id("traceroute-max-hops"), id("traceroute-run"));
        await page.locator(id("traceroute-host")).focus();
        await shot(page, "traceroute--idle");
      });

      test("traceroute running and finished", async ({ page }) => {
        await startTrace(page);
        for (const result of HOPS.slice(0, 3)) await emit(page, "network-traceroute-hop", result);
        await expect(page.locator(id("traceroute-footer"))).toContainText(
          "Tracing… hop 3 of up to 30"
        );
        await expect(page.locator(id("traceroute-progress"))).toBeVisible();
        await shot(page, "traceroute--running");
        for (const result of HOPS.slice(3)) await emit(page, "network-traceroute-hop", result);
        await emit(page, "network-traceroute-complete", { taskId: TASK });
        await expect(page.locator(id("traceroute-footer"))).toHaveText(
          "Reached example.com in 5 hops · 21 ms round trip"
        );
        // The name, then its address on its own line (#10078).
        const router = page.locator(id("traceroute-hop-0-ip"));
        await expect(router.locator(".network-panel__router-name")).toHaveText("fritz.box");
        await expect(router.locator(".network-panel__router-ip")).toHaveText("192.168.1.1");
        await expect(page.locator(id("traceroute-hop-2-ip"))).toHaveText("No reply");
        await shot(page, "traceroute--results");
        await page.locator(`${id("traceroute-hop-2-ip")} .network-panel__no-reply`).focus();
        await expect(page.getByRole("tooltip")).toContainText("does not mean the route breaks");
        await shot(page, "traceroute--no-reply");
      });

      // Results can be copied (#7087): Copy beside Export, and a row's menu.
      test("traceroute copy", async ({ page }) => {
        await startTrace(page);
        for (const result of HOPS) await emit(page, "network-traceroute-hop", result);
        await emit(page, "network-traceroute-complete", { taskId: TASK });
        await expect(page.locator(id("traceroute-copy"))).toBeEnabled();
        await page.locator(id("traceroute-copy")).click();
        await expect(page.getByText("Copied the results")).toBeVisible();
        await shot(page, "traceroute--copied");
        await page.locator(id("traceroute-hop-0")).click({ button: "right" });
        await expect(page.locator(id("row-copy-traceroute-hop-address"))).toBeVisible();
        await expect(page.locator(id("row-copy-traceroute-hop-row"))).toBeVisible();
        await shot(page, "traceroute--row-menu");
      });

      test("traceroute failed", async ({ page }) => {
        await startTrace(page);
        await emit(page, "network-traceroute-error", {
          taskId: TASK,
          error: "Could not resolve host nowhere.invalid",
        });
        await expect(page.locator(id("traceroute-error-details"))).toContainText(
          "Could not resolve"
        );
        await expectErrorStep(page, "traceroute", "Host name not found", "Look up the name");
        await shot(page, "traceroute--error");
      });

      // Open ports lists on open, so it has no idle state: its first listing
      // is the running one. The mock holds that listing back to capture it.
      test("open ports loading", async ({ page }) => {
        await boot(page, theme, "open-ports", { pending: ["network_open_ports"] });
        await expectToolIcon(page, "lucide-ethernet-port");
        await expect(page.locator(id("open-ports-placeholder"))).toContainText("Listing");
        await shot(page, "open-ports--running");
      });

      test("open ports", async ({ page }) => {
        await boot(page, theme, "open-ports", { answers: { network_open_ports: OPEN_PORTS } });
        await expect(page.locator(".network-panel")).toContainText("mDNSResponder");
        await expect(page.locator(id("open-ports-refresh"))).toBeEnabled();
        // Export, Copy and each row's "…" menu, like every other tool (#9808).
        await expect(page.locator(id("open-ports-export"))).toBeEnabled();
        await expect(page.locator(id("open-ports-copy"))).toBeEnabled();
        await expect(page.locator(id("row-actions-open-ports-result-0"))).toBeVisible();
        await shot(page, "open-ports--results");
      });

      test("open ports exported", async ({ page }) => {
        await boot(page, theme, "open-ports", {
          answers: {
            network_open_ports: OPEN_PORTS,
            "plugin:dialog|save": "/Users/demo/Downloads/open-ports.csv",
            save_export_file: null,
          },
        });
        await page.locator(id("open-ports-export")).click();
        // The shared saved-file toast, naming the file (#10200).
        const saved = page.locator(id("network-export-saved"));
        await expect(saved).toContainText("Saved the results “open-ports.csv”");
        await expect(saved).toContainText("/Users/demo/Downloads/open-ports.csv");
        await expect(saved.locator(id("network-export-saved-show"))).toBeVisible();
        await parkPointer(page);
        await shot(page, "open-ports--exported");
      });

      test.describe("export failed", () => {
        // The failed export's toast is what this shot shows (#10196).
        test.use({ failureToastInShots: true });

        test("open ports export failed", async ({ page }) => {
          await boot(page, theme, "open-ports", {
            answers: {
              network_open_ports: OPEN_PORTS,
              "plugin:dialog|save": "/Volumes/Backup/open-ports.csv",
            },
            rejects: {
              save_export_file: "Permission denied: /Volumes/Backup is read-only",
            },
          });
          await page.locator(id("open-ports-export")).click();
          const failed = page.locator('[data-sonner-toast][data-type="error"]');
          await expect(failed).toContainText("Couldn't export results");
          await expect(page.locator(id("network-export-saved"))).toHaveCount(0);
          await expect(page.locator(".network-panel")).toContainText("mDNSResponder");
          await parkPointer(page);
          await shot(page, "open-ports--export-failed");
        });
      });

      test("open ports empty", async ({ page }) => {
        await boot(page, theme, "open-ports", {
          answers: { network_open_ports: { ports: [], partial: null } },
        });
        await expect(page.locator(".network-panel")).toContainText("0 listening ports");
        await shot(page, "open-ports--empty");
      });

      test("open ports partial", async ({ page }) => {
        await boot(page, theme, "open-ports", {
          answers: { network_open_ports: OPEN_PORTS_PARTIAL },
        });
        await expect(page.locator(id("open-ports-partial"))).toContainText(
          "Some processes are hidden"
        );
        await expect(page.locator(id("open-ports-footer"))).toHaveText(
          "3 listening ports (2 processes hidden)"
        );
        await shot(page, "open-ports--partial");
      });

      test("open ports failed", async ({ page }) => {
        await boot(page, theme, "open-ports", {
          rejects: { network_open_ports: "Permission denied reading the socket table" },
        });
        // The copy matches the screen (#8338): no list, none can be listed, a
        // permission limit is a warning, and no "run as administrator" advice.
        const notice = page.locator(".network-error .ui-pane-notice--warning");
        await expect(notice).toContainText("none can be listed");
        await expect(notice).not.toContainText("administrator");
        await expect(
          notice.locator("svg.lucide-triangle-alert.ui-meaning-tone--warning")
        ).toHaveCount(1);
        await expect(page.locator(id("open-ports-error-details"))).toContainText(
          "Permission denied"
        );
        // No "Click Refresh" placeholder under the error (#6836).
        await expect(page.locator(id("open-ports-placeholder"))).toHaveCount(0);
        await expectToolTabMark(page, "failed");
        await shot(page, "open-ports--error");
      });

      async function fillWol(page: Page): Promise<void> {
        await page.locator(id("wol-mac")).fill("AA:BB:CC:DD:EE:01");
        await page.locator(id("wol-broadcast")).fill("192.168.1.255");
      }

      test("wol", async ({ page }) => {
        await boot(page, theme, "wol", { answers: { network_wol_devices_list: [] } });
        await expectToolIcon(page, "lucide-power");
        await expectRunAfterFields(page, id("wol-send"));
        await fillWol(page);
        await expectTabReachesRun(page, id("wol-port"), id("wol-send"));
        // The shared first-use empty (#9739): what the list is for, and Save
        // current as its one primary.
        const empty = page.locator(id("wol-devices-empty"));
        await expect(empty).toBeVisible();
        await expect(empty).toContainText("No saved devices yet");
        await expect(empty.locator(id("wol-save-device"))).toHaveClass(/ui-btn--primary/);
        await expect(page.locator(id("wol-save-device"))).toHaveCount(1);
        await page.locator(id("wol-mac")).focus();
        await shot(page, "wol--idle");
      });

      /** Boots Wake-on-LAN with two saved devices and hovers the first. */
      async function hoverWolRow(page: Page): Promise<void> {
        await boot(page, theme, "wol", { answers: { network_wol_devices_list: WOL_DEVICES } });
        await fillWol(page);
        await page.locator(id("wol-device-row-wol-1")).hover();
        await expect(page.locator(id("wol-device-wake-wol-1"))).toBeVisible();
      }

      test("wol row hover", async ({ page }) => {
        await hoverWolRow(page);
        // The list stops at the panel-list width (#9739), so Wake and "…" sit
        // within a short reach of the name, not at the tab's far edge.
        const name = await page.locator(id("wol-device-name-wol-1")).boundingBox();
        const more = await page.locator(id("wol-device-more-wol-1")).boundingBox();
        const list = await page.locator(id("wol-devices-list")).boundingBox();
        expect(list!.width).toBeLessThanOrEqual(400);
        expect(more!.x + more!.width - name!.x).toBeLessThanOrEqual(400);
        await shot(page, "wol--row-hover");
      });

      test("wol row menu", async ({ page }) => {
        await hoverWolRow(page);
        await page.locator(id("wol-device-more-wol-1")).click();
        await expect(page.locator(id("wol-device-menu-delete-wol-1"))).toBeVisible();
        await shot(page, "wol--row-menu");
      });

      test("wol delete confirm", async ({ page }) => {
        await hoverWolRow(page);
        await page.locator(id("wol-device-more-wol-1")).click();
        await page.locator(id("wol-device-menu-delete-wol-1")).click();
        await expect(page.locator(id("confirm-delete-dialog"))).toContainText("Office NAS");
        await shot(page, "wol--delete-confirm");
      });

      test("wol sent", async ({ page }) => {
        await boot(page, theme, "wol", { answers: { network_wol_devices_list: WOL_DEVICES } });
        await fillWol(page);
        await page.locator(id("wol-send")).click();
        // The sent note is the shared status line with its glyph (#8438), neutral
        // because Wake-on-LAN gets no reply (#8818).
        const sent = page.locator(`${id("wol-sent")}[data-kind="info"]`);
        await expect(sent).toContainText("Packet sent");
        await expect(sent.locator("svg.ui-inline-status__icon")).toHaveCount(1);
        // A finished send in the shown tab leaves no mark; never a failed one.
        await expectToolTabMark(page, null);
        // The saved devices are shared list rows, as the monitors (#9686).
        const rows = page.locator('[role="tree"] [data-testid^="wol-device-row-"]');
        await expect(rows).toHaveCount(2);
        // Wake (the rows' hover action) draws the power glyph, as Send and the
        // tool do; the bolt is Automations only (#8267).
        const wakes = page.locator('[data-testid^="wol-device-wake-"]');
        await expect(wakes).toHaveCount(2);
        for (const wake of await wakes.all())
          await expect(wake.locator("svg.lucide-power")).toHaveCount(1);
        await expect(page.locator('[data-testid="wol-devices-list"] svg.lucide-zap')).toHaveCount(
          0
        );
        await shot(page, "wol--results");
      });

      test("wol failed", async ({ page }) => {
        await boot(page, theme, "wol", {
          answers: { network_wol_devices_list: WOL_DEVICES },
          rejects: { network_wol_send: "Failed to send magic packet: Network is unreachable" },
        });
        await fillWol(page);
        await page.locator(id("wol-send")).click();
        await expect(page.locator(".network-error")).toContainText("unreachable");
        await expectFailureGlyph(page);
        await expectToolTabMark(page, "failed");
        await shot(page, "wol--error");
      });

      test("http monitor failed", async ({ page }) => {
        await boot(page, theme, "http-monitor", {
          answers: { network_http_monitor_list: [] },
          rejects: { network_http_monitor_start: "connection refused by host" },
        });
        await page.locator(id("http-monitor-url")).fill("https://example.com");
        await page.locator(id("http-monitor-start")).click();
        // The monitor's error is the same notice as every tool's failure (#8348),
        // naming the action that failed, in plain words, with Retry (#8434).
        const error = page.locator(id("http-monitor-error"));
        await expect(error.locator(".network-error__heading")).toHaveText(
          "The new monitor could not be saved"
        );
        await expect(error.locator(".network-error__text")).toHaveText(
          "The host could not be reached. Check the network connection, then try again."
        );
        await expect(error.locator(id("http-monitor-error-details"))).toBeVisible();
        await expect(error.locator(id("http-monitor-error-retry"))).toBeVisible();
        // Seen where the user looks: in the window even at 800x600 (#8434).
        await expect(error).toBeInViewport();
        // Beside the button to press again, in the pinned footer (#9934).
        await expect(page.locator(id("http-monitor-start"))).toBeInViewport();
        // Run on is the editor's first row, under its heading, as in every tool.
        const title = await page.locator(id("http-monitor-page-title")).boundingBox();
        const runOn = await page.locator(id("http-monitor-runon")).boundingBox();
        const url = await page.locator(id("http-monitor-url")).boundingBox();
        expect(title!.y).toBeLessThan(runOn!.y);
        expect(runOn!.y).toBeLessThan(url!.y);
        await expectFailureGlyph(page);
        await expect(page.locator(".network-panel__error")).toHaveCount(0);
        // No second empty state under the notice, the sidebar's is the one (#9094).
        await expect(page.locator(id("http-monitor-empty"))).toHaveCount(0);
        await shot(page, "http-monitor--error");
      });
    });
  }
}
