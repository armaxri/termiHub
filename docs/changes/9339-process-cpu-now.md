### Fixed

- View processes: on SSH, Docker and WSL hosts **CPU%** now shows current use, measured over
  about half a second, like local and agent hosts. Before, it was the average over each
  process's whole run time, so a long-idle daemon that started spinning stayed out of the top 50
  and an old build job ranked high long after it went idle. The **CPU%** header's tooltip states
  the scale (a percentage of one core, so it can pass 100 % on multi-core hosts), and a line says
  so when a process passes 100 %. A host without `/proc` still reports the average; the header
  then reads **CPU% (avg)** (#9339).
