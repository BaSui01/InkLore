import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from "lucide-react";
import {
  type AgentApprovalMode,
  type CatalogDefinition,
} from "@inklore/contracts";
import { AgentAvatarIcon } from "@inklore/ui";
import { useI18n } from "@inklore/i18n";
import { isWorkspaceCapableDefinition } from "../../features/agent-workbench/utils/orchestrationCatalog";
import "./home.css";

const APPROVAL_MODES: AgentApprovalMode[] = [
  "decision_auto",
  "yolo",
  "high_risk_only",
  "review_all",
];

export function useDropdownController(
  open: boolean,
  setOpen: React.Dispatch<React.SetStateAction<boolean>>,
  width: number,
  estimatedHeight: number,
  preferredPlacement: "down" | "up" = "down",
  maxPopoverHeight = 520
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | undefined>(undefined);
  const [placement, setPlacement] = useState<"up" | "down">(preferredPlacement);

  useLayoutEffect(() => {
    if (!open) {
      setPopoverStyle(undefined);
      return;
    }

    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const clampedWidth = Math.min(width, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - clampedWidth - 12));
      const spaceAbove = rect.top - 12;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const threshold = Math.min(estimatedHeight, 240);
      const openUp =
        preferredPlacement === "up"
          ? spaceAbove >= threshold || spaceAbove >= spaceBelow
          : spaceBelow < threshold && spaceAbove > spaceBelow;
      const maxHeight = Math.min(maxPopoverHeight, Math.max(200, (openUp ? spaceAbove : spaceBelow) - 8));

      setPlacement(openUp ? "up" : "down");

      if (openUp) {
        const bottom = Math.max(12, window.innerHeight - rect.top + 8);
        setPopoverStyle({
          position: "fixed",
          left,
          bottom,
          top: "auto",
          width: clampedWidth,
          maxHeight,
          zIndex: 70,
        });
      } else {
        const top = Math.max(12, rect.bottom + 8);
        setPopoverStyle({
          position: "fixed",
          left,
          top,
          bottom: "auto",
          width: clampedWidth,
          maxHeight,
          zIndex: 70,
        });
      }
    };

    updatePosition();

    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const handleScroll = (event: Event) => {
      if (popoverRef.current && popoverRef.current.contains(event.target as Node)) {
        return;
      }
      updatePosition();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, setOpen, width, estimatedHeight, preferredPlacement, maxPopoverHeight]);

  return { containerRef, triggerRef, popoverRef, popoverStyle, placement };
}

export { isWorkspaceCapableDefinition };

export function renderAgentIcon(item: Pick<CatalogDefinition, "definition_key" | "title" | "task_kinds">, size = 18) {
  return (
    <AgentAvatarIcon
      definitionKey={item.definition_key}
      taskKinds={item.task_kinds}
      size={size}
    />
  );
}

function getApprovalMeta(mode: AgentApprovalMode) {
  switch (mode) {
    case "yolo":
      return {
        icon: Zap,
        toneClass: "is-amber",
      };
    case "high_risk_only":
      return {
        icon: ShieldAlert,
        toneClass: "is-sage",
      };
    case "review_all":
      return {
        icon: Lock,
        toneClass: "is-warn",
      };
    case "decision_auto":
    default:
      return {
        icon: ShieldCheck,
        toneClass: "is-emerald",
      };
  }
}

export interface HomeApprovalModeDropdownProps {
  approvalMode: AgentApprovalMode;
  onSelectApprovalMode: (mode: AgentApprovalMode) => void;
  disabled?: boolean;
  preferredPlacement?: "down" | "up";
}

export function HomeApprovalModeDropdown({
  approvalMode,
  onSelectApprovalMode,
  disabled = false,
  preferredPlacement = "down",
}: HomeApprovalModeDropdownProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const listboxId = useId();
  const { containerRef, triggerRef, popoverRef, popoverStyle, placement } = useDropdownController(
    open,
    setOpen,
    336,
    290,
    preferredPlacement,
    400
  );

  const activeMeta = getApprovalMeta(approvalMode);
  const ActiveIcon = activeMeta.icon;

  const popoverNode =
    open && popoverStyle ? (
      <div
        ref={popoverRef}
        id={listboxId}
        role="listbox"
        aria-label={t("home.approvalModeLabel")}
        data-placement={placement}
        style={popoverStyle}
        className="home-composer-popover"
      >
        <div className="home-composer-popover-head">
          <span>{t("home.approvalModeLabel")}</span>
        </div>

        <div className="home-composer-popover-list">
          {APPROVAL_MODES.map((mode) => {
            const selected = mode === approvalMode;
            const meta = getApprovalMeta(mode);
            const Icon = meta.icon;

            return (
              <button
                key={mode}
                type="button"
                role="option"
                aria-selected={selected}
                className={`home-composer-popover-option${selected ? " is-selected" : ""}`}
                onClick={() => {
                  onSelectApprovalMode(mode);
                  setOpen(false);
                }}
              >
                <span className={`home-composer-option-tile ${meta.toneClass}${selected ? " is-selected" : ""}`}>
                  <Icon size={14} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {t(`approvalMode.${mode}`)}
                      </span>
                      <span className={`home-approval-tag ${meta.toneClass}`}>
                        {t(`home.approvalTag.${mode}`)}
                      </span>
                    </span>
                    {selected ? (
                      <Check size={14} className="shrink-0 text-[var(--action-primary)]" aria-hidden="true" />
                    ) : null}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">
                    {t(`approvalMode.${mode}.desc`)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={t("home.approvalModeLabel")}
        title={t(`approvalMode.${approvalMode}.desc`)}
        onClick={() => setOpen((v) => !v)}
        className={`home-composer-dropdown-trigger home-approval-trigger ${activeMeta.toneClass}${
          open ? " is-open" : ""
        }`}
      >
        <span className="home-composer-dropdown-icon">
          <ActiveIcon size={13} aria-hidden="true" />
        </span>
        <span className="truncate">{t(`approvalMode.${approvalMode}`)}</span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={`shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {popoverNode && typeof document !== "undefined"
        ? createPortal(popoverNode, document.body)
        : popoverNode}
    </div>
  );
}
