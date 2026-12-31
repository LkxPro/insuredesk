import { type TicketListQuery, ticketListInputSchema } from "@insuredesk/shared";
import { keepPreviousData } from "@tanstack/react-query";
import { ListChecks } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { KsFilter } from "../kaisen/parts";
import { TicketListSearch } from "../ticket-surface/TicketListSearch";
import { TicketSurface } from "../ticket-surface/TicketSurface";
import { TicketDetailPane } from "./TicketDetailPane";
import { useTicketTable } from "./useTicketTable";

const colors = ["#ffffff", "#dcfce7", "#fef9c3", "#fee2e2"];
function parse(params: URLSearchParams) {
  const page = Number(params.get("page"));
  return ticketListInputSchema.parse({
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    source: [],
    ks: ticketListInputSchema.shape.ks.safeParse(params.get("ks") ?? undefined).data,
    search: params.get("q")?.slice(0, 100),
  });
}
function useMine(query: TicketListQuery) {
  const result = trpc.ticket.myFollowing.useQuery(query, {
    placeholderData: keepPreviousData,
    refetchInterval: 30000,
  });
  return {
    items: result.data?.items ?? [],
    total: result.data?.total ?? 0,
    isLoading: result.isLoading,
    isFetching: result.isFetching,
    isPlaceholderData: result.isPlaceholderData,
    error: result.error,
  };
}
export default function FollowingPage() {
  const { columns, selection, overlay, headerToggle, dialogs } = useTicketTable(true);
  return (
    <TicketSurface
      basePath="/tickets/following"
      parseQuery={parse}
      useList={useMine}
      title="我跟进中的工单"
      subtitle={
        <span className="mt-1 inline-flex flex-wrap items-center gap-x-4 gap-y-2">
          待跟进呼损
          {["0 次", "1 次", "2 次", "3 次及以上"].map((label, i) => (
            <span className="inline-flex items-center gap-1.5" key={label}>
              <span
                style={{ backgroundColor: colors[i] }}
                className="size-3 rounded-sm border border-zinc-300"
              />
              {label}
            </span>
          ))}
        </span>
      }
      filters={({ query, setParam, searchDraft, setSearchDraft, submitSearch, clearSearch }) => (
        <>
          <KsFilter value={query.ks} change={(s) => setParam("ks", s)} />
          <TicketListSearch
            draft={searchDraft}
            onDraftChange={setSearchDraft}
            onSubmit={submitSearch}
            onClear={clearSearch}
            placeholder="工单号 / 客户姓名 / 保单号 / 电话"
          />
        </>
      )}
      activeFilterCount={(q) => Number(!!q.search) + Number(!!q.ks)}
      rowColor={(t) => colors[t.callLoss?.level ?? 0]}
      columns={columns}
      selection={selection}
      overlay={overlay}
      dialogs={dialogs}
      headerActions={({ detailOpen }) => (detailOpen ? null : headerToggle)}
      emptyState={{
        icon: <ListChecks />,
        title: "暂无跟进中的工单",
        description: (q) => (q.search ? "请调整搜索条件。" : "分配给你的未完结工单会显示在这里。"),
      }}
      narrowItem={(t) => ({
        id: t.id,
        customerName: t.customerName || t.workOrderNumber,
        status: t.displayStatus,
        time: t.dueAt,
        overdue: t.displayStatus === "overdue",
        rowColor: colors[t.callLoss?.level ?? 0],
      })}
      renderDetail={(props) => <TicketDetailPane {...props} />}
    />
  );
}
