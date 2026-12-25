import { AlertCircle, ArrowDown, ArrowUp, ArrowUpDown, SlidersHorizontal } from "lucide-react";
import {
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  type CrossPageDirection,
  type DetailNav,
  detailNav,
  useCrossPageNav,
} from "./detail-navigation";
import { ListSkeletonRows } from "./ListSkeletonRows";
import { TicketListFilterBar } from "./TicketListFilterBar";
import { TicketListPagination } from "./TicketListPagination";
import { type NarrowListItem, TicketNarrowList } from "./TicketNarrowList";
import { useTicketListUrl } from "./useTicketListUrl";
import { useTicketReturnPosition } from "./useTicketReturnPosition";

export type SurfaceQuery = {
  page: number;
  pageSize: number;
  search?: string | undefined;
  sortBy?: string | undefined;
  sortOrder?: "asc" | "desc" | undefined;
};

export type SurfaceListSlice<TItem> = {
  items: readonly TItem[];
  total: number;
  isLoading: boolean;
  isFetching?: boolean;
  isPlaceholderData: boolean;
  error: { message: string } | null;
};

export type SurfaceCtx<TItem, TQuery extends SurfaceQuery> = {
  query: TQuery;
  searchDraft: string;
  setSearchDraft: (value: string) => void;
  submitSearch: () => void;
  clearSearch: () => void;
  setParam: (key: string, value: string | null, opts?: { resetPage?: boolean }) => void;
  setParams: (updates: Readonly<Record<string, string | null>>) => void;
  detailOpen: boolean;
  select: (ticketId: string) => void;
  ticketPath: (ticketId: string) => string;
  selected: ReadonlyMap<string, TItem>;
  clearSelection: () => void;
  removeSelected: (ids: readonly string[]) => void;
};

export type SurfaceColumn<TItem, TQuery extends SurfaceQuery> = {
  key: string;
  header: ReactNode;
  sort?: { field: string; initialOrder: "asc" | "desc" };
  headClassName?: string;
  render: (item: TItem, ctx: SurfaceCtx<TItem, TQuery>) => ReactNode;
};

export type SurfaceSelection<TItem, TQuery extends SurfaceQuery> = {
  selectable: (item: TItem) => boolean;
  rowLabel: (item: TItem) => string;
  pageLabel: string;
  bar: (selected: ReadonlyMap<string, TItem>, ctx: SurfaceCtx<TItem, TQuery>) => ReactNode;
};

export type SurfaceOverlay<TItem, TQuery extends SurfaceQuery> = {
  fromColumn: string;
  header: ReactNode;
  render: (item: TItem, ctx: SurfaceCtx<TItem, TQuery>) => ReactNode;
};

export type SurfaceDetailProps = {
  ticketId: string;
  nav: DetailNav;
  onSwitch: (ticketId: string) => void;
  onCrossPage: (direction: CrossPageDirection) => void;
  onClose: () => void;
};

