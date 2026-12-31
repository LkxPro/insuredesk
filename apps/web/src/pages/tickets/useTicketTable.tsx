import type { AppRouter } from "@insuredesk/api";
import {
  BATCH_ASSIGN_LIMIT,
  isTicketInFlight,
  ksListLabel,
  TICKET_FIELDS,
  TICKET_SOURCE_LABELS,
  type TicketListQuery,
} from "@insuredesk/shared";
import type { inferRouterOutputs } from "@trpc/server";
import { UserPlus, Zap } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/contexts/AuthContext";
import { formatDateTime } from "@/lib/datetime";
import { StatusBadge } from "@/pages/ticket-surface/StatusBadge";
import type {
  SurfaceColumn,
  SurfaceCtx,
  SurfaceOverlay,
  SurfaceSelection,
} from "@/pages/ticket-surface/TicketSurface";
import { Unknown } from "@/pages/ticket-surface/Unknown";
import { type AssignTarget, AssignTicketDialog } from "./AssignTicketDialog";
import { AutoAssignDialog } from "./AutoAssignDialog";
import { type ResolveTarget, ResolveTicketDialog } from "./ResolveTicketDialog";
import { TicketMessagePreview } from "./TicketMessagePreview";

export type ListItem = inferRouterOutputs<AppRouter>["ticket"]["list"]["items"][number];

const MESSAGE_PREVIEW_STORAGE_KEY = "insuredesk:ticket-message-preview";

