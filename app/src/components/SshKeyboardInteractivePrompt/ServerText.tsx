import { t } from "@/i18n/catalog";

/** Props of {@link ServerText}. */
export interface ServerTextProps {
  /** Server-supplied challenge name (may be empty). */
  name: string;
  /** Server-supplied instruction text (may be empty). */
  instructions: string;
}

/**
 * The server's own name and instructions, quoted under "The server says:"
 * (#8843) so they stand apart from termiHub's text.
 */
export function ServerText({ name, instructions }: ServerTextProps) {
  return (
    <figure className="kbd-interactive-prompt__server" data-testid="kbd-interactive-server">
      <figcaption
        className="kbd-interactive-prompt__server-label"
        data-testid="kbd-interactive-server-label"
      >
        {t("kbdInteractive.serverSays")}
      </figcaption>
      <blockquote className="kbd-interactive-prompt__server-quote">
        {name && (
          <p className="kbd-interactive-prompt__name" data-testid="kbd-interactive-name">
            {name}
          </p>
        )}
        {instructions && (
          <p
            className="kbd-interactive-prompt__instructions"
            data-testid="kbd-interactive-instructions"
          >
            {instructions}
          </p>
        )}
      </blockquote>
    </figure>
  );
}
