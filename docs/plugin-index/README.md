# Plugin index

This folder is not plugin source code. It holds the curated, signed **plugin index** that the
plugin browser reads (**Settings → Plugins → Add a plugin → Browse…**), plus the public keys the app trusts:

| File                                 | What it is                                                           |
| ------------------------------------ | -------------------------------------------------------------------- |
| `index.json`                         | The plugin index: the plugins the plugin browser lists               |
| `index.json.sig`                     | Detached Ed25519 signature over `index.json`                         |
| `keys/index-signing.pub.pem`         | Key that verifies `index.json.sig`; compiled into the app            |
| `keys/first-party-publisher.pub.pem` | Key that verifies first-party plugin packages; compiled into the app |

The app downloads `docs/plugin-index/index.json` from `main` by URL, so this path must not move.
Changing `index.json` requires a fresh signature: the Plugin Index Signature workflow checks
it. To get a plugin listed, see
[Getting listed in the plugin index](../plugin-authoring.md#getting-listed-in-the-plugin-index).
Example plugins live in [`examples/plugins/`](../../examples/plugins/).
