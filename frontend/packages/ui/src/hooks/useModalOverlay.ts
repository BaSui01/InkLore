import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let activeOverlayCount = 0;
const overlayStack: symbol[] = [];

function setAppRootInert(inert: boolean): void {
  if (typeof document === "undefined") return;
  const root = document.getElementById("root");
  if (root) {
    root.inert = inert;
  }
}

export interface UseModalOverlayOptions {
  open: boolean;
  containerRef: React.RefObject<HTMLElement | null>;
  onEscape?: (e: KeyboardEvent) => void;
  autoFocus?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
}

/**
 * 统一管理弹层打开时的背景 inert 隔离、栈顶 Escape 仲裁、初始焦点落点、Tab Focus Trap 与关闭恢复焦点。
 * 与 document.body 上的 Toast / Notice / Portal 下拉浮层保持兼容。
 */
export function useModalOverlay({
  open,
  containerRef,
  onEscape,
  autoFocus = true,
  initialFocusRef,
}: UseModalOverlayOptions): void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  // 引用计数控制 #root inert 与焦点保存/恢复
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      wasOpenRef.current = true;
      previousFocusRef.current =
        typeof document !== "undefined" && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;

      activeOverlayCount += 1;
      if (activeOverlayCount === 1) {
        setAppRootInert(true);
      }

      let raf = 0;
      if (autoFocus) {
        raf = window.requestAnimationFrame(() => {
          const container = containerRef.current;
          if (!container) return;

          const preferred = initialFocusRef?.current;
          if (
            preferred &&
            preferred.isConnected &&
            !preferred.hasAttribute("disabled")
          ) {
            if (document.activeElement !== preferred) {
              preferred.focus({ preventScroll: true });
            }
            return;
          }

          if (container.contains(document.activeElement)) return;

          const firstFocusable = container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
          if (firstFocusable) {
            firstFocusable.focus({ preventScroll: true });
          } else {
            container.focus({ preventScroll: true });
          }
        });
      }

      return () => {
        if (raf) {
          window.cancelAnimationFrame(raf);
        }
        activeOverlayCount = Math.max(0, activeOverlayCount - 1);
        if (activeOverlayCount === 0) {
          setAppRootInert(false);
        }
      };
    }

    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === "function") {
        prev.focus({ preventScroll: true });
      }
    }
  }, [open, autoFocus, containerRef, initialFocusRef]);

  // 组件带开状态直接卸载时补恢复焦点
  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        if (prev && prev.isConnected && typeof prev.focus === "function") {
          prev.focus({ preventScroll: true });
        }
      }
    };
  }, []);

  // 仅由栈顶弹层处理 Escape 与 Tab Focus Trap
  useEffect(() => {
    if (!open) return;

    const token = Symbol("modal-overlay");
    overlayStack.push(token);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (overlayStack[overlayStack.length - 1] !== token) return;

      if (e.key === "Escape") {
        onEscapeRef.current?.(e);
        return;
      }

      if (e.key === "Tab" && containerRef.current) {
        const container = containerRef.current;
        const focusables = Array.from(
          container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);

        if (focusables.length === 0) {
          e.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (!container.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus({ preventScroll: true });
          return;
        }

        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      const idx = overlayStack.lastIndexOf(token);
      if (idx !== -1) {
        overlayStack.splice(idx, 1);
      }
    };
  }, [open, containerRef]);
}
