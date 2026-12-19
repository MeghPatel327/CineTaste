"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { toast as sonner, Toaster, type ExternalToast } from "sonner";

function notify(kind: "info" | "warning" | "success" | "error" | "loading") {
  return (message: string, options?: ExternalToast) =>
    sonner[kind](message, { id: kind + ":" + message, ...options });
}

export const toast = {
  info: notify("info"),
  warning: notify("warning"),
  success: notify("success"),
  error: notify("error"),
  loading: notify("loading"),
  dismiss: sonner.dismiss,
};

const subscribe = () => () => {};

export function Notifications() {
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return hydrated ? <NotificationStack /> : null;
}

function NotificationStack() {
  // Keep one stack mounted while moving its host into the native dialog top layer.
  const [host] = useState(() => document.createElement("div"));
  useEffect(() => {
    const move = () => {
      const target =
        document.querySelector("#cinetaste-chat-panel:modal") ??
        document.querySelector("dialog:modal") ??
        document.querySelector("dialog[open]") ??
        document.body;
      if (host.parentNode !== target) target.append(host);
    };
    move();
    const observer = new MutationObserver(move);
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
      childList: true,
    });
    return () => {
      observer.disconnect();
      host.remove();
    };
  }, [host]);
  return createPortal(
    <Toaster
      theme="dark"
      closeButton
      richColors
      position="bottom-right"
      visibleToasts={3}
      offset={{ bottom: 104 }}
      mobileOffset={{ bottom: "calc(9rem + env(safe-area-inset-bottom))" }}
      icons={{
        success: (
          <svg
            className="ct-check"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          >
            <circle cx={12} cy={12} r={10} pathLength={1} />
            <path d="m7 12 3 3 7-7" pathLength={1} />
          </svg>
        ),
      }}
    />,
    host,
  );
}
