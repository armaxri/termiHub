import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Select } from "@/components/ui";
import { dispatchCommand, type BridgeDeps } from "./dispatcher";

/**
 * The bridge `select` verb must drive the design-system {@link Select} (a Radix
 * Select skin) as well as native `<select>`: its testid lands on the button
 * trigger, so the dispatcher opens the listbox and clicks the option whose
 * `data-value` matches, and `getValue` reads the trigger's mirrored `data-value`.
 */
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

function deps(): BridgeDeps {
  return {
    root: document.body, // Radix renders its content in a portal under <body>
    actionTimeoutMs: 500, // a listbox that never opens fails fast
    readTerminal: () => undefined,
    scrollTerminal: () => false,
    getTerminalViewport: () => undefined,
    getActiveTabId: () => undefined,
    getState: () => ({}),
    sendTerminalInput: async () => false,
    resizeWindow: async () => {},
    screenshot: async () => "data:image/png;base64,AAAA",
    emitEvent: async () => {},
  };
}

const OPTIONS = [
  { value: "local", label: "Local shell" },
  { value: "ssh", label: "SSH" },
  { value: "serial", label: "Serial" },
];

describe("dispatchCommand getValue against the Select primitive", () => {
  it("reads the mirrored data-value from the trigger", async () => {
    act(() => {
      root.render(<Select data-testid="sel" value="ssh" onChange={() => {}} options={OPTIONS} />);
    });

    const res = await dispatchCommand({ action: "getValue", testId: "sel" }, deps());
    expect(res).toEqual({ ok: true, action: "getValue", value: "ssh" });
  });
});

