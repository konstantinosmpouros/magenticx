import { cn } from "@/shared/lib/utils";
import { MCP_ICON_SRCS, type McpIconVariant } from "@/shared/lib/consts";

/**
 * The MCP mark (a PNG per tone) on the Plugins page's server cards. Decorative:
 * the card's own heading names the server.
 */
export const McpIcon = ({
  size = 22,
  className,
  variant = "grey",
}: {
  size?: number;
  className?: string;
  variant?: McpIconVariant;
}) => (
  <img
    src={MCP_ICON_SRCS[variant]}
    alt=""
    aria-hidden
    width={size}
    height={size}
    className={cn("object-contain", className)}
    draggable={false}
  />
);
