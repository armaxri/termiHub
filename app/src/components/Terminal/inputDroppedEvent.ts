/**
 * Dispatched (bubbling) from a terminal's element when a key or paste was not
 * sent because its input is paused (#9117). The pane notice of that terminal
 * slot catches it and pulses ({@link import("./TerminalPaneNotice")}).
 */
export const INPUT_DROPPED_EVENT = "termihub:input-dropped";
