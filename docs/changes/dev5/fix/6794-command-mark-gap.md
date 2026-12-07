### Changed

- Terminal command marks: every mark now stops 2px short of the top and bottom
  of its row, so a failed command followed by a successful one shows two
  separate marks instead of one long bar. The failure mark's stem is narrower
  than its dot, so it reads as "!" next to the solid success bar even without
  colour (#6794).
