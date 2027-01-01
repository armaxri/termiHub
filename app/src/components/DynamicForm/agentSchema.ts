/**
 * The remote agent editor's schema (#10055).
 *
 * An agent is not a connection type in the backend registry, it is a
 * transport: termiHub signs in to the agent's host over SSH. So its sign-in
 * is the SSH connection's sign-in, built from the SSH type's schema as the
 * backend sends it (the Connection and Authentication groups: host, port,
 * username, method, key path, password, Save credentials). Same look, same
 * implementation: no hand-kept copy that can drift. Only the agent's own
 * groups are defined here.
 */

import type { SettingsGroup, SettingsSchema } from "@/types/schema";

/** The SSH schema's groups a remote agent signs in with, in their order. */
const SIGN_IN_GROUP_KEYS: ReadonlySet<string> = new Set(["connection", "authentication"]);

/** The groups only a remote agent has, shown after the SSH sign-in. */
export const AGENT_OWN_GROUPS: readonly SettingsGroup[] = [
  {
    key: "updates",
    label: "Updates",
    fields: [
      {
        key: "updateStrategy",
        label: "Update strategy",
        fieldType: {
          type: "select",
          options: [
            // Outcome words, not deploy jargon (#7127).
            { value: "immediate", label: "Right away: the agent restarts, open tabs on it end" },
            {
              value: "coordinated",
              label: "Tell other termiHubs first: they reconnect cleanly",
            },
          ],
        },
        required: false,
        default: "immediate",
        description: "Windows agents always update right away.",
      },
      // NOTE: The "Allow agent self-update" toggle and the "Deferred" update
      // strategy are intentionally NOT rendered here. Their underlying
      // mechanisms (self-update; deferred apply-on-last-disconnect) are
      // not implemented yet, so exposing them as controls only persisted an
      // inert preference that silently did nothing. The type
      // fields (`allowSelfUpdate`, `updateStrategy: "deferred"`) are kept in
      // RemoteAgentConfig for forward-compat and tolerant loading of existing
      // configs — re-add the controls here once the backend mechanisms land.
    ],
  },
];

/** Before the registry is loaded: no sign-in fields to build from yet. */
const WITHOUT_SSH: SettingsSchema = { groups: [...AGENT_OWN_GROUPS] };

/** One schema object per SSH schema, so memoized consumers stay stable. */
const built = new WeakMap<SettingsSchema, SettingsSchema>();

/**
 * The remote agent editor's schema: the SSH type's Connection and
 * Authentication groups, then the agent's own groups. `sshSchema` is the
 * registry's `ssh` entry; without it only the agent's own groups are there.
 */
export function agentSchemaFrom(sshSchema: SettingsSchema | undefined): SettingsSchema {
  if (!sshSchema) return WITHOUT_SSH;
  const cached = built.get(sshSchema);
  if (cached) return cached;
  const schema: SettingsSchema = {
    groups: [
      ...sshSchema.groups.filter((group) => SIGN_IN_GROUP_KEYS.has(group.key)),
      ...AGENT_OWN_GROUPS,
    ],
  };
  built.set(sshSchema, schema);
  return schema;
}