function readMessagePreview(key: string) {
  try {
    return localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

function toTarget(ticket: ListItem): AssignTarget {
  return {
    id: ticket.id,
    workOrderNumber: ticket.workOrderNumber,
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assigneeName,
    dueAt: ticket.dueAt,
  };
}

export function useTicketTable(following = false) {
  const { hasPermission } = useAuth();
  const storageKey = following
    ? MESSAGE_PREVIEW_STORAGE_KEY + ":following"
    : MESSAGE_PREVIEW_STORAGE_KEY;
  const canAssign = hasPermission("ticket.assign");
  const canBatchAssign = hasPermission("ticket.batch_assign");
  const canProcess = hasPermission("ticket.process");
  const canRowActions = canAssign || canProcess;

  const [singleTarget, setSingleTarget] = useState<AssignTarget | null>(null);
  const [resolveTarget, setResolveTarget] = useState<ResolveTarget | null>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [autoTargets, setAutoTargets] = useState<AssignTarget[] | null>(null);
  const [showMessages, setShowMessages] = useState(() => readMessagePreview(storageKey));

  function toggleMessages() {
    const next = !showMessages;
    setShowMessages(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      // 浏览器禁用存储时，当前页面仍可切换预览。
    }
  }

  const columns: ReadonlyArray<SurfaceColumn<ListItem, TicketListQuery>> = useMemo(
    () => [
      {
        key: "workOrderNumber",
        header: "工单号",
        render: (ticket, ctx) => (
          <Link
            to={ctx.ticketPath(ticket.id)}
            className="font-medium hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            {ticket.workOrderNumber}
            {ticket.ksStage && (
              <div className="text-xs font-medium text-teal-700">
                {["退费异常（凯森）", ksListLabel(ticket.ksStage)].filter(Boolean).join(" · ")}
              </div>
            )}
          </Link>
        ),
      },
      {
        key: "status",
        header: "状态",
        render: (ticket) => <StatusBadge status={ticket.displayStatus} />,
      },
      {
        key: "customerName",
        header: TICKET_FIELDS.customerName.label,
        render: (ticket) => ticket.customerName ?? <Unknown />,
      },
      {
        key: "channel",
        header: TICKET_FIELDS.channelId.overrides.listLabel,
        render: (ticket) => ticket.channel ?? <Unknown />,
      },
      {
        key: "slaPolicy",
        header: TICKET_FIELDS.slaPolicyId.label,
        render: (ticket) => ticket.slaPolicyName ?? <Unknown />,
      },
      {
        key: "source",
        header: "来源",
        render: (ticket) => TICKET_SOURCE_LABELS[ticket.source],
      },
      {
        key: "createdBy",
        header: "创建人",
        render: (ticket) => ticket.createdBy ?? <Unknown />,
      },
      {
        key: "assignee",
        header: "责任人",
        render: (ticket) =>
          ticket.assigneeName ?? <span className="text-muted-foreground">未分配</span>,
      },
      {
        key: "createdAt",
        header: "创建时间",
        ...(!following ? { sort: { field: "createdAt", initialOrder: "desc" as const } } : {}),
        render: (ticket) => formatDateTime(ticket.createdAt),
      },
      {
        key: "dueAt",
        header: "处理时限",
        ...(!following ? { sort: { field: "dueAt", initialOrder: "asc" as const } } : {}),
        render: (ticket) =>
          ticket.dueAt ? (
            formatDateTime(ticket.dueAt)
          ) : ticket.slaPolicyId ? (
            <span className="text-muted-foreground">不设时限</span>
          ) : (
            <Unknown />
          ),
      },
      ...(canRowActions
        ? [
            {
              key: "actions",
              header: "操作",
              headClassName: "w-40",
              render: (ticket: ListItem) => (
                /* stopPropagation everywhere: a quick action must
                 never double as the row's open-detail click */
                <div className="flex items-center whitespace-nowrap opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  {canAssign && ticket.status !== "completed" && (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSingleTarget(toTarget(ticket));
                        }}
                      >
                        {ticket.assigneeId ? "改派" : "分配"}
                      </Button>
                      {ticket.assigneeId === null && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            setAutoTargets([toTarget(ticket)]);
                          }}
                        >
                          自动分配
                        </Button>
                      )}
                    </>
                  )}
                  {!ticket.ksStage && canProcess && isTicketInFlight(ticket.status) && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(event) => {
                        event.stopPropagation();
                        setResolveTarget({
                          id: ticket.id,
                          workOrderNumber: ticket.workOrderNumber,
                          source: ticket.source,
                        });
                      }}
                    >
                      完结
                    </Button>
                  )}
                </div>
              ),
            } satisfies SurfaceColumn<ListItem, TicketListQuery>,
          ]
        : []),
    ],
    [canAssign, canProcess, canRowActions, following],
  );

  const selection: SurfaceSelection<ListItem, TicketListQuery> | undefined = useMemo(
    () =>
      canBatchAssign
        ? {
            // completed is terminal — never selectable for assignment
            selectable: (ticket) => ticket.status !== "completed",
            rowLabel: (ticket) => `选择工单 ${ticket.workOrderNumber}`,
            pageLabel: "选择本页全部工单",
            bar: (selected, { clearSelection }) => {
              const targets = [...selected.values()];
              const selectedHasAssigned = targets.some((ticket) => ticket.assigneeId !== null);
              return (
                <>
                  <span>已选 {selected.size} 个工单</span>
                  <Button
                    size="sm"
                    disabled={selected.size > BATCH_ASSIGN_LIMIT}
                    onClick={() => setBatchOpen(true)}
                  >
                    <UserPlus data-icon="inline-start" />
                    批量分配
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={selectedHasAssigned || selected.size > BATCH_ASSIGN_LIMIT}
                    onClick={() => setAutoTargets(targets.map(toTarget))}
                  >
                    <Zap data-icon="inline-start" />
                    按排班自动分配
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clearSelection}>
                    清除选择
                  </Button>
                  {selected.size > BATCH_ASSIGN_LIMIT && (
                    <span className="text-destructive">
                      一次最多分配 {BATCH_ASSIGN_LIMIT} 个，请减少选择
                    </span>
                  )}
                  {selectedHasAssigned && (
                    <span className="text-muted-foreground">自动分配仅适用于未分配工单</span>
                  )}
                </>
              );
            },
          }
        : undefined,
    [canBatchAssign],
  );

  const messageOverlay = useMemo<SurfaceOverlay<ListItem, TicketListQuery> | undefined>(() => {
    if (!showMessages) return undefined;
    return {
      fromColumn: "createdAt",
      header: (
        <div className="grid h-full grid-cols-[9rem_minmax(0,1fr)] items-center">
          <span className="px-2">最后更新时间</span>
          <span className="border-l px-2">最新消息</span>
        </div>
      ),
      render: (ticket, ctx) => (
        <div className="grid h-full grid-cols-[9rem_minmax(0,1fr)] items-center">
          <div className="truncate px-2 text-xs tabular-nums">
            {ticket.latestMessageAt ? formatDateTime(ticket.latestMessageAt) : "—"}
          </div>
          <div className="flex h-full min-w-0 items-center border-l px-2">
            <TicketMessagePreview
              ticketId={ticket.id}
              message={ticket.latestMessage}
              action={ticket.latestMessageAction}
              author={ticket.latestMessageAuthor}
              path={ctx.ticketPath(ticket.id)}
            />
          </div>
        </div>
      ),
    };
  }, [showMessages]);

  const headerToggle = (
    <label
      htmlFor="ticket-message-preview"
      className="flex cursor-pointer items-center gap-2 px-2 text-sm"
    >
      <Switch
        id="ticket-message-preview"
        checked={showMessages}
        onCheckedChange={toggleMessages}
        aria-label="最新消息"
      />
      最新消息
    </label>
  );
  const dialogs = ({
    selected,
    clearSelection,
    removeSelected,
  }: SurfaceCtx<ListItem, TicketListQuery>) => (
    <>
      {canAssign && singleTarget && (
        <AssignTicketDialog
          mode="single"
          open
          onOpenChange={(open) => {
            if (!open) setSingleTarget(null);
          }}
          targets={[singleTarget]}
        />
      )}

      {canProcess && resolveTarget && (
        <ResolveTicketDialog
          open
          onOpenChange={(open) => {
            if (!open) setResolveTarget(null);
          }}
          ticket={resolveTarget}
        />
      )}

      {canBatchAssign && (
        <AssignTicketDialog
          mode="batch"
          open={batchOpen}
          onOpenChange={setBatchOpen}
          targets={[...selected.values()].map(toTarget)}
          onAssigned={clearSelection}
        />
      )}

      {(canAssign || canBatchAssign) && autoTargets && (
        <AutoAssignDialog
          open
          onOpenChange={(open) => {
            if (!open) setAutoTargets(null);
          }}
          targets={autoTargets}
          onAssigned={removeSelected}
        />
      )}
    </>
  );
  return { columns, selection, overlay: messageOverlay, headerToggle, dialogs };
}
