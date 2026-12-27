import { describe, it, expect, beforeEach, vi } from "vitest";
import { create, type StateCreator } from "zustand";

vi.mock("@/store/transfersBridge", () => ({
  dispatchTransferIntentBestEffort: vi.fn(),
}));

import { dispatchTransferIntentBestEffort } from "@/store/transfersBridge";
import { createTransfersSlice, type TransfersSlice } from "./transfersSlice";

const mockedDispatch = vi.mocked(dispatchTransferIntentBestEffort);

const makeStore = () =>
  create<TransfersSlice>()(createTransfersSlice as unknown as StateCreator<TransfersSlice>);

describe("transfersSlice", () => {
  let store: ReturnType<typeof makeStore>;

  beforeEach(() => {
    vi.clearAllMocks();
    store = makeStore();
  });

  it("holds no transfer state: the transfers region is authoritative (#9440)", () => {
    expect(Object.keys(store.getState()).sort()).toEqual([
      "clearFinished",
      "removeTransfer",
      "setTransferQueueMinimized",
    ]);
  });

  describe("transfer-queue panel mutations", () => {
    it("removeTransfer dispatches a transfer.remove intent", () => {
      store.getState().removeTransfer("row-1");
      expect(mockedDispatch).toHaveBeenCalledWith("transfer.remove", { id: "row-1" });
    });

    it("clearFinished dispatches a transfer.clearFinished intent (#8312)", () => {
      store.getState().clearFinished();
      expect(mockedDispatch).toHaveBeenCalledWith("transfer.clearFinished", {});
    });

    it("setTransferQueueMinimized dispatches a transfer.setMinimized intent", () => {
      store.getState().setTransferQueueMinimized(true);
      expect(mockedDispatch).toHaveBeenCalledWith("transfer.setMinimized", { minimized: true });
    });
  });
});
