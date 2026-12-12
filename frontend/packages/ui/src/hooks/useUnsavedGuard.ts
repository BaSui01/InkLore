import { useCallback, useEffect, useRef, useState } from "react";

export interface UseUnsavedGuardOptions {
  dirty?: boolean;
  onClose: () => void;
}

export interface UseUnsavedGuardResult {
  shake: boolean;
  confirmingDiscard: boolean;
  attemptClose: () => void;
  confirmDiscard: () => void;
  cancelDiscard: () => void;
}

const SHAKE_DURATION_MS = 260;

export function useUnsavedGuard({
  dirty = false,
  onClose,
}: UseUnsavedGuardOptions): UseUnsavedGuardResult {
  const [shake, setShake] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const clearShakeTimer = useCallback(() => {
    if (shakeTimerRef.current !== null) {
      clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!dirty) {
      clearShakeTimer();
      setConfirmingDiscard(false);
      setShake(false);
    }
  }, [dirty, clearShakeTimer]);

  useEffect(() => {
    return () => {
      clearShakeTimer();
    };
  }, [clearShakeTimer]);

  const triggerShake = useCallback(() => {
    clearShakeTimer();
    setShake(true);
    shakeTimerRef.current = setTimeout(() => {
      setShake(false);
      shakeTimerRef.current = null;
    }, SHAKE_DURATION_MS);
  }, [clearShakeTimer]);

  const attemptClose = useCallback(() => {
    if (!dirty) {
      clearShakeTimer();
      setConfirmingDiscard(false);
      setShake(false);
      onCloseRef.current();
      return;
    }
    setConfirmingDiscard(true);
    triggerShake();
  }, [dirty, clearShakeTimer, triggerShake]);

  const confirmDiscard = useCallback(() => {
    clearShakeTimer();
    setConfirmingDiscard(false);
    setShake(false);
    onCloseRef.current();
  }, [clearShakeTimer]);

  const cancelDiscard = useCallback(() => {
    clearShakeTimer();
    setConfirmingDiscard(false);
    setShake(false);
  }, [clearShakeTimer]);

  return {
    shake,
    confirmingDiscard,
    attemptClose,
    confirmDiscard,
    cancelDiscard,
  };
}
