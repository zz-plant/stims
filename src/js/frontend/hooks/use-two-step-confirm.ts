import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createTwoStepConfirm,
  type TwoStepConfirm,
} from '../../core/two-step-confirm.ts';
import { useLatestRef } from './use-latest-ref.ts';

/**
 * React face of `core/two-step-confirm.ts`: render `armed` to swap the
 * button's label, call `press` from onClick, and `disarm` from onBlur.
 * The latest `onConfirm` runs, so it may close over render state.
 */
export function useTwoStepConfirm(onConfirm: () => void, timeoutMs?: number) {
  const [armed, setArmed] = useState(false);
  const onConfirmRef = useLatestRef(onConfirm);
  // Built in an effect rather than during render, so React Compiler can
  // memoize this hook (#1540). A press can only come after commit, by which
  // point the controller exists.
  const confirmRef = useRef<TwoStepConfirm | null>(null);
  useEffect(() => {
    const confirm = createTwoStepConfirm({
      onConfirm: () => onConfirmRef.current(),
      onChange: (state) => setArmed(state.armed),
      timeoutMs,
    });
    confirmRef.current = confirm;
    return () => {
      confirm.dispose();
      confirmRef.current = null;
      setArmed(false);
    };
  }, [timeoutMs]);
  const press = useCallback(() => confirmRef.current?.press(), []);
  const disarm = useCallback(() => confirmRef.current?.disarm(), []);
  return {
    armed,
    press,
    disarm,
  };
}
