/**
 * Static SettingsSchema for the Remote Agent SSH transport.
 *
 * Agents are not a "connection type" in the backend registry — they're a
 * transport layer. So we define their schema statically on the frontend.
 */

import type { SettingsSchema } from "@/types/schema";

export const AGENT_SCHEMA: SettingsSchema = {
  groups: [
    {
      key: "connection",
      label: "Connection",
      fields: [
        {
          key: "host",
          label: "Host",
          fieldType: { type: "text" },
          required: true,
          placeholder: "192.168.1.100",
          supportsEnvExpansion: true,
        },
        {
          key: "port",
          label: "Port",
          fieldType: { type: "port" },
          required: true,
          default: 22,
        },
        {
          key: "username",
          label: "Username",
          fieldType: { type: "text" },
          required: true,
          placeholder: "pi",
        },
      ],
    },
    {
      key: "authentication",
      label: "Authentication",
      fields: [
        {
          key: "authMethod",
          label: "Auth method",
          fieldType: {
            type: "select",
            options: [
              { value: "password", label: "Password" },
              { value: "key", label: "SSH key" },
              { value: "agent", label: "SSH agent" },
              // OTP / 2FA / PAM challenges answered in the in-app prompt at
              // connect time (#3377, same method as SSH connections #3371).
              { value: "keyboard-interactive", label: "Keyboard-interactive (OTP / 2FA)" },
            ],
          },
          required: true,
          default: "password",
        },
        {
          key: "keyPath",
          label: "Key path",
          fieldType: { type: "filePath", kind: "file" },
          required: false,
          placeholder: "~/.ssh/id_ed25519",
          supportsEnvExpansion: true,
          supportsTildeExpansion: true,
          visibleWhen: { field: "authMethod", equals: "key" },
        },
        {
          key: "password",
          label: "Password",
          fieldType: { type: "password" },
          required: false,
          visibleWhen: { field: "authMethod", equals: "password" },
        },
        {
          key: "savePassword",
          label: "Save password",
          fieldType: { type: "boolean" },
          required: false,
          default: false,
          description:
            "When enabled, the password is stored in the credential store and used to connect. Turning this off removes the saved password when you save.",
          visibleWhen: { field: "authMethod", equals: "password" },
        },
      ],
    },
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
        // mechanisms (SI-8 self-update; deferred apply-on-last-disconnect) are
        // not implemented yet, so exposing them as controls only persisted an
        // inert preference that silently did nothing (WA-FE-002). The type
        // fields (`allowSelfUpdate`, `updateStrategy: "deferred"`) are kept in
        // RemoteAgentConfig for forward-compat and tolerant loading of existing
        // configs — re-add the controls here once the backend mechanisms land.
      ],
    },
  ],
};
