"use client";

import { useRef } from "react";

interface Props {
  label: string;
  disabled: boolean;
  children: React.ReactNode;
  onConfirm: () => void;
}

// A short click or keyboard activation always opens a conventional confirmation.
export function HoldToConfirm({ label, disabled, children, onConfirm }: Props) {
  const started = useRef<number | null>(null);
  const held = useRef(false);
  function reset(button: HTMLButtonElement) {
    started.current = null;
    held.current = false;
    delete button.dataset.holding;
  }
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title={label + " · Hold for 1.2 seconds or click to confirm"}
      className="ct-hold size-11 grid place-items-center rounded-md text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
      onPointerDown={(e) => {
        reset(e.currentTarget);
        if (
          e.isPrimary &&
          e.button === 0 &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          started.current = performance.now();
          e.currentTarget.dataset.holding = "true";
        }
      }}
      onPointerLeave={(e) => reset(e.currentTarget)}
      onPointerCancel={(e) => reset(e.currentTarget)}
      onBlur={(e) => reset(e.currentTarget)}
      onPointerUp={(e) => {
        held.current =
          started.current !== null &&
          performance.now() - started.current >= 1200;
        started.current = null;
        delete e.currentTarget.dataset.holding;
      }}
      onClick={(e) => {
        const confirmed = e.detail > 0 && held.current;
        reset(e.currentTarget);
        if (confirmed || window.confirm(label + "?")) onConfirm();
      }}
    >
      {children}
    </button>
  );
}
