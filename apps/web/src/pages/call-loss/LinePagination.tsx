import { useState } from "react";
import { Button } from "@/components/ui/button";

const pageSize = 10;
export function useLinePagination<T>(rows: readonly T[], label: string) {
  const [requested, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(requested, pages);
  if (requested !== page) setPage(page);
  const start = (page - 1) * pageSize;
  const controls =
    pages > 1 ? (
      <nav
        aria-label={label + "分页"}
        className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm text-zinc-600"
      >
        <span className="tabular-nums" aria-live="polite">
          共 {rows.length} 条 · 第 {page} / {pages} 页
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
            <Button
              key={n}
              type="button"
              size="sm"
              variant={n === page ? "default" : "ghost"}
              aria-current={page === n ? "page" : undefined}
              aria-label={"第 " + n + " 页"}
              onClick={() => setPage(n)}
            >
              {n}
            </Button>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page === pages}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      </nav>
    ) : null;
  return { visible: rows.slice(start, start + pageSize), controls, reset: () => setPage(1) };
}
