import type { AppRouter } from "@insuredesk/api";
import {
  KS_PAGE_SIZES,
  type KsOverview,
  ksBatchNames,
  ksOverview,
  ksStates,
} from "@insuredesk/shared";
import { keepPreviousData } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { SlidersHorizontal, Wallet } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useAuth } from "@/contexts/AuthContext";
import { formatDateTime } from "@/lib/datetime";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";
import Batch from "./Batch";
import { Controls } from "./Controls";
import { ProgressBadge } from "./OaProgress";
import { AccountNumber, Btn, label, Modal, Proof, useSave } from "./parts";

const shanghaiDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const money = (n: number) =>
  "¥ " + Math.floor(n / 100).toLocaleString("zh-CN") + "." + String(n % 100).padStart(2, "0");

export default function KaisenPage() {
  const [params, change] = useSearchParams();
  const { hasPermission } = useAuth();
  const batch = params.get("batch");
  const [q, search] = useState(""),
    [bankQ, setBankQ] = useState(""),
    [reserveQ, setReserveQ] = useState(""),
    [bankState, setBankState] = useState<KsOverview["bankState"]>(""),
    [reserveMethod, setMethod] = useState<KsOverview["reserveMethod"]>(""),
    [modal, open] = useState("");
  const batches = usePager(),
    pending = usePager(),
    bank = usePager(),
    reserve = usePager();
  function resetFilters() {
    batches.go(1);
    bank.go(1);
    reserve.go(1);
  }
  const from = params.get("from") || undefined,
    to = params.get("to") || undefined;
  const today = shanghaiDay.format(new Date());
  const shortcuts = [
    ["全部", "", ""],
    ["今天", today, today],
    [
      "近 7 天",
      shanghaiDay.format(new Date(Date.parse(today + "T00:00:00+08:00") - 6 * 86400000)),
      today,
    ],
    ["本月", today.slice(0, 8) + "01", today],
  ] as const;
  function dates(start?: string, end?: string) {
    const next = new URLSearchParams(params);
    if (start) next.set("from", start);
    else next.delete("from");
    if (end) next.set("to", end);
    else next.delete("to");
    resetFilters();
    change(next, { replace: true });
  }
  const input = {
    page: batches.page,
    pageSize: batches.size,
    q,
    from,
    to,
    pendingPage: pending.page,
    pendingPageSize: pending.size,
    bankPage: bank.page,
    bankPageSize: bank.size,
    bankState,
    bankQ,
    reserveQ,
    reservePage: reserve.page,
    reservePageSize: reserve.size,
    reserveMethod,
  };
  const parsed = ksOverview.safeParse(input);
  const { data, error, isFetching, isPlaceholderData, refetch } = trpc.kaisen.overview.useQuery(
    input,
    {
      enabled: !batch && parsed.success,
      gcTime: 0,
      placeholderData: keepPreviousData,
      refetchInterval: 30000,
      retry: false,
    },
  );
  const group = trpc.kaisen.group.useMutation();
  const { busy, run } = useSave();
  const c = data?.config;
  const s = data?.summary;
  const cards = s
    ? ([
        ["已实付总金额", s.paidCents, s.paidCount, "银行卡 + 备用金已实付合计"],
        ["银行卡已实付", s.bankPaidCents, s.bankPaidCount, "银行卡通道已实付"],
        ["备用金已实付", s.reservePaidCents, s.reservePaidCount, "微信 + 支付宝已实付"],
        ["总的在途打款", s.pendingCents, s.pendingCount, "待组批与已入批待打款合计"],
      ] as const)
    : [];

  const view = (id: string) => {
    open("");
    const next = new URLSearchParams(params);
    next.set("batch", id);
    change(next);
  };
  const create = () =>
    run(async () => {
      const created = await group.mutateAsync();
      if (created) view(created);
      else toast.warning("无符合条件的待打款记录");
      open("");
    });
  return (
    <div className="ks ks-page">
      <div className="ks-wrap ks-stack">
        <div className="ks-flow ks-spread">
          <div>
            <h1 className="ks-flow">
              <Wallet aria-hidden size={23} />
              凯森打款
            </h1>
            <div className="ks-muted">批次提报、审批与结果回填（元）</div>
          </div>
          {!batch && (
            <div className="ks-flow">
              <Btn disabled={isFetching || !parsed.success} onClick={() => refetch()}>
                刷新
              </Btn>
              {c && hasPermission("role.edit_permission") && (
                <Btn onClick={() => open("settings")}>
                  <SlidersHorizontal size={15} />
                  模块设置
                </Btn>
              )}
            </div>
          )}
        </div>
        {!batch && (
          <div className="ks-card ks-period">
            <div className="ks-flow">
              {shortcuts.map(([title, start, end]) => (
                <Btn
                  key={title}
                  aria-pressed={(from ?? "") === start && (to ?? "") === end}
                  onClick={() => dates(start, end)}
                >
                  {title}
                </Btn>
              ))}
            </div>
            <div className="ks-flow">
              <label>
                开始日期
                <input type="date" value={from ?? ""} onChange={(e) => dates(e.target.value, to)} />
              </label>
              <label>
                结束日期
                <input type="date" value={to ?? ""} onChange={(e) => dates(from, e.target.value)} />
              </label>
              <Btn disabled={!from && !to} onClick={() => dates()}>
                清空日期
              </Btn>
            </div>
            <div className="ks-search">
              <input
                aria-label="搜索批次"
                placeholder="批次号、OA 单号、工单号、保单号、退费申请号、收款人、打款编号或尾号"
                type="search"
                maxLength={100}
                value={q}
                onChange={(e) => {
                  resetFilters();
                  search(e.target.value);
                }}
              />
            </div>
          </div>
        )}
        {batch ? (
          <Batch
            key={batch}
            id={batch}
            back={() => {
              const next = new URLSearchParams(params);
              next.delete("batch");
              change(next);
            }}
          />
        ) : !parsed.success ? (
          <p role="alert" className="ks-fail">
            {parsed.error.issues[0]?.message}
          </p>
        ) : error ? (
          <p role="alert" className="ks-fail">
            {error.message}。请核对提单管理和全部工单查看权限。
          </p>
        ) : !data || !c ? (
          <p>正在核对批次…</p>
        ) : (
          <>
            {c.paused && (
              <p className="ks-note">打款操作暂停中。历史结果仍可查询，不会自动重提。</p>
            )}
            <section
              aria-label="金额汇总"
              aria-busy={isPlaceholderData}
              className="ks-stack ks-overview"
            >
              {isPlaceholderData && (
                <p role="status" className="ks-muted">
                  正在更新，暂显示上次查询结果…
                </p>
              )}
              <div className="ks-summary">
                {cards.map(([title, amount, count, hint]) => (
                  <div className="ks-card" key={title}>
                    <div className="ks-flow ks-spread">
                      <h2>{title}</h2>
                      <span>{count} 笔</span>
                    </div>
                    <strong>{money(amount)}</strong>
                    <div className="ks-muted">{hint}</div>
                  </div>
                ))}
              </div>
              <p className="ks-muted">
                上海时间 · 每 30
                秒刷新，统计全部匹配页，均不含作废。实付按付款日，缺失时依次取结果日、申请日。在途按申请日，含银行卡和备用金。
              </p>
            </section>
            <section className="ks-card ks-stack" aria-label="待组批">
              <div className="ks-flow ks-spread">
                <div className="ks-flow">
                  <h2>待组批 · {data.pendingCount} 笔</h2>
                  <span className="ks-tag">
                    {c.paused ? (
                      "已暂停"
                    ) : !c.autoBatch ? (
                      "待手动组批"
                    ) : data.next ? (
                      <Countdown next={data.next} />
                    ) : (
                      "暂无自动组批计划"
                    )}
                  </span>
                </div>
                <div className="ks-flow">
                  {c.manual && !c.paused && (
                    <Btn
                      disabled={!data.pendingCount || busy || isPlaceholderData}
                      onClick={() => open("group")}
                    >
                      手动提前组批
                    </Btn>
                  )}
                </div>
              </div>
              <p className="ks-muted">
                全部银行卡队列，不受日期与搜索影响。
                {c.autoBatch && !c.paused && (
                  <>
                    满 {c.batchSize} 笔或等待 {c.waitMinutes} 分钟自动组批，解散后冷却 5 分钟。
                  </>
                )}
              </p>
              {!c.authorized.length && (
                <div className="ks-note">
                  未登记商户明文授权。银行卡申请已拦截。管理员可在「模块设置」登记已获授权的主体。
                </div>
              )}
              <div className="ks-table">
                <table>
                  <thead>
                    <tr>
                      {[
                        "工单号",
                        "保单号",
                        "收款人",
                        "银行卡号",
                        "金额（元）",
                        "申请时间（上海）",
                      ].map((title) => (
                        <th key={title}>{title}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.pending.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <Link className="ks-link" to={"/tickets/" + row.ticketId}>
                            {row.workOrderNumber}
                          </Link>
                        </td>
                        <td>{row.policyNo || "—"}</td>
                        <td>{row.holderName}</td>
                        <td>
                          <AccountNumber info={row} />
                        </td>
                        <td>{money(row.cents)}</td>
                        <td>{time.format(new Date(row.createdAt))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!data.pending.length && <p className="ks-muted">目前没有待组批记录。</p>}
              <Pager title="待组批" total={data.pendingCount} pager={pending} />
            </section>
            <section className="ks-card ks-stack" aria-label="批次记录">
              <div className="ks-flow ks-spread">
                <h2>批次记录 · {data.count}</h2>
              </div>
              <div className="ks-table">
                <table>
                  <thead>
                    <tr>
                      <th>批次 / 创建时间</th>
                      <th>审批进度</th>
                      <th>OA 单号</th>
                      <th>已处理</th>
                      <th>申请金额</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.batches.map((b) => (
                      <tr key={b.id}>
                        <td>
                          <button
                            type="button"
                            className="ks-link"
                            title={b.id}
                            onClick={() => view(b.id)}
                          >
                            {b.id.slice(0, 8)}
                          </button>
                          <div className="ks-muted">{formatDateTime(b.createdAt)}</div>
                        </td>
                        <td>
                          <span className={"ks-tag " + (b.lastError ? "warn" : "")}>
                            {b.connector === "dissolved" ? "已解散" : label(ksBatchNames, b.state)}
                          </span>
                          {b.connector === "feishu" && b.oaNo && <ProgressBadge batch={b} />}
                          {b.lastError && <span className="ks-fail"> 需核实</span>}
                        </td>
                        <td>{b.oaProgress?.serialNumber || b.oaNo || "—"}</td>
                        <td>
                          {b.transfers.filter((i) => ["paid", "failed"].includes(i.state)).length} /{" "}
                          {b.count}
                        </td>
                        <td>¥ {b.total}</td>
                        <td>
                          <Btn onClick={() => view(b.id)}>查看明细</Btn>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!data.batches.length && (
                <div className="py-12 text-center ks-muted">
                  {q || from || to
                    ? "无匹配批次"
                    : "暂无批次。凯森工单进入待打款后，可自动或手动生成批次。"}
                </div>
              )}
              <Pager title="批次记录" total={data.count} pager={batches} />
            </section>
            {data.bankSummary && (
              <Details
                bank
                data={data}
                pager={bank}
                query={bankQ}
                search={setBankQ}
                updating={isPlaceholderData}
                value={bankState}
                filter={(value) => {
                  setBankState(value);
                  bank.go(1);
                }}
              />
            )}
            {data.reserveSummary && (
              <Details
                bank={false}
                data={data}
                pager={reserve}
                query={reserveQ}
                search={setReserveQ}
                updating={isPlaceholderData}
                value={reserveMethod}
                filter={(value) => {
                  setMethod(value);
                  reserve.go(1);
                }}
              />
            )}
            {modal === "settings" && <Controls seed={c} close={() => open("")} />}
            {modal === "group" && (
              <Modal
                title="提前汇总待打款记录"
                sub={
                  "本次按提交时队列中最早的 " +
                  c.batchSize +
                  " 笔组批，未满也会汇总。组批后锁定收款资料。"
                }
                close={() => open("")}
              >
                <div>
                  当前预计 {data.pendingGroupPreview.count} 笔，合计{" "}
                  {money(data.pendingGroupPreview.cents)}
                </div>
                <p className="ks-note">
                  {c.autoOA
                    ? "自动提单已开启，请确认待提报批次。"
                    : "只创建待提报批次，后续请人工登记 OA 单号。"}
                </p>
                <Btn primary disabled={busy} onClick={create}>
                  确认组批
                </Btn>
              </Modal>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const methods = [
  ["", "全部"],
  ["wechat", "微信"],
  ["alipay", "支付宝"],
] as const;
const time = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
function Countdown({ next }: { next: number }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((next - now) / 1000);
  return (
    <>
      {seconds > 0
        ? "预计 " + Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒后自动组批"
        : "等待自动组批"}
    </>
  );
}
function usePager() {
  const [page, go] = useState(1),
    [size, setSize] = useState<KsOverview["pageSize"]>(KS_PAGE_SIZES[0]);
  return {
    page,
    go,
    size,
    resize: (size: KsOverview["pageSize"]) => {
      setSize(size);
      go(1);
    },
  };
}
type Pagination = ReturnType<typeof usePager>;
function Pager({
  title,
  total,
  pager: { page, size, go, resize },
}: {
  title: string;
  total: number;
  pager: Pagination;
}) {
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className="ks-pager ks-flow ks-spread">
      <div className="ks-flow">
        共 {total} 条 · 每页显示
        <select
          aria-label={title + "每页条数"}
          value={size}
          onChange={(e) => resize(Number(e.target.value) as typeof size)}
        >
          {KS_PAGE_SIZES.map((n) => (
            <option value={n} key={n}>
              {n} 条
            </option>
          ))}
        </select>
      </div>
      {(pages > 1 || page > 1) && (
        <div className="ks-flow">
          <Btn disabled={page <= 1} onClick={() => go(page - 1)}>
            上一页
          </Btn>
          第 {page} / {pages} 页
          <Btn disabled={page >= pages} onClick={() => go(page + 1)}>
            下一页
          </Btn>
        </div>
      )}
    </div>
  );
}
const bankFilters = [
  ["", "全部"],
  ["paid", "已实付"],
  ["pending", "在途待打款"],
  ["issue", "失败 / 待核实"],
] as const;
type Overview = inferRouterOutputs<AppRouter>["kaisen"]["overview"];
type Filter<T> = { value: T; filter: (value: T) => void };
function Details(
  props: {
    query: string;
    search: (value: string) => void;

    data: Overview;
    pager: Pagination;
    updating: boolean;
  } & (
    | ({ bank: true } & Filter<KsOverview["bankState"]>)
    | ({ bank: false } & Filter<KsOverview["reserveMethod"]>)
  ),
) {
  const { data, pager, updating, bank } = props;
  const { bankSummary: b, reserveSummary: r } = data;
  const rows = bank ? data.banks : data.reserves;
  const count = bank ? data.bankCount : data.reserveCount;
  const title = bank ? "银行卡打款明细" : "备用金打款明细";

  const totals = bank
    ? ([
        ["全部银行卡", b.totalCount, b.totalCents, b.paidCount, b.paidCents],
        ["已实付", b.paidCount, b.paidCents],
        ["待组批", b.waitingCount, b.waitingCents],
        ["已入批待打款", b.batchedCount, b.batchedCents],
        ["失败 / 待核实", b.issueCount, b.issueCents],
      ] as const)
    : ([
        ["全部备用金", r.totalCount, r.totalCents, r.paidCount, r.paidCents],
        ["微信", r.wechatCount, r.wechatCents, r.wechatPaidCount, r.wechatPaidCents],
        ["支付宝", r.alipayCount, r.alipayCents, r.alipayPaidCount, r.alipayPaidCents],
        ["待付款", r.waitingCount, r.waitingCents],
        ["失败 / 待核实", r.issueCount, r.issueCents],
      ] as const);
  return (
    <section className="ks-card ks-stack ks-reserves" aria-label={title}>
      <div className="ks-flow ks-spread">
        <h2>{title}</h2>
      </div>
      <div className="ks-reserve-stats">
        {totals.map(([name, n, cents, paid, paidCents]) => (
          <div key={name}>
            <div>
              {name} · {n} 笔
            </div>
            <strong>{money(cents)}</strong>
            {paid !== undefined && paidCents !== undefined && (
              <div className="ks-muted">
                已付 {paid} 笔 · {money(paidCents)}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="ks-flow ks-spread">
        <div className="ks-flow">
          {props.bank
            ? bankFilters.map(([key, name]) => (
                <Btn
                  key={key}
                  aria-pressed={key === props.value}
                  primary={key === props.value}
                  onClick={() => props.filter(key)}
                >
                  {name}
                </Btn>
              ))
            : methods.map(([key, name]) => (
                <Btn
                  key={key}
                  aria-pressed={key === props.value}
                  primary={key === props.value}
                  onClick={() => props.filter(key)}
                >
                  {name}
                </Btn>
              ))}
          {updating && <span>正在更新…</span>}
        </div>
        <div className="ks-search ks-detail-search">
          <input
            type="search"
            aria-label={"搜索" + title}
            maxLength={100}
            placeholder={
              bank
                ? "搜索工单号、保单号、退费申请号、收款人、批次号或 OA 单号"
                : "搜索工单号、保单号、退费申请号、收款人或改用原因"
            }
            value={props.query}
            onChange={(e) => {
              pager.go(1);
              props.search(e.target.value);
            }}
          />
        </div>
      </div>
      <div>
        <span className="ks-muted">
          日期与顶部搜索影响全部统计，{bank ? "状态" : "方式"}与明细搜索只筛选下方明细。
        </span>
      </div>
      <div className="ks-table">
        <table>
          <thead>
            <tr>
              {[
                "工单号",
                "保单号",
                "收款人",
                ...(bank ? ["银行卡号", "所属批次 / OA 单号"] : ["打款方式", "收款账号"]),
                "金额（元）",
                "状态",
                bank ? "备注 / 说明" : "改用原因 / 备注",
                "时间（上海）",
                "凭证",
              ].map((title) => (
                <th key={title}>{title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const paid = row.state === "paid";
              const at = paid ? (row.paidAt ?? row.resultAt ?? row.createdAt) : row.createdAt;
              return (
                <tr key={row.id}>
                  <td>
                    <Link className="ks-link" to={"/tickets/" + row.ticketId}>
                      {row.workOrderNumber}
                    </Link>
                  </td>
                  <td>{row.policyNo || "—"}</td>
                  <td>{row.holderName}</td>
                  {!bank && <td>{row.method === "wechat" ? "微信" : "支付宝"}</td>}
                  <td>
                    <AccountNumber info={row} />
                  </td>
                  {"batchId" in row && (
                    <td>
                      {row.batchId ? (
                        <Link className="ks-link" to={"/kaisen?batch=" + row.batchId}>
                          {row.batchId.slice(0, 8)} · {row.oaNo || "—"}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                  )}
                  <td>{money(row.cents)}</td>
                  <td>
                    <span
                      className={
                        ["failed", "review"].includes(row.state) ? "ks-tag warn" : "ks-tag"
                      }
                    >
                      {label(ksStates, row.state)}
                    </span>
                  </td>
                  <td className="ks-reserve-note">
                    {[
                      "changeReason" in row ? row.changeReason : null,
                      row.amountReason,
                      row.resultNote,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </td>
                  <td>
                    {paid && row.paidAt ? "打款" : paid && row.resultAt ? "结果" : "申请"}{" "}
                    {time.format(new Date(at))}
                  </td>
                  <td>
                    {row.hasProof ? <Proof id={row.id} name={row.holderName} info={row} /> : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="ks-muted">无匹配的{bank ? "银行卡" : "备用金"}记录</p>}
      <Pager title={title} total={count} pager={pager} />
    </section>
  );
}
