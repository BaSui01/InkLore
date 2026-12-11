import { useId } from "react";

export type AgentIconKind =
  | "chief_orchestrator"
  | "workflow"
  | "compliance_reviewer"
  | "prose_polisher"
  | "chapter_writer"
  | "worldview_archivist"
  | "outline_planner"
  | "novel_architect"
  | "default_agent";

export interface AgentAvatarIconProps {
  definitionKey?: string | null;
  taskKinds?: string[];
  role?: string | null;
  nodeKey?: string | null;
  size?: number;
  className?: string;
  animated?: boolean;
}

const KNOWN_KEYS = new Set<AgentIconKind>([
  "chief_orchestrator",
  "workflow",
  "compliance_reviewer",
  "prose_polisher",
  "chapter_writer",
  "worldview_archivist",
  "outline_planner",
  "novel_architect",
]);

/** Resolve the holographic prism archetype from definition key, task kinds, workflow node role, or node key. */
export function resolveAgentIconKind(
  definitionKey?: string | null,
  taskKinds?: string[],
  role?: string | null,
  nodeKey?: string | null,
): AgentIconKind {
  if (definitionKey && KNOWN_KEYS.has(definitionKey as AgentIconKind)) {
    return definitionKey as AgentIconKind;
  }
  if (role === "workflow") return "workflow";

  const combined = `${definitionKey ?? ""} ${nodeKey ?? ""}`.toLowerCase();
  if (combined.includes("workflow") || combined.includes("pipeline")) {
    return "workflow";
  }
  if (
    combined.includes("orchestrat") ||
    combined.includes("chief") ||
    combined.includes("总控") ||
    combined.includes("编排")
  ) {
    return "chief_orchestrator";
  }

  const kinds = taskKinds ?? [];
  if (kinds.some((k) => k.startsWith("compliance_"))) return "compliance_reviewer";
  if (kinds.includes("chapter_draft")) return "chapter_writer";
  if (kinds.includes("chapter_rewrite")) return "prose_polisher";
  if (kinds.includes("worldview_suggest")) return "worldview_archivist";
  if (kinds.includes("outline_suggest")) return "outline_planner";
  if (kinds.includes("inspiration_analyze")) return "novel_architect";

  switch (role) {
    case "reviewer":
      return "compliance_reviewer";
    case "polisher":
      return "prose_polisher";
    case "writer":
      return "chapter_writer";
    case "structure":
      return "outline_planner";
    case "supervisor":
      return "chief_orchestrator";
  }

  if (
    combined.includes("compliance") ||
    combined.includes("audit") ||
    combined.includes("consistency") ||
    combined.includes("review")
  ) {
    return "compliance_reviewer";
  }
  if (combined.includes("world")) return "worldview_archivist";
  if (combined.includes("polish") || combined.includes("style")) return "prose_polisher";
  if (combined.includes("draft") || combined.includes("writer")) return "chapter_writer";
  if (combined.includes("outline") || combined.includes("structure")) return "outline_planner";
  if (
    combined.includes("architect") ||
    combined.includes("inspir")
  ) {
    return "novel_architect";
  }

  return "default_agent";
}

/**
 * Colorful 3D spatial holographic prism SVG icons with native GPU-composited animations.
 * Uses React useId() prefixes so multiple instances never collide on gradient definitions.
 */
