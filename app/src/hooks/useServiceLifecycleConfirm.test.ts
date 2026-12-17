import { describe, it, expect } from "vitest";
import {
  cutOffText,
  stopAllAsks,
  stopAllText,
  STOP_ALL_LIST_CAP,
  type StopAllService,
} from "./useServiceLifecycleConfirm";

/**
 * #6117: a stop says who it cuts off, by service, and never calls them
 * "connections", the word for the saved SSH connections.
 */
describe("cutOffText", () => {
  it("says who one stop or restart cuts off", () => {
    expect(cutOffText("stop", 1)).toBe("Someone is connected to it now. Stopping cuts them off.");
    expect(cutOffText("stop", 3)).toBe("3 are connected to it now. Stopping cuts them all off.");
    expect(cutOffText("restart", 2)).toContain("they can connect again");
  });

  it("never says connections", () => {
    for (const text of [cutOffText("stop", 1), cutOffText("stop", 4)]) {
      expect(text).not.toMatch(/connections/);
    }
  });
});

function svc(name: string, active = 0, agent?: string): StopAllService {
  return {
    name,
    counters: { active },
    where: agent ? { label: `agent ${agent}`, agentId: `id-${agent}`, name: agent } : undefined,
  };
}

/** #7875: Stop all says how many stop, and lists who it cuts off line by line. */
describe("stopAllText", () => {
  it("puts the number of services that stop in the title", () => {
    const text = stopAllText([svc("a"), svc("b", 1), svc("c")]);
    expect(text.title).toBe("Stop 3 running services?");
  });

  it("names the one service when only one stops", () => {
    expect(stopAllText([svc("Shop database", 2)]).title).toBe('Stop "Shop database"?');
  });

  it("lists only the services in use, one per line, with how many are connected", () => {
    const text = stopAllText([svc("Release builds", 1), svc("Idle one"), svc("Shop database", 2)]);
    expect(text.lead).toBe("2 are in use. Stopping cuts off everyone connected:");
    expect(text.items).toEqual(["Release builds (1 connected)", "Shop database (2 connected)"]);
    expect(text.more).toBe(0);
  });

  it("says when one is in use", () => {
    expect(stopAllText([svc("a", 1), svc("b")]).lead).toBe(
      "1 is in use. Stopping cuts off who is connected:"
    );
  });

  it("marks a service on an agent with the agent's name", () => {
    expect(stopAllText([svc("Orders database", 1, "Build box"), svc("b")]).items).toEqual([
      "Orders database on Build box (1 connected)",
    ]);
  });

  it(`caps the list at ${STOP_ALL_LIST_CAP} lines and says how many more`, () => {
    const many = Array.from({ length: 9 }, (_, i) => svc(`s${i + 1}`, 1));
    const text = stopAllText(many);
    expect(text.title).toBe("Stop 9 running services?");
    expect(text.lead).toBe("9 are in use. Stopping cuts off everyone connected:");
    expect(text.items).toHaveLength(STOP_ALL_LIST_CAP - 1);
    expect(text.more).toBe(9 - (STOP_ALL_LIST_CAP - 1));
    expect(text.moreText).toBe(`and ${9 - (STOP_ALL_LIST_CAP - 1)} more`);
  });

  it(`shows all ${STOP_ALL_LIST_CAP} when exactly that many are in use`, () => {
    const six = Array.from({ length: STOP_ALL_LIST_CAP }, (_, i) => svc(`s${i}`, 1));
    const text = stopAllText(six);
    expect(text.items).toHaveLength(STOP_ALL_LIST_CAP);
    expect(text.more).toBe(0);
  });

  it("says nobody is connected when no service is in use", () => {
    const text = stopAllText([svc("a"), svc("b")]);
    expect(text.lead).toBe("Nobody is connected to them now.");
    expect(text.items).toEqual([]);
  });

  it("never says connections", () => {
    const text = stopAllText([svc("a", 1), svc("b", 3, "x"), svc("c")]);
    for (const line of [text.title, text.lead, ...text.items]) {
      expect(line).not.toMatch(/connections/);
    }
  });
});

describe("stopAllAsks", () => {
  it("asks whenever two or more services run, even with nobody connected", () => {
    expect(stopAllAsks([svc("a"), svc("b")])).toBe(true);
  });

  it("asks for one service only when someone is connected", () => {
    expect(stopAllAsks([svc("a")])).toBe(false);
    expect(stopAllAsks([svc("a", 1)])).toBe(true);
  });

  it("never asks when nothing runs", () => {
    expect(stopAllAsks([])).toBe(false);
  });
});
