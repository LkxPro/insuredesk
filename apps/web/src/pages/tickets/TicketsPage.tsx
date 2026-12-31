import {
  DEFAULT_TICKET_SOURCE_FILTER,
  POLICY_NUMBER_STATE_FILTERS,
  type PolicyNumberStateFilter,
  TICKET_DISPLAY_STATUSES,
  TICKET_FIELDS,
  TICKET_SOURCE_LABELS,
  TICKET_SOURCES,
  TICKET_STATUS_LABELS,
  type TicketListQuery,
} from "@insuredesk/shared";
import { keepPreviousData } from "@tanstack/react-query";
import { Plus, Ticket, Upload } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/contexts/AuthContext";
import { trpc } from "@/lib/trpc";
import { CreatedRangeFilter } from "@/pages/ticket-surface/CreatedRangeFilter";
import { MultiSelectFilter } from "@/pages/ticket-surface/MultiSelectFilter";
import { TicketExportButton } from "@/pages/ticket-surface/TicketExportButton";
import { TicketListSearch } from "@/pages/ticket-surface/TicketListSearch";
import { TicketSurface } from "@/pages/ticket-surface/TicketSurface";
import { downloadTicketExport } from "@/pages/ticket-surface/ticket-export";
import { KsFilter } from "../kaisen/parts";
import { LocationFilterChip } from "./LocationFilterChip";
import { TicketCreateDialog } from "./TicketCreateDialog";
import { TicketDetailPane } from "./TicketDetailPane";
import { TicketImportDialog } from "./TicketImportDialog";
import { parseTicketListQuery, serializeSelection } from "./ticket-list-query";
import { type ListItem, useTicketTable } from "./useTicketTable";

function useTicketList(query: TicketListQuery) {
  const listQuery = trpc.ticket.list.useQuery(query, { placeholderData: keepPreviousData });
  return {
    items: listQuery.data?.items ?? [],
    total: listQuery.data?.total ?? 0,
    isLoading: listQuery.isLoading,
    isFetching: listQuery.isFetching,
    isPlaceholderData: listQuery.isPlaceholderData,
    error: listQuery.error,
  };
}

const STATUS_FILTER_OPTIONS = TICKET_DISPLAY_STATUSES.map((status) => ({
  value: status,
  label: TICKET_STATUS_LABELS[status],
}));
const POLICY_NUMBER_STATE_LABELS: Record<PolicyNumberStateFilter, string> = {
  none: "无保单号",
};
const POLICY_NUMBER_STATE_OPTIONS = POLICY_NUMBER_STATE_FILTERS.map((state) => ({
  value: state,
  label: POLICY_NUMBER_STATE_LABELS[state],
}));
const SOURCE_FILTER_OPTIONS = TICKET_SOURCES.map((source) => ({
  value: source,
  label: TICKET_SOURCE_LABELS[source],
}));

