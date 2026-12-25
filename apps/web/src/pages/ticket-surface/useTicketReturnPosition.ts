import { type MouseEvent, useLayoutEffect, useRef } from "react";

type Position = {
  top: number;
  id: string;
  previous?: string;
  next?: string;
};

function position(items: readonly { id: string }[], id: string, top: number): Position {
  const index = items.findIndex((item) => item.id === id);
  return {
    top,
    id,
    previous: items[index - 1]?.id,
    next: index < 0 ? undefined : items[index + 1]?.id,
  };
}

export function useTicketReturnPosition(
  key: string,
  detailId: string | undefined,
  items: readonly { id: string }[],
  pending: boolean,
) {
  const viewport = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, Position>());
  const returning = useRef(false);

  function remember(event: MouseEvent<HTMLTableElement>) {
    if (
      !(event.target instanceof Element) ||
      event.target.closest("button, input") ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const id = event.target.closest<HTMLElement>("[data-ticket-id]")?.dataset.ticketId;
    if (!id || !viewport.current) return;
    positions.current.set(key, position(items, id, viewport.current.scrollTop));
  }

  useLayoutEffect(() => {
    const saved = positions.current.get(key);
    if (detailId) {
      returning.current = true;
      // A refresh can move the current ticket off this page. Keep its original neighbors.
      if (!pending && saved?.id !== detailId && items.some((item) => item.id === detailId)) {
        positions.current.set(key, position(items, detailId, saved?.top ?? 0));
      }
      return;
    }
    if (!returning.current || pending || !viewport.current) return;
    returning.current = false;
    if (!saved) return;
    positions.current.clear();
    const container = viewport.current;
    container.scrollTop = saved.top;
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-ticket-id]"));
    for (const id of [saved.id, saved.previous, saved.next]) {
      const row = rows.find((node) => node.dataset.ticketId === id);
      if (!row) continue;
      const bounds = container.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      const top =
        bounds.top + (container.querySelector("thead")?.getBoundingClientRect().height ?? 0);
      if (rect.top < top) container.scrollTop += rect.top - top;
      else if (rect.bottom > bounds.bottom) container.scrollTop += rect.bottom - bounds.bottom;
      row.dataset.returned = "true";
      const timer = window.setTimeout(() => delete row.dataset.returned, 1800);
      return () => {
        window.clearTimeout(timer);
        delete row.dataset.returned;
      };
    }
  }, [key, detailId, items, pending]);
  return { viewport, remember };
}