describe("dispatchCommand select against the Select primitive", () => {
  it("opens the listbox and picks the matching option", async () => {
    const onChange = vi.fn();
    act(() => {
      root.render(<Select data-testid="sel" value="local" onChange={onChange} options={OPTIONS} />);
    });

    // Radix mounts the listbox in a layout effect that flushes at the end of
    // `act`, so a single synchronous dispatch opens + locates the option but the
    // option's handlers may bind a tick later — retrying (as the live harness's
    // `wait(select)` does) converges. In a real WebView one call suffices.
    for (let i = 0; i < 3 && onChange.mock.calls.length === 0; i++) {
      await act(async () => {
        await dispatchCommand({ action: "select", testId: "sel", value: "serial" }, deps());
      });
    }

    expect(onChange).toHaveBeenCalledWith("serial");
  });

  it("sends no Escape when the listbox never opened (#6277)", async () => {
    const trigger = document.createElement("button");
    trigger.setAttribute("data-testid", "sel");
    trigger.className = "ui-select__trigger";
    document.body.appendChild(trigger);
    const keys: string[] = [];
    const record = (e: KeyboardEvent) => keys.push(e.key);
    document.addEventListener("keydown", record);
    try {
      const res = await dispatchCommand({ action: "select", testId: "sel", value: "nope" }, deps());
      expect(res.ok).toBe(false);
      expect(res.error).toContain('option "nope" not found');
      // An Escape on the focused trigger would reach an editor around it and
      // cancel the editor (#6277); with no listbox open there is nothing to close.
      // Only the bounded re-opens of a listbox that stays shut are pressed (#6353).
      expect(keys).toEqual(["Enter", "Enter", "Enter"]);
    } finally {
      document.removeEventListener("keydown", record);
      trigger.remove();
    }
  });

  it("closes the open listbox on a missing option without cancelling the editor (#6277)", async () => {
    const onEditorKey = vi.fn();
    act(() => {
      root.render(
        <div
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.defaultPrevented) onEditorKey();
          }}
        >
          <Select data-testid="sel" value="local" onChange={() => {}} options={OPTIONS} />
        </div>
      );
    });
    // React flushes the open listbox only when `act` ends, so the first call
    // opens it and the second finds it open (a real WebView needs one call).
    let res: Awaited<ReturnType<typeof dispatchCommand>> | undefined;
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        res = await dispatchCommand({ action: "select", testId: "sel", value: "telnet" }, deps());
      });
    }
    expect(res?.ok).toBe(false);
    expect(document.querySelector('[role="listbox"][data-state="open"]')).toBeNull();
    expect(onEditorKey).not.toHaveBeenCalled();
  });

  it("waits for a late-mounting listbox option (single call, no retry)", async () => {
    // Regression for the guided-manual harness (issue: guided-manual Radix
    // select): the Python bridge's `select` fires exactly one call with no
    // retry, and Radix portals its listbox asynchronously, so the dispatcher
    // must itself wait for the option to mount rather than checking once and
    // failing. Simulate the async portal mount deterministically: the trigger
    // carries the `ui-select__trigger` marker, and the matching option is
    // appended a task later (as the real portal does) in response to the
    // open keystroke. A single dispatch must still locate and click it.
    const trigger = document.createElement("button");
    trigger.setAttribute("data-testid", "sel");
    trigger.className = "ui-select__trigger";
    document.body.appendChild(trigger);

    const clicked = vi.fn();
    trigger.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key !== "Enter") return;
      setTimeout(() => {
        const opt = document.createElement("div");
        opt.className = "ui-select__item";
        opt.setAttribute("data-value", "serial");
        opt.addEventListener("click", () => clicked());
        document.body.appendChild(opt);
      }, 0);
    });

    const res = await dispatchCommand({ action: "select", testId: "sel", value: "serial" }, deps());

    expect(res.ok).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    trigger.remove();
    document.querySelector('.ui-select__item[data-value="serial"]')?.remove();
  });

  it("still resolves when requestAnimationFrame is paused (occluded WebView)", async () => {
    // Regression for #2460: a real WKWebView *has* rAF but throttles or fully
    // pauses it when its window is occluded/backgrounded (aggravated by
    // concurrent build load). The `select` verb polls the portal mount via
    // `nextFrame`, so an rAF-only yield stalls with no frames delivered and the
    // command hangs until the bridge's 10s timeout — the reported symptom. With
    // the wall-clock fallback in `nextFrame`, a single dispatch must still locate
    // and click a late-mounting option even while rAF never fires.
    const realRaf = globalThis.requestAnimationFrame;
    // Paused rAF: registers callbacks but never invokes them.
    globalThis.requestAnimationFrame = (() => 0) as typeof requestAnimationFrame;
    try {
      const trigger = document.createElement("button");
      trigger.setAttribute("data-testid", "sel");
      trigger.className = "ui-select__trigger";
      document.body.appendChild(trigger);

      const clicked = vi.fn();
      trigger.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key !== "Enter") return;
        setTimeout(() => {
          const opt = document.createElement("div");
          opt.className = "ui-select__item";
          opt.setAttribute("data-value", "serial");
          opt.addEventListener("click", () => clicked());
          document.body.appendChild(opt);
        }, 0);
      });

      const res = await dispatchCommand(
        { action: "select", testId: "sel", value: "serial" },
        deps()
      );

      expect(res.ok).toBe(true);
      expect(clicked).toHaveBeenCalledTimes(1);
      trigger.remove();
      document.querySelector('.ui-select__item[data-value="serial"]')?.remove();
    } finally {
      globalThis.requestAnimationFrame = realRaf;
    }
  });

  it("reports an error when the requested option is absent", async () => {
    act(() => {
      root.render(<Select data-testid="sel" value="local" onChange={() => {}} options={OPTIONS} />);
    });

    // Opening the Radix listbox updates React state, so drive it inside act().
    let res: Awaited<ReturnType<typeof dispatchCommand>> | undefined;
    await act(async () => {
      res = await dispatchCommand({ action: "select", testId: "sel", value: "telnet" }, deps());
    });
    expect(res?.ok).toBe(false);
  });
});

