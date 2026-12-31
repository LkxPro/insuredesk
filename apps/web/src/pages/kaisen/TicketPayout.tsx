import {
  KS_AGREED,
  KS_BANK_FAILURE_REASON,
  KS_LOST,
  ksBatchNames,
  ksMethods,
  ksModes,
  ksStages,
  ksStates,
  NO_REFUND_COMPLETION_STATUS_ID,
} from "@insuredesk/shared";
import { useState } from "react";
import { Link } from "react-router";
import { formatDateTime } from "@/lib/datetime";
import { trpc } from "@/lib/trpc";
import type { TicketDetail } from "../tickets/ticket-detail";
import {
  Btn,
  label,
  Modal,
  Proof,
  RecipientInfo,
  type ResultInput,
  ResultModal,
  useSave,
} from "./parts";

type Mode = "full" | "cash" | "negotiated";
type Visit = "lost" | "received" | "dispute" | "unpaidLost";
export function TicketPayout({ ticket: t }: { ticket: TicketDetail }) {
  const { data: v, error } = trpc.kaisen.detail.useQuery(t.id, {
    gcTime: 0,
    refetchInterval: 30000,
    retry: false,
  });
  const classify = trpc.kaisen.classify.useMutation(),
    apply = trpc.kaisen.submit.useMutation(),
    withdraw = trpc.kaisen.withdraw.useMutation();
  const receive = trpc.kaisen.receive.useMutation(),
    visit = trpc.kaisen.visit.useMutation(),
    resolve = trpc.ticket.resolve.useMutation();
  const { run, busy } = useSave();
  const [modal, show] = useState("");
  const [item, setItem] = useState<ResultInput | null>(null);
  const [note, setNote] = useState("");
  const [result, choose] = useState<Visit>("received");
  const [method, setMethod] = useState<keyof typeof ksMethods>("bank");
  const [amount, setAmount] = useState("");
  const [choice, setChoice] = useState<string>();
  const reasons = trpc.kaisenReserveReason.options.useQuery(undefined, {
    enabled: modal === "submit" && method !== "bank",
    staleTime: 0,
    refetchInterval: 15000,
  });
  const options = reasons.isError ? [] : (reasons.data ?? []);
  const d = t.refundDetail;
  if (error && t.ksStage)
    return <p className="text-sm text-destructive">打款信息加载失败，请刷新后重试</p>;
  if (!v || !d) return null;
  const k = v.record,
    rules = v.rules;
  const closureHint = rules.callback
    ? "完结后无法重开，将按成功实付金额回传弘梵。"
    : "完结后无法重开，当前未开启弘梵回传。";
  const open = t.status !== "completed";
  const legacy = !k || k.stage === "other";
  if (legacy && (!v.admin || !open)) return null;
  const act = v.canAct && (!rules.paused || k?.stage === "paid") && open;
  const fallback = k?.stage === "failed";
  const previous = fallback ? k?.transfers.filter((r) => r.state === "failed").at(-1) : undefined;
  const proposed = choice ?? (previous?.method === "bank" ? KS_BANK_FAILURE_REASON : "");
  const selected = options.some((r) => r.name === proposed) ? proposed : "";
  const submit = act && (fallback || (k?.stage === "collect" && rules.intake));
  const close = () => {
    show("");
    setNote("");
  };
  const lastVisit = v.progress?.recent;
  const paid = k?.stage === "paid";
  const visitCode = paid
    ? lastVisit === "回访 · 到账"
      ? KS_AGREED
      : lastVisit === "回访 · 失联" && v.progress?.canClose
        ? KS_LOST
        : null
    : !legacy &&
        lastVisit === "回访 · 未付失联" &&
        (k?.stage === "failed" || k?.stage === "collect")
      ? NO_REFUND_COMPLETION_STATUS_ID
      : null;
  const endings: Record<string, string> = {
    [KS_AGREED]: "达成一致退费",
    [KS_LOST]: "已打款多次失联",
    [NO_REFUND_COMPLETION_STATUS_ID]: "未退费结案",
  };
  const mode = () => (
    <label>
      退费口径
      <select name="mode" defaultValue={k?.mode === "unknown" || !k ? "" : k.mode} required>
        <option value="" disabled>
          请核实退款口径
        </option>
        {(["negotiated", "cash", "full"] as const).map((m) => (
          <option key={m} value={m}>
            {ksModes[m]}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="ks">
      <section className="ks-card ks-stack">
        <div className="ks-flow ks-spread">
          <h2>
            {legacy
              ? "退费主体核实"
              : k.stage === "verify"
                ? "退费异常 · 主体待确认"
                : "退费异常（凯森）"}
          </h2>
          {!legacy && <span className="ks-tag">{label(ksStages, k.stage)}</span>}
        </div>
        {k && (
          <div className="ks-muted">
            主体 {k.entity || "待核实"}　·　通道 {k.payChannel || "待核实"}　·　
            {label(ksModes, k.mode)}
          </div>
        )}
        {rules.paused && <p className="ks-note">打款已暂停，已付工单仍可回访结案。</p>}
        {v.admin &&
          open &&
          rules.intake &&
          !rules.paused &&
          (legacy || k.stage === "verify" || (k.stage === "collect" && !k.transfers.length)) && (
            <div className="ks-flow">
              <Btn onClick={() => show("verify")}>核实经营主体</Btn>
              <span className="ks-muted">核实后可纳入凯森流程</span>
            </div>
          )}
        {!legacy && k.stage === "verify" && (
          <div className="ks-note">主体或通道不明确，请由提单管理人员核实后再处理。</div>
        )}
        {paid && <p>已记录失联 {v.progress?.lost ?? 0}/2 次</p>}

        {!legacy && (
          <div className="ks-flow">
            <span className="ks-muted">本单应退</span>
            <strong className="ks-amount">¥ {d.expectedAmount}</strong>
            <span className="ks-muted">共 {d.refundTrades.length} 期 · 另行补退需弘梵新申请</span>
          </div>
        )}
        {k?.transfers.map((r, i) => (
          <div className="ks-stack ks-line" key={r.id}>
            <div className="ks-flow ks-spread">
              <strong>
                {i + 1}. {label(ksMethods, r.method)}　¥ {r.amount}
              </strong>
              <span className={"ks-tag " + (["failed", "review"].includes(r.state) ? "warn" : "")}>
                {label(ksStates, r.state)}
              </span>
            </div>
            <div className="ks-muted">
              <RecipientInfo name={r.recipient.name} info={r.recipient} />
              {r.paidAt
                ? "实付 " + formatDateTime(r.paidAt)
                : "申请 " + formatDateTime(r.createdAt)}
              <div className="ks-ident">{r.id}</div>
              {r.batch && (
                <div>
                  批次 {r.batchId?.slice(0, 8)}　{label(ksBatchNames, r.batch.state)} {r.batch.oaNo}
                </div>
              )}
              {r.amountReason && <p>金额依据　{r.amountReason}</p>}
              {r.changeReason && <p>渠道说明　{r.changeReason}</p>}
              {r.resultNote && <p>结果说明　{r.resultNote}</p>}
            </div>
            <div className="ks-flow">
              {r.receipt && <Proof id={r.id} name={r.recipient.name} info={r.recipient} />}
              {r.batchId && v.admin && (
                <Link className="ks-link" to={"/kaisen?batch=" + r.batchId}>
                  批次详情
                </Link>
              )}
              {act && r.state === "waiting" && (
                <Btn onClick={() => show("withdraw" + r.id)}>撤回未付申请</Btn>
              )}
              {act &&
                v.own &&
                r.method !== "bank" &&
                rules.reserve &&
                ["waiting", "review"].includes(r.state) && (
                  <Btn
                    primary
                    onClick={() =>
                      setItem({ id: r.id, ticketId: t.id, batchId: null, amount: r.amount })
                    }
                  >
                    备用金打款结果
                  </Btn>
                )}
            </div>
          </div>
        ))}
        {act && !legacy && (
          <div className="ks-flow">
            {submit && (
              <Btn
                primary
                disabled={busy}
                onClick={() => {
                  setChoice(undefined);
                  setMethod(fallback ? "wechat" : "bank");
                  setAmount(previous?.amount ?? d.expectedAmount);
                  show("submit");
                }}
              >
                {fallback ? "追加备用金退款" : "填写打款信息"}
              </Btn>
            )}
            {(paid || fallback || k.stage === "collect") && (
              <Btn
                onClick={() => {
                  choose(paid ? "received" : "unpaidLost");
                  show("visit");
                }}
              >
                {paid ? "记录回访" : "记录未付失联"}
              </Btn>
            )}
            {visitCode && (
              <Btn primary onClick={() => show("close")}>
                {endings[visitCode]}
              </Btn>
            )}
          </div>
        )}
        {v.logs.length > 0 && (
          <details>
            <summary className="ks-muted">打款操作记录 · {v.logs.length}</summary>
            {v.logs.map((l) => (
              <div key={l.id} className="ks-muted">
                {formatDateTime(l.createdAt)}　{l.event} {l.detail}
              </div>
            ))}
          </details>
        )}
      </section>
      {modal === "verify" && (
        <Modal
          title="核实主体和退费口径"
          sub={t.workOrderNumber + " · 请依据弘梵资料核实，保单号无法单独识别主体。"}
          close={close}
        >
          <form
            className="ks-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void run(
                () =>
                  classify.mutateAsync({
                    ticketId: t.id,
                    entity: String(data.get("entity")),
                    payChannel: String(data.get("payChannel")),
                    kaisen: data.get("kind") === "yes",
                    reason: note,
                    mode: data.get("mode") as Mode,
                  }),
                "已记录主体核实结果",
                close,
              );
            }}
          >
            <label>
              分支
              <select name="kind" defaultValue="" required>
                <option disabled value="">
                  请选择
                </option>
                <option value="yes">凯森</option>
                <option value="no">非凯森</option>
              </select>
            </label>
            <label>
              经营主体编码或简称
              <input name="entity" required defaultValue={k?.entity} placeholder="按实际主体填写" />
            </label>
            <label>
              原支付通道
              <input name="payChannel" required defaultValue={k?.payChannel} />
            </label>
            {mode()}
            <label>
              核实依据
              <input
                required
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={240}
              />
            </label>
            <Btn type="submit" primary disabled={busy}>
              确认归类
            </Btn>
          </form>
        </Modal>
      )}
      {modal === "submit" && submit && (
        <Modal
          title={fallback ? "追加备用金打款" : "核对打款申请"}
          sub={
            t.workOrderNumber +
            " · " +
            (d.holderName || "缺姓名") +
            " · " +
            (d.policyNo || "缺保单号")
          }
          close={close}
        >
          <form
            className="ks-stack"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              void run(
                () =>
                  apply.mutateAsync({
                    ticketId: t.id,
                    method,
                    same: false,
                    actual: amount,
                    amountReason: String(fd.get("amountReason") ?? ""),
                    account: String(fd.get("account")),
                    bank: String(fd.get("bank") ?? ""),
                    branch: String(fd.get("branch") ?? ""),
                    reason: String(fd.get("reason") ?? ""),
                    checked: true,
                  }),
                "已提交打款申请",
                close,
              );
            }}
          >
            <div className="ks-note">
              {d.refundTrades.map((x) => "M" + x.tradeNo + " ¥" + x.expectedAmount).join("　")}
              　合计 ¥ {d.expectedAmount}
            </div>
            <p>退保方式 · {label(ksModes, k?.mode ?? "unknown")}</p>
            {previous && (
              <p className="ks-note">
                保留上次申请金额 ¥ {previous.amount}，请核实失败原因，切勿重复支付。
              </p>
            )}
            <label>
              付款方式
              <select
                value={method}
                onChange={(e) => {
                  setChoice(undefined);
                  setMethod(e.target.value as typeof method);
                }}
              >
                {!fallback && <option value="bank">商户号代打款 · 本人银行卡</option>}
                <option value="wechat" disabled={!rules.reserve}>
                  备用金 · 微信
                </option>
                <option value="alipay" disabled={!rules.reserve}>
                  备用金 · 支付宝
                </option>
              </select>
            </label>
            {method === "bank" && !rules.authorized && (
              <p className="ks-note">
                该主体未登记商户明文授权。确认授权后由管理员在「凯森打款」设置。
              </p>
            )}
            <div className="ks-grid">
              <label>
                本次实退金额
                <input
                  name="actual"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  readOnly={fallback}
                  inputMode="decimal"
                  required
                  maxLength={14}
                />
              </label>
              {Number(amount) < Number(d.expectedAmount) && (
                <label>
                  少退原因
                  <input
                    name="amountReason"
                    defaultValue={previous?.amountReason ?? ""}
                    required
                    maxLength={240}
                  />
                </label>
              )}
            </div>
            <label>
              {method === "bank"
                ? "本人银行卡号"
                : method === "wechat"
                  ? "微信收款账号"
                  : "支付宝收款账号"}
              <input
                key={method}
                autoComplete="off"
                name="account"
                inputMode={method === "bank" ? "numeric" : "text"}
                maxLength={method === "bank" ? 19 : 80}
                required
              />
            </label>
            {method === "bank" ? (
              <div className="ks-grid ks-banks">
                <label>
                  <span>
                    开户行<small>（需填写银行全称）</small>
                  </span>
                  <input
                    aria-label="开户行"
                    name="bank"
                    required
                    placeholder="例如：中国建设银行"
                  />
                </label>
                <label>
                  <span>
                    开户支行<small>（填写银行APP中查询到的XX支行）</small>
                  </span>
                  <input
                    aria-label="开户支行"
                    name="branch"
                    required
                    placeholder="例如：北京中关村支行"
                  />
                </label>
              </div>
            ) : (
              <label>
                改用备用金原因
                <select
                  aria-label="改用备用金原因"
                  name="reason"
                  required
                  value={selected}
                  onChange={(e) => setChoice(e.target.value)}
                  disabled={!options.length}
                >
                  <option value="">请选择改用备用金原因</option>
                  {options.map((r) => (
                    <option key={r.id} value={r.name}>
                      {r.name}
                    </option>
                  ))}
                </select>
                {!options.length && (
                  <span role="status" className="ks-muted">
                    {reasons.isError
                      ? "原因加载失败，请刷新重试"
                      : reasons.isPending
                        ? "正在加载原因…"
                        : "暂无可用原因，请联系管理员在字典管理中启用「改用备用金原因」"}
                  </span>
                )}
              </label>
            )}
            <label className="ks-check">
              <input type="checkbox" required />
              已核对本人收款资料、期次及金额，确认无在途付款
            </label>
            <Btn
              type="submit"
              primary
              disabled={
                busy || (method === "bank" ? !rules.authorized : !rules.reserve || !selected)
              }
            >
              提交申请
            </Btn>
          </form>
        </Modal>
      )}
      {modal === "visit" && (
        <Modal title="记录实际联系" close={close}>
          <label>
            联系结果
            <select value={result} onChange={(e) => choose(e.target.value as Visit)}>
              {paid ? (
                <>
                  <option value="received">本人确认到账</option>
                  <option value="lost">已打款，联系不上</option>
                  <option value="dispute">客户否认到账，需核查</option>
                </>
              ) : (
                <option value="unpaidLost">确认未付款且联系不上</option>
              )}
            </select>
          </label>
          <label>
            联系说明
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={240} />
          </label>
          <Btn
            primary
            disabled={busy || !note.trim()}
            onClick={() => {
              if (result === "received") {
                if (window.confirm("确认已到账并结案？" + closureHint))
                  void run(() => receive.mutateAsync({ id: t.id, note }), "已回访并结案", close);
              } else
                void run(() => visit.mutateAsync({ id: t.id, result, note }), "回访已记录", close);
            }}
          >
            {result === "received" ? "确认到账并直接结案" : "保存回访"}
          </Btn>
        </Modal>
      )}
      {modal === "close" && visitCode && (
        <Modal
          title={endings[visitCode] ?? "确认完结"}
          sub={
            visitCode === NO_REFUND_COMPLETION_STATUS_ID
              ? "确认未付，结案后不回传弘梵。"
              : closureHint
          }
          close={close}
        >
          <label>
            完结说明
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={240} />
          </label>
          <Btn
            primary
            disabled={busy || !note.trim()}
            onClick={() =>
              run(
                () =>
                  resolve.mutateAsync({
                    ticketId: t.id,
                    completionStatusId: visitCode,
                    remark: note,
                  }),
                "工单已完结",
                close,
              )
            }
          >
            确认完结
          </Btn>
        </Modal>
      )}
      {modal.startsWith("withdraw") && (
        <Modal
          title="撤回尚未付款的申请"
          sub="仅适用于确未付出、未提交财务的申请。原记录将保留。"
          close={close}
        >
          <label>
            撤回原因
            <input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Btn
            disabled={busy || !note.trim()}
            onClick={() =>
              run(() => withdraw.mutateAsync({ id: modal.slice(8), reason: note }), "已撤回", close)
            }
          >
            确认未付款并撤回
          </Btn>
        </Modal>
      )}
      {item && <ResultModal item={item} title={t.workOrderNumber} close={() => setItem(null)} />}
    </div>
  );
}
