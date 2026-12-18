"use client";

import { useId, useLayoutEffect, useRef } from "react";
import { X, Sparkles } from "lucide-react";
import { menuPosition } from "./interaction";
import { cn } from "@/lib/utils";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: string;
  sheet?: boolean;
  anchored?: boolean;
  details?: boolean;
}

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = "max-w-2xl",
  sheet,
  details,
  anchored,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !isOpen) return;
    const trigger = document.activeElement;
    dialog.showModal();
    const place = () => {
      dialog.removeAttribute("style");
      if (!anchored || !trigger || !matchMedia("(min-width:768px)").matches)
        return;
      const { top, left, origin } = menuPosition(
        trigger.getBoundingClientRect(),
        // Measure layout size independently of the menu’s entry transform.
        new DOMRect(0, 0, dialog.offsetWidth, dialog.offsetHeight),
        innerWidth,
        innerHeight,
      );
      Object.assign(dialog.style, {
        top: top + "px",
        left: left + "px",
        margin: "0",
        bottom: "auto",
        right: "auto",
        transformOrigin: origin,
      });
    };
    const observer = anchored ? new ResizeObserver(place) : null;
    if (anchored) {
      place();
      observer?.observe(dialog);
      window.addEventListener("resize", place);
    }
    if (details) {
      const poster = document.querySelector<HTMLImageElement>(
        "[data-poster-origin]",
      );
      const target = dialog.querySelector<HTMLElement>("[data-detail-art]");
      poster?.removeAttribute("data-poster-origin");
      if (
        poster &&
        target &&
        !matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        if (target.classList.contains("ct-shimmer")) {
          target.style.backgroundImage = `url("${poster.currentSrc}")`;
        }
        const a = poster.getBoundingClientRect(),
          b = target.getBoundingClientRect();
        if (a.width && b.width && a.bottom > 0 && a.top < innerHeight) {
          target.animate(
            [
              {
                transformOrigin: "0 0",
                transform: `translate(${a.left - b.left}px,${a.top - b.top}px) scale(${a.width / b.width})`,
              },
              { transformOrigin: "0 0", transform: "none" },
            ],
            { duration: 360, easing: "cubic-bezier(.2,.7,.2,1)" },
          );
        }
      }
    }
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      dialog.close();
    };
  }, [isOpen, details, anchored]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={label}
      className={cn(
        "ct-dialog",
        maxWidth,
        sheet && "ct-sheet",
        anchored && "ct-menu",
      )}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <header>
        <h2
          id={label}
          className="font-heading font-bold text-lg flex-1 line-clamp-2"
        >
          {title}
        </h2>
        {details && (
          <button
            aria-label="Ask CineTaste AI"
            onClick={() => window.dispatchEvent(new Event("ct-open-chat"))}
          >
            <Sparkles size={19} />
          </button>
        )}
        <button aria-label="Close dialog" onClick={onClose}>
          <X size={21} />
        </button>
      </header>
      <div className="ct-dialog-body">{children}</div>
    </dialog>
  );
}
