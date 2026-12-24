### Changed

- Remote agents: a failed agent setup now draws the failure sign and names its fix as a
  button. A rejected sign-in offers **Edit agent…** beside **Retry**, and a host that refuses
  the write offers **Change install path**. After a failed setup the dialog's button says
  **Retry** instead of **Start setup** (#8519).
- Remote agents: while **Start setup** is off, the setup dialog says why beside it, such as
  "Confirm the unverified binary above.", and a small window scrolls that confirmation into
  view. The unsupported-processor warning no longer repeats the local file's **Browse** (#8519).
