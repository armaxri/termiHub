### Fixed

- Broadcast input: every cue now says where typed input goes. Input is broadcast
  only from the source tab, which now carries its own badge (a keyboard beside
  the radio) and the toolbar chip says "Broadcasting" only there. On a target
  tab the chip reads "Broadcasting from “source”", and a notice says what you
  type there goes to that terminal only, with **Type from here** (makes the tab
  the source) and **Stop broadcast**. A target that is not connected has a
  muted, struck-through badge and a dashed panel ring. The status-bar pill
  reads "Broadcast (2/4 connected)" in the warning tone when some targets miss
  the input, and its menu lists the source first as "Typing here" (#9114).
