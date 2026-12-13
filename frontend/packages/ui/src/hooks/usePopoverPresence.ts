import { useEffect, useRef, useState } from "react";

export interface PopoverPresence {
  /** Whether the popover DOM node should remain mounted. */
  rendered: boolean;
  /** Whether the popover is currently in its visible/open state. */
  visible: boolean;
  /** CSS data-state attribute value driving transitions. */
  state: "open" | "closed";
}

/**
 * Manages mount/unmount presence and interruptible two-frame CSS transitions
 * for anchored popovers and dropdown menus.
 */
export function usePopoverPresence(
  open: boolean,
  exitDurationMs = 150
): PopoverPresence {
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);

  useEffect(() => {
    const cancelPendingFrames = () => {
      if (typeof window === "undefined") return;
      if (raf1Ref.current !== null) {
        window.cancelAnimationFrame(raf1Ref.current);
        raf1Ref.current = null;
      }
      if (raf2Ref.current !== null) {
        window.cancelAnimationFrame(raf2Ref.current);
        raf2Ref.current = null;
      }
    };

    const clearExitTimer = () => {
      if (exitTimerRef.current !== null) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };

    if (open) {
      clearExitTimer();
      if (!rendered) {
        setRendered(true);
        return () => {
          cancelPendingFrames();
          clearExitTimer();
        };
      }

      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        cancelPendingFrames();
        raf1Ref.current = window.requestAnimationFrame(() => {
          raf1Ref.current = null;
          raf2Ref.current = window.requestAnimationFrame(() => {
            raf2Ref.current = null;
            setVisible(true);
          });
        });
      } else {
        setVisible(true);
      }

      return () => {
        cancelPendingFrames();
        clearExitTimer();
      };
    }

    cancelPendingFrames();
    if (rendered) {
      setVisible(false);
      const reducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const delay = reducedMotion ? Math.min(exitDurationMs, 100) : exitDurationMs;

      clearExitTimer();
      exitTimerRef.current = setTimeout(() => {
        setRendered(false);
        exitTimerRef.current = null;
      }, delay);
    } else {
      setVisible(false);
    }

    return () => {
      cancelPendingFrames();
      clearExitTimer();
    };
  }, [open, rendered, exitDurationMs]);

  return {
    rendered,
    visible,
    state: visible ? "open" : "closed",
  };
}