export function TicketSurface<TItem extends { id: string }, TQuery extends SurfaceQuery>({
  basePath,
  parseQuery,
  useList,
  title,
  subtitle,
  headerActions,
  filters,
  activeFilterCount,
  columns,
  overlay,
  emptyState,
  narrowItem,
  renderDetail,
  selection,
  rowColor,
  isRowHighlighted,
  dialogs,
  listGapClassName = "gap-6",
}: {
  basePath: string;
  parseQuery: (params: URLSearchParams) => TQuery;
  useList: (query: TQuery) => SurfaceListSlice<TItem>;
  title: string;
  subtitle: ReactNode;
  headerActions?: (ctx: SurfaceCtx<TItem, TQuery>) => ReactNode;
  filters: (ctx: SurfaceCtx<TItem, TQuery>) => ReactNode;
  activeFilterCount: (query: TQuery) => number;
  columns: ReadonlyArray<SurfaceColumn<TItem, TQuery>>;
  overlay?: SurfaceOverlay<TItem, TQuery> | undefined;
  emptyState: {
    icon: ReactNode;
    title: string;
    description: (query: TQuery) => ReactNode;
  };
  narrowItem: (item: TItem) => NarrowListItem;
  renderDetail: (props: SurfaceDetailProps) => ReactNode;
  selection?: SurfaceSelection<TItem, TQuery>;
  rowColor?: (item: TItem) => string | undefined;
  isRowHighlighted?: (item: TItem) => boolean;
  dialogs?: (ctx: SurfaceCtx<TItem, TQuery>) => ReactNode;
  listGapClassName?: string;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { id: detailId } = useParams<{ id: string }>();
  const { query, searchDraft, setSearchDraft, submitSearch, clearSearch, setParam, setParams } =
    useTicketListUrl(parseQuery);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // selection: id → item，跨页存活（翻页替换 items 不丢选择）
  const [selected, setSelected] = useState<ReadonlyMap<string, TItem>>(new Map());

  const detailOpen = detailId !== undefined;
  const [table, setTable] = useState<HTMLTableElement | null>(null);
  useLayoutEffect(() => {
    if (!table || !overlay || detailOpen) return;
    const measure = () => {
      const head = Array.from(table.querySelectorAll<HTMLElement>("thead [data-column]")).find(
        (cell) => cell.dataset.column === overlay.fromColumn,
      );
      if (head)
        table.style.setProperty(
          "--surface-overlay-width",
          `${table.getBoundingClientRect().right - head.getBoundingClientRect().left}px`,
        );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    for (const cell of table.querySelectorAll("thead th")) observer.observe(cell);
    return () => observer.disconnect();
  }, [table, overlay, detailOpen]);
  const list = useList(query);
  const items = list.items;
  const total = list.total;
  const { viewport, remember } = useTicketReturnPosition(
    basePath + location.search,
    detailId,
    items,
    list.isLoading || list.isPlaceholderData || !!list.isFetching || !!list.error,
  );

  const select = useCallback(
    (ticketId: string) => {
      navigate(`${basePath}/${ticketId}${location.search}`, { replace: detailOpen });
    },
    [navigate, basePath, location.search, detailOpen],
  );

  const ticketPath = useCallback(
    (ticketId: string) => `${basePath}/${ticketId}${location.search}`,
    [basePath, location.search],
  );

  const nav = useMemo(
    () => detailNav(items, detailId, { page: query.page, pageSize: query.pageSize, total }),
    [items, detailId, query.page, query.pageSize, total],
  );
  const setPage = useCallback(
    (page: number) => setParam("page", String(page), { resetPage: false }),
    [setParam],
  );
  const crossPage = useCrossPageNav({
    items,
    page: query.page,
    isPlaceholderData: list.isPlaceholderData,
    select,
    setPage,
  });

  const toggleSort = useCallback(
    (field: string, initialOrder: "asc" | "desc") => {
      setParams({
        sortBy: field,
        sortOrder:
          query.sortBy === field ? (query.sortOrder === "desc" ? "asc" : "desc") : initialOrder,
      });
    },
    [setParams, query.sortBy, query.sortOrder],
  );

  const toggleSelected = useCallback((item: TItem) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.set(item.id, item);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelected(new Map());
  }, []);

  const removeSelected = useCallback((ids: readonly string[]) => {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);

  const selectableItems = useMemo(
    () => (selection ? items.filter(selection.selectable) : []),
    [items, selection],
  );
  const allPageSelected =
    selectableItems.length > 0 && selectableItems.every((item) => selected.has(item.id));

  const togglePageSelection = useCallback(() => {
    if (!selection) return;
    setSelected((prev) => {
      const next = new Map(prev);
      for (const item of selectableItems) {
        if (allPageSelected) {
          next.delete(item.id);
        } else {
          next.set(item.id, item);
        }
      }
      return next;
    });
  }, [selection, selectableItems, allPageSelected]);

  const ctx: SurfaceCtx<TItem, TQuery> = useMemo(
    () => ({
      query,
      searchDraft,
      setSearchDraft,
      submitSearch,
      clearSearch,
      setParam,
      setParams,
      detailOpen,
      select,
      ticketPath,
      selected,
      clearSelection,
      removeSelected,
    }),
    [
      query,
      searchDraft,
      setSearchDraft,
      submitSearch,
      clearSearch,
      setParam,
      setParams,
      detailOpen,
      select,
      ticketPath,
      selected,
      clearSelection,
      removeSelected,
    ],
  );

  const overlayIndex = overlay
    ? columns.findIndex((column) => column.key === overlay.fromColumn)
    : -1;
  const columnCount = columns.length + (selection ? 1 : 0);
  const filterCount = activeFilterCount(query);

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        detailOpen ? "gap-3" : listGapClassName,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {!detailOpen && <p className="text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-2">{headerActions?.(ctx)}</div>
      </div>

      {detailOpen && !filtersOpen && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>
            共 {total} 条{filterCount > 0 ? ` · ${filterCount} 个筛选条件` : " · 未筛选"}
          </span>
          <Button variant="outline" size="sm" onClick={() => setFiltersOpen(true)}>
            <SlidersHorizontal data-icon="inline-start" />
            展开筛选
          </Button>
        </div>
      )}

      {(!detailOpen || filtersOpen) && (
        <TicketListFilterBar>
          {detailOpen && (
            <Button variant="ghost" size="sm" onClick={() => setFiltersOpen(false)}>
              收起筛选
            </Button>
          )}
          {filters(ctx)}
        </TicketListFilterBar>
      )}

      {selection && !detailOpen && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/50 px-3 py-2 text-sm">
          {selection.bar(selected, ctx)}
        </div>
      )}

      {list.error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>工单列表加载失败</AlertTitle>
          <AlertDescription>{list.error.message}</AlertDescription>
        </Alert>
      ) : detailOpen ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(14rem,1fr)_minmax(0,3fr)]">
          <div className="hidden min-h-0 rounded-md border lg:flex lg:flex-col">
            <TicketNarrowList
              items={items.map(narrowItem)}
              selectedId={detailId ?? ""}
              onSelect={select}
            />
          </div>
          <div className="flex min-h-0 flex-col rounded-md border">
            {renderDetail({
              ticketId: detailId ?? "",
              nav,
              onSwitch: select,
              onCrossPage: crossPage,
              onClose: () => navigate(`${basePath}${location.search}`),
            })}
          </div>
        </div>
      ) : (
        <div ref={viewport} className="min-h-0 flex-1 overflow-auto rounded-md border">
          <Table ref={setTable} onClickCapture={remember}>
            <TableHeader className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-background">
              <TableRow>
                {selection && (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label={selection.pageLabel}
                      checked={allPageSelected}
                      disabled={selectableItems.length === 0}
                      onCheckedChange={togglePageSelection}
                    />
                  </TableHead>
                )}
                {columns.map((column, index) => (
                  <TableHead
                    key={column.key}
                    data-column={column.key}
                    aria-hidden={(overlayIndex >= 0 && index > overlayIndex) || undefined}
                    className={cn(
                      column.headClassName,
                      overlay?.fromColumn === column.key && "z-20!",
                    )}
                  >
                    <span
                      className={
                        overlayIndex >= 0 && index >= overlayIndex ? "invisible" : undefined
                      }
                    >
                      {column.sort ? (
                        <SortHead
                          label={column.header}
                          active={query.sortBy === column.sort.field}
                          order={query.sortBy === column.sort.field ? query.sortOrder : undefined}
                          onToggle={() =>
                            column.sort && toggleSort(column.sort.field, column.sort.initialOrder)
                          }
                        />
                      ) : (
                        column.header
                      )}
                    </span>
                    {overlay?.fromColumn === column.key && (
                      <div className="absolute inset-y-0 left-0 w-(--surface-overlay-width) overflow-hidden border-l bg-background shadow-[-4px_0_6px_-4px_var(--color-border)] motion-safe:animate-[surface-overlay-reveal_200ms_ease-out]">
                        <div className="h-full">{overlay.header}</div>
                      </div>
                    )}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.isLoading ? (
                <ListSkeletonRows columnCount={columnCount} />
              ) : items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columnCount} className="p-0">
                    <Empty className="border-0">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">{emptyState.icon}</EmptyMedia>
                        <EmptyTitle>{emptyState.title}</EmptyTitle>
                        <EmptyDescription>{emptyState.description(query)}</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => (
                  <SurfaceRow
                    key={item.id}
                    item={item}
                    columns={columns}
                    overlay={overlay}
                    ctx={ctx}
                    selection={selection}
                    isSelected={selected.has(item.id)}
                    selectable={selection ? selection.selectable(item) : false}
                    rowColor={rowColor?.(item)}
                    highlighted={isRowHighlighted?.(item) ?? false}
                    path={ticketPath(item.id)}
                    onToggleSelected={toggleSelected}
                  />
                ))
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {!list.error && !detailOpen && (
        <TicketListPagination
          total={total}
          page={query.page}
          pageSize={query.pageSize}
          isLoading={list.isLoading}
          onPageChange={(page) => setParam("page", String(page), { resetPage: false })}
        />
      )}

      {dialogs?.(ctx)}
    </div>
  );
}