describe("dispatchCommand select says what it saw when an option is missing (#6353)", () => {
  it("reports a listbox that never opened", async () => {
    const trigger = document.createElement("button");
    trigger.setAttribute("data-testid", "sel");
    trigger.className = "ui-select__trigger";
    document.body.appendChild(trigger);
    try {
      const res = await dispatchCommand({ action: "select", testId: "sel", value: "key" }, deps());
      expect(res.ok).toBe(false);
      expect(res.error).toContain('option "key" not found in the open Radix listbox (');
      expect(res.error).toContain("listbox not open");
      expect(res.error).toContain("0 other menu(s) open");
      expect(res.error).toContain("trigger data-state=none");
      expect(res.error).toContain("focus on the trigger");
    } finally {
      trigger.remove();
    }
  });

  it("lists the values an open listbox offers", async () => {
    act(() => {
      root.render(<Select data-testid="sel" value="local" onChange={() => {}} options={OPTIONS} />);
    });
    let res: Awaited<ReturnType<typeof dispatchCommand>> | undefined;
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        res = await dispatchCommand({ action: "select", testId: "sel", value: "telnet" }, deps());
      });
    }
    expect(res?.ok).toBe(false);
    expect(res?.error).toContain("listbox open, offers [local, ssh, serial]");
    expect(res?.error).toContain("trigger data-state=open");
  });

  it("reports a trigger that was swapped out while the verb held it", async () => {
    const trigger = document.createElement("button");
    trigger.setAttribute("data-testid", "sel");
    trigger.className = "ui-select__trigger";
    document.body.appendChild(trigger);
    // A remount: the Enter lands on the old node, which is replaced right away.
    trigger.addEventListener("keydown", () => {
      const fresh = trigger.cloneNode() as HTMLElement;
      trigger.replaceWith(fresh);
    });
    try {
      const res = await dispatchCommand({ action: "select", testId: "sel", value: "key" }, deps());
      expect(res.ok).toBe(false);
      expect(res.error).toContain("trigger detached");
    } finally {
      document.querySelector('[data-testid="sel"]')?.remove();
    }
  });
});

