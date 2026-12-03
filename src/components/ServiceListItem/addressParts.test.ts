import { describe, expect, it } from "vitest";
import { splitAddress } from "./addressParts";

describe("splitAddress (#6326): only the host may be cut", () => {
  it.each([
    ["localhost:55365", "", "localhost", ":55365"],
    ["http://localhost:55371", "http://", "localhost", ":55371"],
    ["http://192.168.10.20:8080/files/", "http://", "192.168.10.20", ":8080/files/"],
    ["socks5://127.0.0.1:1080", "socks5://", "127.0.0.1", ":1080"],
    ["[::1]:8080", "", "[::1]", ":8080"],
    ["http://[fe80::1]:80", "http://", "[fe80::1]", ":80"],
    ["build-box", "", "build-box", ""],
  ])("%s", (address, scheme, host, rest) => {
    const parts = splitAddress(address);
    expect(parts).toEqual({ scheme, host, rest });
    expect(parts.scheme + parts.host + parts.rest).toBe(address);
  });
});