export function AgentAvatarIcon({
  definitionKey,
  taskKinds,
  role,
  nodeKey,
  size,
  className,
  animated = true,
}: AgentAvatarIconProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const kind = resolveAgentIconKind(definitionKey, taskKinds, role, nodeKey);

  const svgClassName =
    size !== undefined ? (className ? `shrink-0 ${className}` : "shrink-0") : className ?? "w-7 h-7";
  const sizeProps = size !== undefined ? { width: size, height: size } : {};
  const cls = (name: string) => (animated ? name : undefined);

  if (kind === "chief_orchestrator") {
    const gradRing = `${uid}-orch-ring`;
    const gradOrbit = `${uid}-orch-orbit`;
    const gradCore = `${uid}-orch-core`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradRing} x1="10" y1="10" x2="54" y2="54" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#10B981" />
            <stop offset="55%" stopColor="#0D9488" />
            <stop offset="100%" stopColor="#D97706" />
          </linearGradient>
          <linearGradient id={gradOrbit} x1="14" y1="16" x2="50" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#10B981" />
          </linearGradient>
          <radialGradient id={gradCore} cx="42%" cy="38%" r="65%">
            <stop offset="0%" stopColor="#ECFDF5" />
            <stop offset="55%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#047857" />
          </radialGradient>
        </defs>
        <g className={cls("inklore-agent-spin")}>
          <circle
            cx="32"
            cy="32"
            r="23.5"
            stroke={`url(#${gradRing})`}
            strokeOpacity="0.68"
            strokeWidth="1.6"
            strokeDasharray="11 5"
          />
          <circle cx="32" cy="8.5" r="3" fill="#F59E0B" stroke="#FFFFFF" strokeWidth="1" />
          <circle cx="52.4" cy="43.8" r="2.7" fill="#10B981" stroke="#FFFFFF" strokeWidth="1" />
          <circle cx="11.6" cy="43.8" r="2.7" fill="#38BDF8" stroke="#FFFFFF" strokeWidth="1" />
        </g>
        <g className={cls("inklore-agent-spin-rev")}>
          <ellipse
            cx="32"
            cy="32"
            rx="16.5"
            ry="11"
            transform="rotate(-24 32 32)"
            stroke={`url(#${gradOrbit})`}
            strokeOpacity="0.58"
            strokeWidth="1.4"
            strokeDasharray="7 4"
          />
        </g>
        <g className={cls("inklore-agent-float")}>
          <path
            d="M32 18L42.5 25V39L32 46L21.5 39V25L32 18Z"
            fill="#A7F3D0"
            fillOpacity="0.32"
            stroke={`url(#${gradRing})`}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path d="M32 18L42.5 25L32 32L21.5 25L32 18Z" fill="#FFFFFF" opacity="0.45" />
          <path d="M32 32L42.5 25V39L32 46V32Z" fill="#0D9488" opacity="0.22" />
          <circle
            cx="32"
            cy="32"
            r="5"
            fill={`url(#${gradCore})`}
            stroke="#FFFFFF"
            strokeWidth="1.2"
            className={cls("inklore-agent-pulse")}
          />
        </g>
      </svg>
    );
  }

  if (kind === "workflow") {
    const gradLine = `${uid}-wf-line`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradLine} x1="12" y1="16" x2="52" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0D9488" />
            <stop offset="55%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
        </defs>
        <path
          d="M17 20C27 20 23 32 32 32C41 32 37 44 47 44"
          stroke={`url(#${gradLine})`}
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeDasharray="6 3.5"
          className={cls("inklore-agent-dash")}
        />
        <g className={cls("inklore-agent-float")}>
          <path
            d="M16 12L23 19L16 26L9 19L16 12Z"
            fill="#99F6E4"
            fillOpacity="0.65"
            stroke="#0D9488"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path d="M16 12L23 19L16 26V12Z" fill="#0D9488" opacity="0.26" />
        </g>
        <g className={cls("inklore-agent-float-delay")}>
          <path
            d="M32 24L40 32L32 40L24 32L32 24Z"
            fill="#A7F3D0"
            fillOpacity="0.7"
            stroke="#10B981"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path d="M32 24L40 32L32 40V24Z" fill="#10B981" opacity="0.3" />
        </g>
        <g className={cls("inklore-agent-float-delay2")}>
          <path
            d="M48 37L55 44L48 51L41 44L48 37Z"
            fill="#FDE68A"
            fillOpacity="0.72"
            stroke="#D97706"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path d="M48 37L55 44L48 51V37Z" fill="#F59E0B" opacity="0.3" />
        </g>
      </svg>
    );
  }

  if (kind === "compliance_reviewer") {
    const gradStroke = `${uid}-comp-a`;
    const gradFill = `${uid}-comp-b`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradStroke} x1="14" y1="10" x2="50" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#38BDF8" />
            <stop offset="100%" stopColor="#6366F1" />
          </linearGradient>
          <linearGradient id={gradFill} x1="16" y1="14" x2="48" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#BAE6FD" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.18" />
          </linearGradient>
        </defs>
        <circle
          cx="32"
          cy="32"
          r="23"
          stroke="#38BDF8"
          strokeOpacity="0.35"
          strokeWidth="1.4"
          strokeDasharray="6 4"
          className={cls("inklore-agent-spin")}
        />
        <g className={cls("inklore-agent-float")}>
          <path
            d="M32 10L49 17V31.5C49 42 41.5 49.5 32 53C22.5 49.5 15 42 15 31.5V17L32 10Z"
            fill={`url(#${gradFill})`}
            stroke={`url(#${gradStroke})`}
            strokeWidth="1.7"
          />
          <path d="M32 10L49 17L32 32V10Z" fill="#FFFFFF" opacity="0.32" />
          <path d="M15 17L32 32V53C22.5 49.5 15 42 15 31.5V17Z" fill="#6366F1" opacity="0.18" />
          <path
            d="M24.5 31.8L29.5 36.8L40 26"
            stroke="#10B981"
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cls("inklore-agent-pulse")}
          />
        </g>
      </svg>
    );
  }

  if (kind === "prose_polisher") {
    const gradStroke = `${uid}-pol-a`;
    const gradFill = `${uid}-pol-b`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradStroke} x1="14" y1="12" x2="50" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FB7185" />
            <stop offset="50%" stopColor="#D946EF" />
            <stop offset="100%" stopColor="#8B5CF6" />
          </linearGradient>
          <linearGradient id={gradFill} x1="20" y1="14" x2="46" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FBCFE8" stopOpacity="0.6" />
            <stop offset="100%" stopColor="#F472B6" stopOpacity="0.22" />
          </linearGradient>
        </defs>
        <ellipse
          cx="32"
          cy="34"
          rx="22"
          ry="9"
          transform="rotate(-24 32 34)"
          stroke={`url(#${gradStroke})`}
          strokeOpacity="0.48"
          strokeWidth="1.6"
          strokeDasharray="10 5"
          className={cls("inklore-agent-dash")}
        />
        <g className={cls("inklore-agent-float")}>
          <g className={cls("inklore-agent-wiggle")}>
            <path
              d="M44 13L37 36L20 45L29 28L44 13Z"
              fill={`url(#${gradFill})`}
              stroke={`url(#${gradStroke})`}
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <path d="M44 13L33 32L20 45L29 28L44 13Z" fill="#EC4899" opacity="0.22" />
            <path d="M44 13L29 28" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" opacity="0.85" />
          </g>
          <path
            d="M19 16L20.5 19.5L24 21L20.5 22.5L19 26L17.5 22.5L14 21L17.5 19.5L19 16Z"
            fill="#F59E0B"
            className={cls("inklore-agent-twinkle")}
          />
          <path
            d="M47 39L48 41.5L50.5 42.5L48 43.5L47 46L46 43.5L43.5 42.5L46 41.5L47 39Z"
            fill="#D946EF"
            className={cls("inklore-agent-twinkle-2")}
          />
        </g>
      </svg>
    );
  }

  if (kind === "chapter_writer") {
    const gradStroke = `${uid}-wri-a`;
    const gradFill = `${uid}-wri-b`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradStroke} x1="12" y1="14" x2="52" y2="50" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#10B981" />
            <stop offset="100%" stopColor="#0EA5E9" />
          </linearGradient>
          <linearGradient id={gradFill} x1="12" y1="18" x2="52" y2="48" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A7F3D0" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#34D399" stopOpacity="0.18" />
          </linearGradient>
        </defs>
        <g className={cls("inklore-agent-float")}>
          <path
            d="M12 20L32 25.5L52 20V44L32 49.5L12 44V20Z"
            fill={`url(#${gradFill})`}
            stroke={`url(#${gradStroke})`}
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path d="M32 25.5V49.5" stroke={`url(#${gradStroke})`} strokeWidth="1.5" />
          <path d="M32 25.5L52 20V44L32 49.5V25.5Z" fill="#10B981" opacity="0.15" />
          <path d="M17 28L27 30.5M17 34L27 36.5" stroke="#059669" strokeWidth="2" strokeLinecap="round" opacity="0.78" />
          <path
            d="M37 30.5L47 28M37 36.5L47 34"
            stroke="#0EA5E9"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="6 3"
            className={cls("inklore-agent-dash")}
          />
          <g className={cls("inklore-agent-wiggle")}>
            <path d="M47 10L51 14L38 27L33 28.5L34.5 23.5L47 10Z" fill="#F59E0B" stroke="#FFFFFF" strokeWidth="1.1" />
          </g>
        </g>
      </svg>
    );
  }

  if (kind === "worldview_archivist") {
    const gradOrbit = `${uid}-wld-a`;
    const gradCore = `${uid}-wld-core`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradOrbit} x1="12" y1="12" x2="52" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A855F7" />
            <stop offset="100%" stopColor="#38BDF8" />
          </linearGradient>
          <radialGradient id={gradCore} cx="35%" cy="32%" r="68%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="45%" stopColor="#A855F7" stopOpacity="0.78" />
            <stop offset="100%" stopColor="#4F46E5" stopOpacity="0.9" />
          </radialGradient>
        </defs>
        <g className={cls("inklore-agent-float")}>
          <g className={cls("inklore-agent-spin")}>
            <ellipse
              cx="32"
              cy="32"
              rx="23"
              ry="9"
              transform="rotate(-28 32 32)"
              stroke={`url(#${gradOrbit})`}
              strokeWidth="1.8"
            />
            <circle cx="51" cy="21" r="3" fill="#38BDF8" stroke="#FFFFFF" strokeWidth="1" />
          </g>
          <g className={cls("inklore-agent-spin-rev")}>
            <ellipse
              cx="32"
              cy="32"
              rx="23"
              ry="9"
              transform="rotate(28 32 32)"
              stroke="#F472B6"
              strokeOpacity="0.72"
              strokeWidth="1.5"
              strokeDasharray="14 6"
            />
            <circle cx="13" cy="21" r="2.5" fill="#FDE047" />
          </g>
          <circle cx="32" cy="32" r="11.5" fill={`url(#${gradCore})`} stroke="#FFFFFF" strokeWidth="1.2" />
        </g>
      </svg>
    );
  }

  if (kind === "outline_planner") {
    const gradLink = `${uid}-out-a`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradLink} x1="12" y1="10" x2="52" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#EC4899" />
          </linearGradient>
        </defs>
        <path
          d="M32 21L18 39M32 21L46 39M18 39H46"
          stroke={`url(#${gradLink})`}
          strokeWidth="1.8"
          strokeDasharray="5 3"
          className={cls("inklore-agent-dash")}
        />
        <g className={cls("inklore-agent-float")}>
          <path d="M32 9L41 18L32 27L23 18L32 9Z" fill="#FDE68A" fillOpacity="0.65" stroke="#F59E0B" strokeWidth="1.6" />
          <path d="M32 9L41 18L32 27V9Z" fill="#F59E0B" opacity="0.32" />
        </g>
        <g className={cls("inklore-agent-float-delay")}>
          <path d="M18 33L26 41L18 49L10 41L18 33Z" fill="#BAE6FD" fillOpacity="0.65" stroke="#0EA5E9" strokeWidth="1.6" />
          <path d="M18 33L26 41L18 49V33Z" fill="#0EA5E9" opacity="0.3" />
        </g>
        <g className={cls("inklore-agent-float-delay2")}>
          <path d="M46 33L54 41L46 49L38 41L46 33Z" fill="#FBCFE8" fillOpacity="0.65" stroke="#EC4899" strokeWidth="1.6" />
          <path d="M46 33L54 41L46 49V33Z" fill="#EC4899" opacity="0.3" />
        </g>
      </svg>
    );
  }

  if (kind === "novel_architect") {
    const gradRim = `${uid}-arc-a`;
    return (
      <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
        <defs>
          <linearGradient id={gradRim} x1="12" y1="12" x2="52" y2="52" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#14B8A6" />
            <stop offset="100%" stopColor="#3B82F6" />
          </linearGradient>
        </defs>
        <circle
          cx="32"
          cy="32"
          r="22"
          stroke={`url(#${gradRim})`}
          strokeWidth="1.7"
          strokeDasharray="10 5"
          className={cls("inklore-agent-spin")}
        />
        <circle cx="32" cy="32" r="16" fill="#99F6E4" fillOpacity="0.28" stroke="#2DD4BF" strokeWidth="1.4" />
        <g className={cls("inklore-agent-compass")}>
          <path d="M42 22L34.5 34.5L29.5 29.5L42 22Z" fill="#F97316" />
          <path d="M22 42L29.5 29.5L34.5 34.5L22 42Z" fill="#0D9488" />
          <circle cx="32" cy="32" r="2.6" fill="#FFFFFF" stroke="#0F766E" strokeWidth="1.3" />
        </g>
      </svg>
    );
  }

  const gradDef = `${uid}-def-a`;
  return (
    <svg viewBox="0 0 64 64" fill="none" className={svgClassName} {...sizeProps} aria-hidden="true">
      <defs>
        <linearGradient id={gradDef} x1="14" y1="10" x2="50" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#818CF8" />
          <stop offset="100%" stopColor="#38BDF8" />
        </linearGradient>
      </defs>
      <circle
        cx="32"
        cy="32"
        r="22"
        stroke={`url(#${gradDef})`}
        strokeOpacity="0.48"
        strokeWidth="1.5"
        strokeDasharray="8 4"
        className={cls("inklore-agent-spin")}
      />
      <g className={cls("inklore-agent-float")}>
        <path
          d="M32 12L49 22V42L32 52L15 42V22L32 12Z"
          fill="#C7D2FE"
          fillOpacity="0.35"
          stroke={`url(#${gradDef})`}
          strokeWidth="1.7"
        />
        <path d="M32 12L49 22L32 32L15 22L32 12Z" fill="#FFFFFF" opacity="0.42" />
        <path d="M32 32L49 22V42L32 52V32Z" fill="#6366F1" opacity="0.22" />
        <circle cx="32" cy="32" r="4.5" fill="#4F46E5" className={cls("inklore-agent-pulse")} />
      </g>
    </svg>
  );
}