describe("dispatchCommand select re-opens a listbox that stays shut (#6353)", () => {
  /** A Radix-shaped trigger whose first `ignored` Enters do not open the listbox. */
  function stubbornSelect(ignored: number): {
    trigger: HTMLElement;
    clicked: ReturnType<typeof vi.fn>;
    enters: () => number;
    cleanup: () => void;
  } {
    const trigger = document.createElement("button");
    trigger.setAttribute("data-testid", "sel");
    trigger.setAttribute("data-state", "closed");
    trigger.className = "ui-select__trigger";
    document.body.appendChild(trigger);
    const clicked = vi.fn();
    let count = 0;
    trigger.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || trigger.hasAttribute("disabled")) return;
      count++;
      if (count <= ignored) return; // opened and dismissed at once, or lost
      setTimeout(() => {
        const opt = document.createElement("div");
        opt.className = "ui-select__item";
        opt.setAttribute("data-value", "key");
        opt.addEventListener("click", () => clicked());
        document.body.appendChild(opt);
      }, 0);
    });
    return {
      trigger,
      clicked,
      enters: () => count,
      cleanup: () => {
        trigger.remove();
        document.querySelectorAll(".ui-select__item").forEach((el) => el.remove());
      },
    };
  }

  it("presses Enter again when the first one leaves the listbox closed", async () => {
    const { clicked, enters, cleanup } = stubbornSelect(1);
    try {
      const res = await dispatchCommand({ action: "select", testId: "sel", value: "key" }, deps());
      expect(res.ok).toBe(true);
      expect(enters()).toBe(2);
      expect(clicked).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("waits for a disabled trigger to become enabled before opening it", async () => {
    const { trigger, clicked, enters, cleanup } = stubbornSelect(0);
    trigger.setAttribute("disabled", "");
    setTimeout(() => trigger.removeAttribute("disabled"), 50);
    try {
      const res = await dispatchCommand({ action: "select", testId: "sel", value: "key" }, deps());
      expect(res.ok).toBe(true);
      expect(enters()).toBe(1);
      expect(clicked).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
    }
  });

  it("gives up after a bounded number of presses and says how many", async () => {
    const { enters, cleanup } = stubbornSelect(Infinity);
    try {
      const res = await dispatchCommand({ action: "select", testId: "sel", value: "key" }, deps());
      expect(res.ok).toBe(false);
      expect(res.error).toContain("listbox not open");
      expect(res.error).toContain("3 open attempt(s)");
      expect(enters()).toBe(3);
    } finally {
      cleanup();
    }
  });
});

describe("dispatchCommand selectOptions (#6277)", () => {
  it("lists the Select's values, then closes the listbox without changing it", async () => {
    const onChange = vi.fn();
    const onEditorKey = vi.fn();
    act(() => {
      root.render(
        <div
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.defaultPrevented) onEditorKey();
          }}
        >
          <Select data-testid="sel" value="local" onChange={onChange} options={OPTIONS} />
        </div>
      );
    });
    // One call, as the live bridge makes it: it opens the listbox, reads it and
    // returns only once it has closed again (#6353). React renders outside
    // `act` here, as in the WebView, so the dispatcher sees each commit.
    const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    actEnv.IS_REACT_ACT_ENVIRONMENT = false;
    let res: Awaited<ReturnType<typeof dispatchCommand>> | undefined;
    try {
      res = await dispatchCommand({ action: "selectOptions", testId: "sel" }, deps());
    } finally {
      actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    }
    expect(res).toEqual({ ok: true, action: "selectOptions", value: ["local", "ssh", "serial"] });
    expect(document.querySelector('[role="listbox"][data-state="open"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(onEditorKey).not.toHaveBeenCalled();
  });

  /**
   * A hand-built Radix-shaped select whose listbox ignores the first `lateEscapes`
   * Escapes, as Radix does while its dismiss listener (attached in an effect
   * after the listbox mounts) is not there yet (#6353).
   */
  function lateDismissSelect(lateEscapes: number): { trigger: HTMLElement; cleanup: () => void } {
    const trigger = document.createElement("button");
    trigger.setAttribute("data-testid", "late");
    trigger.setAttribute("aria-controls", "late-listbox");
    trigger.setAttribute("data-state", "closed");
    trigger.className = "ui-select__trigger";
    document.body.appendChild(trigger);
    let ignored = 0;
    const onKey = (e: KeyboardEvent) => {
      const listbox = document.getElementById("late-listbox");
      if (e.key !== "Escape" || !listbox) return;
      if (ignored < lateEscapes) {
        ignored++;
        return;
      }
      listbox.remove();
      trigger.setAttribute("data-state", "closed");
    };
    trigger.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      setTimeout(() => {
        const listbox = document.createElement("div");
        listbox.id = "late-listbox";
        listbox.setAttribute("role", "listbox");
        listbox.setAttribute("data-state", "open");
        listbox.className = "ui-select__content";
        listbox.innerHTML =
          '<div class="ui-select__item" data-value="bash"></div>' +
          '<div class="ui-select__item" data-value="sh"></div>';
        document.body.appendChild(listbox);
        trigger.setAttribute("data-state", "open");
      }, 0);
    });
    document.addEventListener("keydown", onKey);
    return {
      trigger,
      cleanup: () => {
        document.removeEventListener("keydown", onKey);
        document.getElementById("late-listbox")?.remove();
        trigger.remove();
      },
    };
  }

  it("returns only once the listbox has closed, pressing Escape again if one was lost (#6353)", async () => {
    const { cleanup } = lateDismissSelect(1);
    try {
      const res = await dispatchCommand(
        { action: "selectOptions", testId: "late" },
        { ...deps(), actionTimeoutMs: 1000 }
      );
      expect(res).toEqual({ ok: true, action: "selectOptions", value: ["bash", "sh"] });
      // Left open, the listbox keeps the page inert and the next click (the
      // editor's Cancel) is refused as covered.
      expect(document.getElementById("late-listbox")).toBeNull();
    } finally {
      cleanup();
    }
  });

  it("fails when the listbox never closes (#6353)", async () => {
    const { cleanup } = lateDismissSelect(Number.POSITIVE_INFINITY);
    try {
      const res = await dispatchCommand(
        { action: "selectOptions", testId: "late" },
        { ...deps(), actionTimeoutMs: 200 }
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("did not close");
    } finally {
      cleanup();
    }
  });

  it("lists a native select's values", async () => {
    act(() => {
      root.render(
        <select data-testid="native" defaultValue="b">
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
      );
    });
    const res = await dispatchCommand({ action: "selectOptions", testId: "native" }, deps());
    expect(res).toEqual({ ok: true, action: "selectOptions", value: ["a", "b"] });
  });

  it("refuses an element that is not a select", async () => {
    act(() => {
      root.render(<button data-testid="btn">Go</button>);
    });
    const res = await dispatchCommand({ action: "selectOptions", testId: "btn" }, deps());
    expect(res.ok).toBe(false);
    expect(res.error).toContain("is not a select");
  });
});