type SurfaceRowProps<TItem, TQuery extends SurfaceQuery> = {
  item: TItem;
  columns: ReadonlyArray<SurfaceColumn<TItem, TQuery>>;
  overlay?: SurfaceOverlay<TItem, TQuery> | undefined;
  ctx: SurfaceCtx<TItem, TQuery>;
  selection?: SurfaceSelection<TItem, TQuery> | undefined;
  isSelected: boolean;
  selectable: boolean;
  rowColor?: string | undefined;
  highlighted: boolean;
  path: string;
  onToggleSelected: (item: TItem) => void;
};

// 泛型经下方断言保住——memo() 本身推不出泛型调用签名。
const SurfaceRow = memo(function SurfaceRow<
  TItem extends { id: string },
  TQuery extends SurfaceQuery,
>({
  item,
  columns,
  overlay,
  ctx,
  selection,
  isSelected,
  selectable,
  highlighted,
  rowColor,
  path,
  onToggleSelected,
}: SurfaceRowProps<TItem, TQuery>) {
  const navigate = useNavigate();
  const overlayIndex = overlay
    ? columns.findIndex((column) => column.key === overlay.fromColumn)
    : -1;
  return (
    <TableRow
      style={
        rowColor
          ? {
              backgroundColor: rowColor,
              color: "#18181b",
              outline: highlighted || isSelected ? "2px solid #18181b" : undefined,
              outlineOffset: -2,
            }
          : undefined
      }
      data-ticket-id={item.id}
      data-highlighted={highlighted || undefined}
      className="group cursor-pointer data-[returned]:ring-2 data-[returned]:ring-inset data-[returned]:ring-primary data-[highlighted]:bg-primary/10 data-[highlighted]:hover:bg-primary/15"
      onClick={() => navigate(path)}
    >
      {selection && (
        <TableCell onClick={(event) => event.stopPropagation()}>
          <Checkbox
            aria-label={selection.rowLabel(item)}
            checked={isSelected}
            disabled={!selectable}
            onCheckedChange={() => onToggleSelected(item)}
          />
        </TableCell>
      )}
      {columns.map((column, index) => (
        <TableCell
          key={column.key}
          className={overlay?.fromColumn === column.key ? "relative" : undefined}
          aria-hidden={(overlayIndex >= 0 && index > overlayIndex) || undefined}
        >
          <div className={overlayIndex >= 0 && index >= overlayIndex ? "invisible" : undefined}>
            {column.render(item, ctx)}
          </div>
          {overlay?.fromColumn === column.key && (
            <div
              style={rowColor ? { backgroundColor: rowColor } : undefined}
              className="absolute inset-y-0 left-0 z-10 w-(--surface-overlay-width) overflow-hidden border-l bg-background shadow-[-4px_0_6px_-4px_var(--color-border)] motion-safe:animate-[surface-overlay-reveal_200ms_ease-out]"
            >
              <div className="h-full">{overlay.render(item, ctx)}</div>
            </div>
          )}
        </TableCell>
      ))}
    </TableRow>
  );
}) as <TItem extends { id: string }, TQuery extends SurfaceQuery>(
  props: SurfaceRowProps<TItem, TQuery>,
) => ReactElement;

function SortHead({
  label,
  active,
  order,
  onToggle,
}: {
  label: ReactNode;
  active: boolean;
  order: "asc" | "desc" | undefined;
  onToggle: () => void;
}) {
  const Icon = active ? (order === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <Button variant="ghost" size="sm" className="-ml-3 h-8" onClick={onToggle}>
      {label}
      <Icon data-icon="inline-end" className={active ? "" : "text-muted-foreground"} />
    </Button>
  );
}
