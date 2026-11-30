import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

type PopoverPosition = { left: number; top: number; width: number; maxHeight: number };

export function useViewportPopover(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLElement | null>,
  { align = "start", width, gap = 6 }: { align?: "start" | "end"; width: number; gap?: number }
): CSSProperties {
  const [position, setPosition] = useState<PopoverPosition>();

  useLayoutEffect(() => {
    if (!open) {
      setPosition(undefined);
      return;
    }

    let frame = 0;
    function update() {
      const anchor = anchorRef.current;
      const popover = popoverRef.current;
      if (anchor && popover) {
        const next = anchor.getClientRects().length
          ? measurePopover(anchor.getBoundingClientRect(), popover, width, align, gap)
          : undefined;
        setPosition((current) => samePosition(current, next) ? current : next);
      }
      frame = requestAnimationFrame(update);
    }

    update();
    return () => cancelAnimationFrame(frame);
  }, [align, anchorRef, gap, open, popoverRef, width]);

  return position ?? { left: 0, top: 0, width, maxWidth: "calc(100% - 24px)", visibility: "hidden" };
}

function measurePopover(
  anchor: DOMRect,
  popover: HTMLElement,
  preferredWidth: number,
  align: "start" | "end",
  gap: number
): PopoverPosition {
  const viewport = window.visualViewport;
  const padding = 12;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const leftEdge = viewportLeft + padding;
  const rightEdge = viewportLeft + (viewport?.width ?? document.documentElement.clientWidth) - padding;
  const topEdge = viewportTop + padding;
  const bottomEdge = viewportTop + (viewport?.height ?? document.documentElement.clientHeight) - padding;
  const width = Math.min(Math.max(anchor.width, preferredWidth), Math.max(0, rightEdge - leftEdge));
  const preferredLeft = align === "end" ? anchor.right - width : anchor.left;
  const left = Math.max(leftEdge, Math.min(preferredLeft, rightEdge - width));

  const below = Math.max(topEdge, Math.min(anchor.bottom + gap, bottomEdge));
  const above = Math.min(bottomEdge, Math.max(anchor.top - gap, topEdge));
  const availableBelow = bottomEdge - below;
  const availableAbove = above - topEdge;
  const contentHeight = popover.scrollHeight + popover.offsetHeight - popover.clientHeight;
  const desiredHeight = Math.min(360, contentHeight);
  const openAbove = availableBelow < desiredHeight && availableAbove > availableBelow;
  const maxHeight = Math.max(0, Math.min(360, openAbove ? availableAbove : availableBelow));
  const top = openAbove ? above - Math.min(desiredHeight, maxHeight) : below;

  return { left, maxHeight, top, width };
}

function samePosition(current: PopoverPosition | undefined, next: PopoverPosition | undefined) {
  if (!current || !next) return current === next;
  return Math.abs(current.left - next.left) < 0.5
    && Math.abs(current.top - next.top) < 0.5
    && Math.abs(current.width - next.width) < 0.5
    && Math.abs(current.maxHeight - next.maxHeight) < 0.5;
}
