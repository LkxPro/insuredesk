import type { AppRouter } from "@insuredesk/api";
import { CALL_LOSS_END_STATUS_LABELS as statuses } from "@insuredesk/shared";
import type { inferRouterOutputs } from "@trpc/server";
import { ChartNoAxesCombined, RefreshCw, Search } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";
import { DirectedLines, LineCount, matchesLine, Skills } from "./DirectedLines";
import { useLinePagination } from "./LinePagination";
import { Trend } from "./Trend";

type Config = inferRouterOutputs<AppRouter>["callLoss"]["getConfig"];
const stamp = (value: string | Date) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
const badge =
  "inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-700";
const table =
  "w-full whitespace-nowrap text-left text-sm [&_th]:pb-3 [&_th]:font-normal [&_th]:text-zinc-500 [&_td]:border-t [&_td]:py-3 [&_th]:pr-5 [&_td]:pr-5 [&_td:last-child]:pr-0";
function Panel({
  title,
  tools,
  children,
}: {
  title: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 rounded-xl border border-[#e4e4e7] bg-white p-5 text-zinc-950 sm:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {tools}
      </div>
      {children}
    </section>
  );
}
type Api = inferRouterOutputs<AppRouter>["callLoss"];
type Line = Api["listLines"][number];

function Lines({ config, managers }: { config: Config; managers: Api["managerOptions"] }) {
  const [query, setQuery] = useState("");
  const [selected, select] = useState<Line | null>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const {
    data: lines,
    error,
    isLoading,
  } = trpc.callLoss.listLines.useQuery({ search: "" }, { refetchInterval: 60000 });
  const pool = lines?.filter((l) => l.directedSite === null);
  const term = query.trim().toLowerCase();
  const data = term ? pool?.filter((l) => matchesLine(l, term)) : pool;
  const pagination = useLinePagination(data ?? [], "公共线路");
  const utils = trpc.useUtils();
  const toggle = trpc.callLoss.toggleLine.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.callLoss.listLines.invalidate(),
        utils.callLoss.overview.invalidate(),
      ]);
    },
    onError: (e) => toast.error(e.message),
  });
  function open(event: React.MouseEvent<HTMLTableRowElement | HTMLButtonElement>, l: Line) {
    returnFocus.current =
      event.currentTarget
        .closest("tr")
        ?.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]') ?? null;
    select(l);
  }
  const renderSwitch = (l: Line) => (
    <Switch
      aria-label={"启用线路 " + l.calledNumberDisplay}
      checked={l.enabled}
      disabled={toggle.isPending}
      onCheckedChange={(enabled) => toggle.mutate({ enabled, calledNumberRaw: l.calledNumberRaw })}
    />
  );
  const renderCurve = (l: Line) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-haspopup="dialog"
      onClick={(e) => {
        e.stopPropagation();
        open(e, l);
      }}
    >
      <ChartNoAxesCombined />
      查看曲线
    </Button>
  );
  return (
    <>
      <DirectedLines
        config={config}
        managers={managers}
        lines={lines}
        loading={isLoading}
        error={error?.message}
        renderSwitch={renderSwitch}
        renderCurve={renderCurve}
      />
      <Panel
        title={
          <>
            线路
            <LineCount total={pool?.length} />
          </>
        }
        tools={
          <div className="relative">
            <Search className="absolute left-3 top-2.5 size-4 text-zinc-400" />
            <Input
              aria-label="搜索被叫号码或技能组"
              type="search"
              maxLength={100}
              value={query}
              onChange={(e) => {
                pagination.reset();
                setQuery(e.target.value);
                select(null);
              }}
              className="w-64 pl-9"
              placeholder="搜索被叫号码或技能组"
            />
          </div>
        }
      >
        <p className="mb-4 text-sm text-zinc-600">新号码自动出现，默认关闭；需要推送的请手动开启</p>
        <div className="overflow-x-auto">
          <table className={table}>
            <thead>
              <tr>
                {[
                  "被叫号码",
                  "技能组",
                  "分配方式",
                  "今日呼损",
                  "近 30 天呼损",
                  "最近推送",
                  "启用",
                  "操作",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pagination.visible.map((l) => {
                const active = selected?.calledNumberRaw === l.calledNumberRaw;
                return (
                  <tr
                    key={l.calledNumberRaw}
                    onClick={(e) => {
                      if (!(e.target as Element).closest("[data-line-switch]")) open(e, l);
                    }}
                    className={
                      active ? "cursor-pointer bg-zinc-100" : "cursor-pointer hover:bg-zinc-50"
                    }
                  >
                    <td className="font-medium tabular-nums">
                      {l.calledNumberDisplay} {l.isNew && <span className={badge}>新</span>}
                    </td>
                    <td>
                      <div className="max-w-72">
                        <Skills line={l} />
                      </div>
                    </td>
                    <td>
                      <span className={badge}>按比例分配</span>
                    </td>
                    <td>{l.todayCount}</td>
                    <td>{l.last30DaysCount}</td>
                    <td>{l.lastPushAt ? stamp(l.lastPushAt) : "尚未推送"}</td>
                    <td data-line-switch>{renderSwitch(l)}</td>
                    <td>{renderCurve(l)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!data?.length && (
          <p className="py-5 text-center text-zinc-500">
            {error?.message ?? (data ? "暂无匹配线路" : "正在加载…")}
          </p>
        )}
        {pagination.controls}
        {term && data && data.length <= 10 && (
          <p className="mt-2 text-xs text-zinc-500" role="status">
            匹配 {data.length} 条，共 {pool?.length} 条公共线路
          </p>
        )}
      </Panel>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) select(null);
        }}
      >
        <DialogContent
          className="max-h-[90svh] overflow-y-auto sm:max-w-3xl"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            returnFocus.current?.focus();
          }}
        >
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle className="flex flex-wrap items-center gap-3 pr-6">
                  {selected.calledNumberDisplay} · 近 30 天呼损进线量
                  {(lines?.find((l) => l.calledNumberRaw === selected.calledNumberRaw)?.enabled ??
                  selected.enabled) ? (
                    <span className="rounded-full bg-emerald-50 px-2 py-1 text-xs text-emerald-800">
                      已启用
                    </span>
                  ) : (
                    <span className={badge}>已关闭</span>
                  )}
                </DialogTitle>
                <DialogDescription>
                  按北京时间统计，悬停或轻触曲线查看单日进线量。
                </DialogDescription>
              </DialogHeader>
              <Trend key={selected.calledNumberRaw} raw={selected.calledNumberRaw} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
function Recent() {
  const { data, error } = trpc.callLoss.recentPushes.useQuery(
    { limit: 20 },
    { refetchInterval: 30000 },
  );
  return (
    <Panel title="最近推送" tools={<span className="text-xs text-zinc-500">最近 20 条</span>}>
      <div className="overflow-x-auto">
        <table className={table}>
          <thead>
            <tr>
              {["推送时间", "被叫号码", "工单号", "职场", "创建人", "处理结果"].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.map((e) => (
              <tr key={e.callSessionId}>
                <td>{stamp(e.receivedAt)}</td>
                <td>{e.calledNumberDisplay || "—"}</td>
                <td className="font-medium">{e.workOrderNumber}</td>
                <td>{e.siteKey === "shenghua" ? "盛华" : e.siteKey === "chunke" ? "春客" : "—"}</td>
                <td>{e.creator?.name ?? "待分配"}</td>
                <td>
                  <span
                    className={
                      e.eventType === "CREATE"
                        ? badge
                        : "rounded-full bg-orange-100 px-2 py-1 text-xs text-orange-900"
                    }
                  >
                    {e.eventType === "CREATE" ? "已建单" : "加急提醒"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!data?.length && (
        <p className="py-5 text-center text-zinc-500">
          {error?.message ?? (data ? "暂无推送" : "正在加载…")}
        </p>
      )}
    </Panel>
  );
}

export default function CallLossPage() {
  const utils = trpc.useUtils();
  const config = trpc.callLoss.getConfig.useQuery(undefined, { refetchOnWindowFocus: false });
  const overview = trpc.callLoss.overview.useQuery(undefined, { refetchInterval: 30000 });
  const managers = trpc.callLoss.managerOptions.useQuery();
  const [draft, setDraft] = useState<Partial<Config>>({});
  const [conflict, setConflict] = useState(false);
  const [base, setBase] = useState<Config | null>(null);
  const current = base ?? config.data;
  const change = (patch: Partial<Config>) => {
    if (current) setBase(current);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const mutation = trpc.callLoss.updateConfig.useMutation({
    onError: (e) => {
      if (e.data?.code === "CONFLICT") {
        setConflict(true);
        toast.error("配置已被更新，请刷新后重试");
      } else toast.error(e.message);
    },
  });
  if (!current)
    return (
      <div className="p-6">
        {config.error?.message ?? "正在读取呼损配置…"}
        <Button variant="ghost" onClick={() => config.refetch()}>
          重新加载
        </Button>
      </div>
    );
  const form = { ...current, ...draft };
  const busy = mutation.isPending || conflict;
  async function save(patch: Partial<Config>) {
    if (!current || busy) return;
    const { version, id, cursor, updatedAt, updatedBy, ...rest } = current;
    try {
      const result = await mutation.mutateAsync({ ...rest, ...patch, expectedVersion: version });
      utils.callLoss.getConfig.setData(undefined, result);
      setBase(result);
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !(k in patch))));
      toast.success("配置已保存");
    } catch {
      /* onError handles server validation */
    }
  }
  async function refresh() {
    const next = await config.refetch();
    if (next.error) {
      toast.error(next.error.message);
      return;
    }
    setBase(null);
    setDraft({});
    setConflict(false);
    void utils.callLoss.invalidate();
  }
  const weights = (n: number) => {
    const sh = Math.max(0, Math.min(100, Math.round(n)));
    change({ shenghuaWeight: sh, chunkeWeight: 100 - sh });
  };
  const stats = overview.data;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 pb-12 text-sm">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">呼损推送</h1>
          <p className="mt-1 text-muted-foreground">管理进线规则与工单分配 · 北京时间</p>
        </div>
        <Button
          variant="outline"
          disabled={mutation.isPending}
          onClick={() => {
            if (
              !Object.keys(draft).length ||
              window.confirm("重新读取将放弃尚未保存的更改，继续吗？")
            )
              void refresh();
          }}
        >
          <RefreshCw />
          刷新配置
        </Button>
      </header>
      {conflict && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900"
        >
          配置已被其他人更新。请刷新配置后重新编辑。
        </div>
      )}
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel
          title="推送总开关"
          tools={
            <div className="flex items-center gap-3">
              <span className={badge}>{current.masterEnabled ? "已开启" : "已暂停"}</span>
              <Switch
                aria-label="推送总开关"
                checked={current.masterEnabled}
                onCheckedChange={(masterEnabled) => save({ masterEnabled })}
                disabled={busy}
              />
            </div>
          }
        >
          <dl className="grid grid-cols-3 divide-x">
            {Object.entries({
              今日已推送: stats?.todayCount,
              启用线路: stats?.enabledLines,
              待分配兜底单: stats?.unassigned,
            }).map(([k, n]) => (
              <div key={k} className="px-3 first:pl-0">
                <dt className="text-xs text-zinc-500">{k}</dt>
                <dd className="mt-2 text-2xl font-semibold tabular-nums">{n ?? "—"}</dd>
              </div>
            ))}
          </dl>
          {overview.error && <p role="alert">{overview.error.message}</p>}
        </Panel>
        <Panel
          title="推送时段"
          tools={
            <span className={badge}>
              {!current.scheduleStart
                ? "全天"
                : current.scheduleStart + " – " + current.scheduleEnd}
            </span>
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="w-32"
              aria-label="开始时间"
              type="time"
              value={form.scheduleStart ?? ""}
              disabled={busy}
              onChange={(e) => change({ scheduleStart: e.target.value || null })}
            />
            至
            <Input
              aria-label="结束时间"
              className="w-32"
              type="time"
              value={form.scheduleEnd ?? ""}
              disabled={busy}
              onChange={(e) => change({ scheduleEnd: e.target.value || null })}
            />
            <Button
              className="ml-auto"
              disabled={busy}
              onClick={() => {
                if (
                  !!form.scheduleStart !== !!form.scheduleEnd ||
                  (form.scheduleStart && form.scheduleStart === form.scheduleEnd)
                )
                  return toast.error("请填写不同的开始和结束时间，或同时留空");
                void save({ scheduleStart: form.scheduleStart, scheduleEnd: form.scheduleEnd });
              }}
            >
              保存时段
            </Button>
          </div>
          <p className="mt-3 text-xs text-zinc-500">
            同时清空可恢复全天推送。结束早于开始时跨天生效。
          </p>
        </Panel>
      </div>
      <Panel
        title="职场自动分配"
        tools={
          <Button
            disabled={busy}
            onClick={() =>
              save({
                shenghuaEnabled: form.shenghuaEnabled,
                chunkeEnabled: form.chunkeEnabled,
                shenghuaManagerId: form.shenghuaManagerId,
                chunkeManagerId: form.chunkeManagerId,
                shenghuaWeight: form.shenghuaWeight,
                chunkeWeight: form.chunkeWeight,
              })
            }
          >
            保存分配
          </Button>
        }
      >
        <div className="grid gap-5 md:grid-cols-2">
          {(["shenghua", "chunke"] as const).map((key) => {
            const name = key === "shenghua" ? "盛华" : "春客";
            const id = form[`${key}ManagerId`];
            const enabled = form[`${key}Enabled`];
            const available = managers.data?.find((m) => m.id === id);
            return (
              <div key={key} className="rounded-lg border p-4">
                <div className="mb-4 flex items-center justify-between">
                  <strong>{name}职场</strong>
                  <Switch
                    disabled={busy}
                    aria-label={"启用" + name}
                    checked={enabled}
                    onCheckedChange={(value) => change({ [`${key}Enabled`]: value })}
                  />
                </div>
                <div className="flex items-end gap-4">
                  <label className="min-w-0 flex-1 space-y-2 text-xs text-zinc-600">
                    管理账号
                    <select
                      className="block h-9 w-full rounded-md border bg-white px-2 text-sm text-zinc-900"
                      disabled={busy || !managers.data}
                      value={id ?? ""}
                      onChange={(e) => change({ [`${key}ManagerId`]: e.target.value || null })}
                    >
                      <option value="">未绑定</option>
                      {id && !available && <option value={id}>原账号不可用</option>}
                      {managers.data?.map((m) => (
                        <option key={m.id} value={m.id} disabled={!m.eligible}>
                          {m.name}
                          {m.team ? " · " + m.team : ""}
                          {!m.eligible ? "（不可分配）" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label htmlFor={key + "-weight"} className="space-y-2 text-xs text-zinc-600">
                    承接比例 (%)
                    <Input
                      id={key + "-weight"}
                      className="w-24 text-zinc-950"
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      disabled={busy}
                      aria-label={name + "比例"}
                      value={form[`${key}Weight`]}
                      onChange={(e) =>
                        weights(
                          key === "shenghua"
                            ? Number(e.target.value)
                            : 100 - Number(e.target.value),
                        )
                      }
                    />
                  </label>
                </div>
                {enabled && !available?.eligible && (
                  <p className="mt-2 text-xs text-amber-800">
                    管理账号不可用，分到此职场的新单将进入待分配池。
                  </p>
                )}
              </div>
            );
          })}
        </div>
        {managers.error && <p role="alert">{managers.error.message}</p>}
        <div className="mt-5 flex items-center gap-4 font-medium tabular-nums">
          <span className="shrink-0">盛华 {form.shenghuaWeight}%</span>
          <input
            type="range"
            aria-label="盛华承接比例"
            min="0"
            max="100"
            disabled={busy}
            className="min-w-0 flex-1 accent-zinc-950"
            value={form.shenghuaWeight}
            onChange={(e) => weights(Number(e.target.value))}
          />
          <span className="shrink-0">春客 {form.chunkeWeight}%</span>
        </div>
        <p className="mt-4 rounded-md bg-zinc-50 p-3 text-xs leading-5 text-zinc-600">
          公共线路平滑加权轮转 · 仅非定向新单占配额 · 历史单不变 · 0% 不投。仅一个职场开启且比例大于
          0 时由其承接全部。双停或管理账号失效时进入待分配池。
        </p>
      </Panel>
      <Panel
        title="进线配置"
        tools={
          <Button
            disabled={busy}
            onClick={() =>
              save({
                enabledEndStatuses: form.enabledEndStatuses,
                emptyAgentAsLoss: form.emptyAgentAsLoss,
              })
            }
          >
            保存规则
          </Button>
        }
      >
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-sm"
          role="status"
        >
          <span>
            {form.enabledEndStatuses.length === 0
              ? "不限结束状态 · 未勾选时接收所有状态，包括未列出的状态"
              : "按指定状态筛选 · 已选 " + form.enabledEndStatuses.length + " 项"}
            {draft.enabledEndStatuses !== undefined && "（待保存）"}
          </span>
          {form.enabledEndStatuses.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => change({ enabledEndStatuses: [] })}
            >
              改为不限
            </Button>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(statuses).map(([k, v]) => (
            <label key={k} htmlFor={"status-" + k} className="flex items-center gap-2">
              <Checkbox
                id={"status-" + k}
                disabled={busy}
                checked={form.enabledEndStatuses.includes(k)}
                onCheckedChange={(checked) =>
                  change({
                    enabledEndStatuses: checked
                      ? [...form.enabledEndStatuses, k]
                      : form.enabledEndStatuses.filter((x) => x !== k),
                  })
                }
              />
              {v}
            </label>
          ))}
        </div>
        <label htmlFor="empty-agent" className="mt-5 flex items-center gap-2 border-t pt-4">
          <Checkbox
            id="empty-agent"
            disabled={busy || !form.enabledEndStatuses.length}
            checked={form.emptyAgentAsLoss}
            onCheckedChange={(v) => change({ emptyAgentAsLoss: v === true })}
          />
          客服账号为空也视为呼损
        </label>
        <p className="mt-2 text-xs text-zinc-500">
          {form.enabledEndStatuses.length === 0
            ? "不限状态时，空账号规则不参与筛选。要暂停推送，请关闭推送总开关。"
            : "勾选空账号规则后，即使结束状态未选中，客服账号为空的进线也会通过。取消全部状态将恢复不限。"}
        </p>
      </Panel>
      <Lines config={config.data ?? current} managers={managers.data ?? []} />
      <Recent />
    </div>
  );
}