export function TicketsPage({ createOpen = false }: { createOpen?: boolean }) {
  const { hasPermission } = useAuth();
  const navigate = useNavigate();
  const canCreate = hasPermission("ticket.create");
  const canExport = hasPermission("ticket.export");
  const canImport = hasPermission("ticket.import");
  const { columns, selection, overlay, headerToggle, dialogs } = useTicketTable();
  const [importOpen, setImportOpen] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // 目录筛选全列目录项（停用项标注），选停用项仍能查到其存量工单
  const kindOptions = trpc.ticketKind.filterOptions.useQuery().data ?? [];
  const channelOptions = trpc.channel.filterOptions.useQuery().data ?? [];
  const categoryOptions = trpc.ticketCategory.filterOptions.useQuery().data ?? [];
  const completionStatusOptions = trpc.completionStatus.filterOptions.useQuery().data ?? [];
  const slaOptions = trpc.sla.options.useQuery().data ?? [];
  const assigneeOptions = trpc.ticket.assigneeOptions.useQuery().data ?? [];
  const creatorOptions = trpc.ticket.creatorOptions.useQuery().data ?? [];

  const kinds = useMemo(
    () =>
      kindOptions.map((kind) => ({
        value: kind.id,
        label: kind.active ? kind.name : `${kind.name}（已停用）`,
      })),
    [kindOptions],
  );
  const channels = useMemo(
    () =>
      channelOptions.map((channel) => ({
        value: channel.id,
        label: channel.active ? channel.name : `${channel.name}（已停用）`,
      })),
    [channelOptions],
  );
  const categories = useMemo(
    () =>
      categoryOptions.map((category) => ({
        value: category.id,
        label: category.active ? category.name : `${category.name}（已停用）`,
      })),
    [categoryOptions],
  );
  const completionStatuses = useMemo(
    () =>
      completionStatusOptions.map((status) => ({
        value: status.id,
        label: status.active ? status.name : `${status.name}（已停用）`,
      })),
    [completionStatusOptions],
  );
  const slaPolicies = useMemo(
    () => slaOptions.map((policy) => ({ value: policy.id, label: policy.name })),
    [slaOptions],
  );
  const assignees = useMemo(
    () => assigneeOptions.map((user) => ({ value: user.id, label: user.name })),
    [assigneeOptions],
  );
  const creators = useMemo(
    () =>
      creatorOptions.map((user) => ({
        value: user.id,
        label: user.active ? user.name : `${user.name}（已停用）`,
        searchText: user.name,
      })),
    [creatorOptions],
  );

  const isRowHighlighted = useCallback(
    (ticket: ListItem) => ticket.id === highlightId,
    [highlightId],
  );

  return (
    <TicketSurface
      basePath="/tickets"
      parseQuery={parseTicketListQuery}
      useList={useTicketList}
      title="工单管理"
      subtitle="客诉工单的创建、分配与跟进。"
      headerActions={({ query, detailOpen }) => (
        <>
          {!detailOpen && headerToggle}
          {canExport && (
            <TicketExportButton onExport={(format) => downloadTicketExport(query, format)} />
          )}
          {canImport && (
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload data-icon="inline-start" />
              导入
            </Button>
          )}
          {canCreate && (
            <Button asChild>
              <Link to="/tickets/new">
                <Plus data-icon="inline-start" />
                新建工单
              </Link>
            </Button>
          )}
        </>
      )}
      filters={({
        query,
        searchDraft,
        setSearchDraft,
        submitSearch,
        clearSearch,
        setParam,
        setParams,
      }) => (
        <>
          <MultiSelectFilter
            label="状态"
            values={query.status ?? []}
            options={STATUS_FILTER_OPTIONS}
            onChange={(values) => setParam("status", serializeSelection(values, []))}
          />
          <KsFilter value={query.ks} change={(s) => setParam("ks", s)} />
          <MultiSelectFilter
            label="种类"
            values={query.kindId ?? []}
            options={kinds}
            onChange={(values) => setParam("kind", serializeSelection(values, []))}
          />
          <MultiSelectFilter
            label={TICKET_FIELDS.channelId.overrides.listLabel}
            values={query.channelId ?? []}
            options={channels}
            onChange={(values) => setParam("channel", serializeSelection(values, []))}
          />
          <MultiSelectFilter
            label={TICKET_FIELDS.categoryId.overrides.listLabel}
            values={query.categoryId ?? []}
            options={categories}
            onChange={(values) => setParam("category", serializeSelection(values, []))}
          />
          <MultiSelectFilter
            label={TICKET_FIELDS.completionStatusId.label}
            values={query.completionStatusId ?? []}
            options={completionStatuses}
            onChange={(values) => setParam("completionStatus", serializeSelection(values, []))}
          />
          <MultiSelectFilter
            label={TICKET_FIELDS.slaPolicyId.label}
            values={query.slaPolicyId ?? []}
            options={slaPolicies}
            onChange={(values) =>
              // 回写规范参数名并清掉遗留别名 policyId（旧下钻链接只读兼容）
              setParams({ slaPolicyId: serializeSelection(values, []), policyId: null })
            }
          />
          <MultiSelectFilter
            label="责任人"
            values={query.assigneeId ?? []}
            options={assignees}
            onChange={(values) => setParam("assigneeId", serializeSelection(values, []))}
          />
          <MultiSelectFilter
            label="创建人"
            searchable
            values={query.creatorId ?? []}
            options={creators}
            onChange={(values) => setParam("creatorId", serializeSelection(values, []))}
          />
          <Select
            value={query.firstResponse ?? "all"}
            onValueChange={(value) => setParam("firstResponse", value === "all" ? null : value)}
          >
            <SelectTrigger size="sm" aria-label="首响">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部首响状态</SelectItem>
              <SelectItem value="pending">待首响</SelectItem>
            </SelectContent>
          </Select>
          <MultiSelectFilter
            label={TICKET_FIELDS.policyNumbers.label}
            values={query.policyNumberState ?? []}
            options={POLICY_NUMBER_STATE_OPTIONS}
            onChange={(values) => setParam("policyNumber", serializeSelection(values, []))}
          />
          {/* 来源默认排除归档单；全选来源仍须写入 URL。 */}
          <MultiSelectFilter
            label="来源"
            values={query.source}
            options={SOURCE_FILTER_OPTIONS}
            onChange={(values) =>
              setParam("source", serializeSelection(values, DEFAULT_TICKET_SOURCE_FILTER))
            }
          />
          <CreatedRangeFilter
            range={{ createdFrom: query.createdFrom, createdTo: query.createdTo }}
            onChange={(range) =>
              setParams({
                createdFrom: range.createdFrom ?? null,
                createdTo: range.createdTo ?? null,
              })
            }
          />
          {query.locationCode && (
            <LocationFilterChip
              code={query.locationCode}
              onRemove={() => setParam("locationCode", null)}
            />
          )}
          <TicketListSearch
            draft={searchDraft}
            onDraftChange={setSearchDraft}
            onSubmit={submitSearch}
            onClear={clearSearch}
            placeholder="工单号 / 客户姓名 / 保单号 / 电话"
          />
        </>
      )}
      activeFilterCount={(query) =>
        [
          query.status?.length,
          query.kindId?.length,
          query.ks ? 1 : 0,
          query.channelId?.length,
          query.categoryId?.length,
          query.completionStatusId?.length,
          query.slaPolicyId?.length,
          query.assigneeId?.length,
          query.creatorId?.length,
          query.firstResponse ? 1 : 0,
          query.policyNumberState?.length,
          query.userFeedbackChannelId?.length,
          query.locationCode ? 1 : 0,
          query.search ? 1 : 0,
          query.createdFrom || query.createdTo ? 1 : 0,
        ].filter((count) => (count ?? 0) > 0).length
      }
      columns={columns}
      overlay={overlay}
      emptyState={{
        icon: <Ticket />,
        title: "暂无匹配的工单",
        description: () => "调整筛选条件，或新建一条工单。",
      }}
      narrowItem={(ticket) => ({
        id: ticket.id,
        customerName: ticket.customerName,
        status: ticket.displayStatus,
        time: ticket.dueAt,
        overdue: ticket.displayStatus === "overdue",
      })}
      renderDetail={(props) => <TicketDetailPane {...props} />}
      selection={selection}
      isRowHighlighted={isRowHighlighted}
      dialogs={(ctx) => (
        <>
          {canCreate && (
            <TicketCreateDialog
              open={createOpen}
              onOpenChange={(open) => {
                if (!open) navigate("/tickets");
              }}
              onCreated={(ticket) => setHighlightId(ticket.id)}
            />
          )}

          {canImport && <TicketImportDialog open={importOpen} onOpenChange={setImportOpen} />}

          {dialogs(ctx)}
        </>
      )}
    />
  );
}
