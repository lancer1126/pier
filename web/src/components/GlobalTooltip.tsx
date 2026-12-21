import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const SHOW_DELAY_MS = 550;
const WARM_SHOW_DELAY_MS = 120;
const WARM_WINDOW_MS = 250;
const VIEWPORT_PADDING = 8;
const OFFSET_Y = 6;

const SHORTCUT_SUFFIX_RE =
  /^(.*?)\s*\(((?:(?:Ctrl|Cmd|Alt|Shift|Meta)\s*\+\s*)?(?:[A-Z0-9]|Enter|Esc|Escape|Tab|Space|Backspace))\)$/;

interface ActiveTooltip {
  target: HTMLElement;
  text: string;
  kbd?: string;
}

function parseTooltipContent(rawText: string, explicitKbd?: string | null) {
  const trimmed = rawText.trim();
  if (explicitKbd && explicitKbd.trim()) {
    return { text: trimmed, kbd: explicitKbd.trim() };
  }
  const match = SHORTCUT_SUFFIX_RE.exec(trimmed);
  if (match && match[1].trim()) {
    return {
      text: match[1].trim(),
      kbd: match[2].replace(/\s*\+\s*/g, " "),
    };
  }
  return { text: trimmed, kbd: undefined };
}

function findTooltipHost(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  let cur: Element | null = node;
  while (cur) {
    if (cur instanceof HTMLElement) {
      const dataTip = cur.getAttribute("data-tooltip");
      if (dataTip && dataTip.trim()) return cur;
      const nativeTitle = cur.getAttribute("title");
      if (nativeTitle && nativeTitle.trim()) return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * GlobalTooltip intercepts native HTML `title` attributes and `data-tooltip`
 * across the entire app, rendering a unified soft-card tooltip (Scheme A)
 * matching pier's light/dark theme tokens instead of the browser default popup.
 */
export function GlobalTooltip() {
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: -9999,
    top: -9999,
    ready: false,
  });

  const tipRef = useRef<HTMLDivElement>(null);
  const currentHostRef = useRef<HTMLElement | null>(null);
  const savedTitleRef = useRef<{ el: HTMLElement; title: string } | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const warmUntilRef = useRef<number>(0);
  const visibleRef = useRef<boolean>(false);

  useEffect(() => {
    const clearTimer = () => {
      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }
    };

    const restoreSavedTitle = () => {
      const saved = savedTitleRef.current;
      if (!saved) return;
      savedTitleRef.current = null;
      if (saved.el.isConnected && saved.el.getAttribute("title") === null) {
        saved.el.setAttribute("title", saved.title);
      }
    };

    const hide = () => {
      clearTimer();
      restoreSavedTitle();
      currentHostRef.current = null;
      if (visibleRef.current) {
        warmUntilRef.current = Date.now() + WARM_WINDOW_MS;
        visibleRef.current = false;
      }
      setActive(null);
      setPos({ left: -9999, top: -9999, ready: false });
    };

    const onMouseOver = (e: MouseEvent) => {
      const host = findTooltipHost(e.target);
      if (!host) {
        // While hovering inside the active host (e.g. moving from a button/div padding
        // onto its inner <span> or <svg>), its native `title` is temporarily removed,
        // so findTooltipHost returns null — keep the active tooltip instead of hiding it.
        if (
          currentHostRef.current &&
          e.target instanceof Node &&
          currentHostRef.current.contains(e.target)
        ) {
          return;
        }
        if (currentHostRef.current) hide();
        return;
      }
      if (host === currentHostRef.current) return;

      // Switching from another host
      clearTimer();
      restoreSavedTitle();
      currentHostRef.current = host;

      const dataTip = host.getAttribute("data-tooltip");
      const nativeTitle = host.getAttribute("title");
      const rawText = (dataTip || nativeTitle || "").trim();
      if (!rawText) {
        currentHostRef.current = null;
        return;
      }

      // Suppress the browser's native white tooltip box while hovered
      if (nativeTitle !== null) {
        savedTitleRef.current = { el: host, title: nativeTitle };
        host.removeAttribute("title");
      }

      const parsed = parseTooltipContent(
        rawText,
        host.getAttribute("data-tooltip-kbd"),
      );

      const openNow = () => {
        if (currentHostRef.current !== host || !host.isConnected) return;
        visibleRef.current = true;
        setActive({ target: host, text: parsed.text, kbd: parsed.kbd });
      };

      const delay =
        visibleRef.current || Date.now() < warmUntilRef.current
          ? WARM_SHOW_DELAY_MS
          : SHOW_DELAY_MS;
      showTimerRef.current = window.setTimeout(openNow, delay);
    };

    const onMouseOut = (e: MouseEvent) => {
      const host = currentHostRef.current;
      if (!host) return;
      const related = e.relatedTarget;
      if (related instanceof Node && host.contains(related)) return;
      hide();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (visibleRef.current || currentHostRef.current)) {
        hide();
      }
    };

    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("wheel", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", hide);

    return () => {
      clearTimer();
      restoreSavedTitle();
      document.removeEventListener("mouseover", onMouseOver, true);
      document.removeEventListener("mouseout", onMouseOut, true);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("wheel", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tipRef.current || !active.target.isConnected) return;
    const rect = active.target.getBoundingClientRect();
    const tipEl = tipRef.current;
    const tw = tipEl.offsetWidth;
    const th = tipEl.offsetHeight;

    let left = rect.left + rect.width / 2 - tw / 2;
    left = Math.max(
      VIEWPORT_PADDING,
      Math.min(left, window.innerWidth - tw - VIEWPORT_PADDING),
    );

    let top = rect.top - th - OFFSET_Y;
    if (top < VIEWPORT_PADDING) {
      top = Math.min(
        rect.bottom + OFFSET_Y,
        window.innerHeight - th - VIEWPORT_PADDING,
      );
    }

    setPos({ left, top, ready: true });
  }, [active]);

  if (!active || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={tipRef}
      role="tooltip"
      style={{
        left: pos.left,
        top: pos.top,
        opacity: pos.ready ? 1 : 0,
      }}
      className="pointer-events-none fixed z-[90] flex max-w-[320px] items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1 text-[11.5px] leading-4 text-ink shadow-pop transition-opacity duration-100"
    >
      <span className="break-words">{active.text}</span>
      {active.kbd ? (
        <kbd className="shrink-0 rounded bg-subtle px-1 py-0.5 font-mono text-[10px] leading-none text-muted">
          {active.kbd}
        </kbd>
      ) : null}
    </div>,
    document.body,
  );
}
