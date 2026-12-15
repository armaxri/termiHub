# scripts/internal

Internal helper scripts used by other scripts, by CI workflows or by tooling (hooks, the
Python harness). They are **not** intended for direct use by developers.

There is no index here: each helper's header comment names its caller and its purpose,
so the file itself is the reference. To find a helper's callers, search for its name:

```bash
git grep -n <helper-name> -- .github scripts tests src-tauri package.json .claude
```

When you add a helper, start it with that header (what it does, who runs it, and any
setup it needs), and add a `<helper>.test.mjs` (Node helpers) or a harness test when it
carries logic worth guarding. Unix-only `.sh` helpers without a `.cmd` twin must be listed
in the ALLOWLIST of [`check-script-parity.sh`](check-script-parity.sh) with a reason.
