/**
 * Recorded sessions for the Recent sessions sidebar (#8147): `get_session_history`
 * answers with these in a spec's scenario, so the list shows rows (a pinned
 * one, a saved one, a long name and a serial port) instead of its empty state.
 */

const NOW = Date.parse("2026-12-19T12:00:00Z");
const HOUR = 3_600_000;

/** `get_session_history`, newest first. */
export const RECENT_SESSIONS = [
  {
    dedupKey: "ssh:admin@prod-db:22",
    title: "admin@prod-db",
    connectionType: "ssh",
    config: { type: "ssh", config: { host: "prod-db", username: "admin", port: 22 } },
    firstUsed: NOW - 72 * HOUR,
    lastUsed: NOW - HOUR,
    useCount: 5,
    pinned: true,
    promoted: false,
  },
  {
    dedupKey: "ssh:deploy@build-runner-frankfurt-01.example.com:22",
    title: "deploy@build-runner-frankfurt-01.example.com",
    connectionType: "ssh",
    config: {
      type: "ssh",
      config: { host: "build-runner-frankfurt-01.example.com", username: "deploy", port: 22 },
    },
    firstUsed: NOW - 48 * HOUR,
    lastUsed: NOW - 3 * HOUR,
    useCount: 2,
    pinned: false,
    promoted: true,
  },
  {
    dedupKey: "serial:/dev/ttyUSB0",
    title: "/dev/ttyUSB0",
    connectionType: "serial",
    config: { type: "serial", config: { port: "/dev/ttyUSB0", baudRate: 115200 } },
    firstUsed: NOW - 24 * HOUR,
    lastUsed: NOW - 20 * HOUR,
    useCount: 1,
    pinned: false,
    promoted: false,
  },
] as const;
