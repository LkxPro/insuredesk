import { ksBatchNames, ksStates } from "@insuredesk/shared";
import { useState } from "react";
import { Link } from "react-router";
import { useAuth } from "@/contexts/AuthContext";
import { formatDateTime } from "@/lib/datetime";

import { trpc } from "@/lib/trpc";
import { download, ReceiptPdf, Upload } from "./Controls";
import { ApprovalTimeline } from "./OaProgress";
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

export default function Batch({
  id,

  back,
}: {
  id: string;

  back: () => void;
}) {
  const { hasPermission } = useAuth();
  const { data: v, error } = trpc.kaisen.batch.useQuery(id, {
    gcTime: 0,
    refetchInterval: 20000,
    retry: false,
  });
  const settings = trpc.kaisen.settings.useQuery();
  const decide = trpc.kaisen.decision.useMutation(),
    dissolve = trpc.kaisen.dissolve.useMutation(),
    sendOA = trpc.kaisen.sendOA.useMutation(),
    sync = trpc.kaisen.sync.useMutation();
  const { run, busy } = useSave();
  const [modal, show] = useState("");
  const [result, choose] = useState<(ResultInput & { work: string }) | null>(null);
  const [ticket, search] = useState("");
  const [status, filter] = useState("");
  const [no, change] = useState(""),
    [note, write] = useState("");
  const visible =
    v?.items.filter(
      (v) =>
        (!status || v.state === status) &&
        [v.workOrder, v.id, v.policy, v.endorNo].some((x) =>
          x?.toLowerCase().includes(ticket.trim().toLowerCase()),
        ),
    ) ?? [];
  if (!v)
    return (
      <div>
        <Btn onClick={back}>返回</Btn> {error?.message ?? "加载中…"}
      </div>
    );
  const b = v.batch,
    cfg = settings.data?.config;
  const manual = cfg?.manual && !cfg.paused;
  const native = settings.data?.connected.native;
  const excel = manual && hasPermission("payout.export");
  const allowed = hasPermission("payout.manage") && b.state === "approved" && cfg && !cfg.paused;
  const close = () => {
    show("");
    change("");
    write("");
  };
  const count = (state: string) => v.items.filter((v) => v.state === state).length;
  const paid = v.items
    .filter((i) => i.state === "paid")
    .reduce((n, r) => n + Math.round(+r.amount * 100), 0);
  const decisions: Record<string, string> = {
    cancel: "解散未提报批次",
    submit: "登记已提 OA",
    approve: "确认 OA 已通过",
    reject: "登记驳回",
  };
  return (
    <div className="ks-stack">
      <div className="ks-flow ks-spread">
        <Btn onClick={back}>← 全部批次</Btn>
        <span className="ks-ident">{id}</span>
      </div>
      <section className="ks-card ks-stack">
        <div className="ks-flow ks-spread">
          <h2>
            打款批次 · {b.id.slice(0, 8)}　
            <span className="ks-tag">
              {b.connector === "dissolved" ? "已解散" : label(ksBatchNames, b.state)}
            </span>
          </h2>
          <span className="ks-muted">{formatDateTime(b.createdAt)} 创建</span>
        </div>
        <div className="ks-metrics">
          {[
            ["申请合计", "¥ " + b.total],
            ["付款成功", count("paid") + " / " + b.count],
            ["实付合计", "¥ " + (paid / 100).toFixed(2)],
            ["失败 / 待核实", count("failed") + " / " + count("review")],
          ].map(([k, v]) => (
            <div className="ks-metric" key={k}>
              <div className="ks-muted">{k}</div>
              <b className="ks-amount">{v}</b>
            </div>
          ))}
        </div>
        <div className="ks-flow">
          <strong>OA</strong>
          {b.oaProgress?.serialNumber ||
            b.oaNo ||
            (b.connector === "dissolved" ? "未提报，已解散" : "等待提报")}{" "}
          {b.submittedAt && (
            <span className="ks-muted">提报于 {formatDateTime(b.submittedAt)}</span>
          )}
          {b.remindedAt && <span className="ks-tag warn">已提醒</span>}
        </div>
        {b.lastError && <div className="ks-fail">{b.lastError}</div>}
        <div className="ks-flow">
          <strong>提报与回填</strong>
          {excel && b.state !== "rejected" && (
            <>
              <Btn onClick={() => download(id, false)}>导出回填模板</Btn>
              {hasPermission("payout.reveal") &&
                ["draft", "submitted", "approved"].includes(b.state) && (
                  <>
                    <Btn onClick={() => download(id, "bank")}>导出招行模板</Btn>
                    <Btn onClick={() => download(id, "policy")}>导出保单明细</Btn>
                  </>
                )}
              {b.state === "approved" && (
                <Btn primary onClick={() => show("upload")}>
                  上传结果表
                </Btn>
              )}
            </>
          )}
          {native &&
            cfg &&
            !cfg.paused &&
            b.state === "draft" &&
            hasPermission("payout.manage") &&
            hasPermission("payout.reveal") && (
              <Btn
                primary
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      "将上传含完整收款信息的招行模板和保单明细，并发起真实飞书审批。确认未重复提报？",
                    )
                  )
                    void run(() => sendOA.mutateAsync(id), "已提交飞书 OA");
                }}
              >
                提交飞书 OA
              </Btn>
            )}
          {allowed && hasPermission("payout.proof") && hasPermission("payout.reveal") && (
            <Btn onClick={() => show("pdf")}>
              上传回单 PDF{native && b.connector === "feishu" ? " / 拉取 OA 评论回单" : ""}
            </Btn>
          )}
          {manual && b.state === "draft" && <Btn onClick={() => show("cancel")}>解散批次</Btn>}
          {manual && ["draft", "uncertain"].includes(b.state) && (
            <Btn primary onClick={() => show("submit")}>
              登记 OA 单号
            </Btn>
          )}
          {manual && !(cfg.autoOA && b.connector === "feishu") && b.state === "submitted" && (
            <>
              <Btn primary onClick={() => show("approve")}>
                登记审批通过
              </Btn>
              <Btn onClick={() => show("reject")}>登记驳回</Btn>
            </>
          )}
        </div>
      </section>
      {b.connector === "feishu" && b.oaNo && (
        <ApprovalTimeline
          batch={b}
          button={
            native &&
            cfg &&
            !cfg.paused && (
              <Btn disabled={busy} onClick={() => run(() => sync.mutateAsync(id), "已同步")}>
                同步 OA
              </Btn>
            )
          }
        />
      )}
      <section className="ks-card ks-stack">
        <div className="ks-flow ks-spread">
          <h2>打款明细 · {visible.length} 笔</h2>
        </div>
        {b.state === "approved" && (
          <div className="ks-note">请上传带图结果表。异常或缺图请逐笔核实后补录，勿重复付款。</div>
        )}
        <div className="ks-grid">
          <input
            aria-label="查找明细"
            placeholder="工单号 / 保单 / 申请号 / 打款编号"
            value={ticket}
            onChange={(e) => search(e.target.value)}
          />
          <select aria-label="打款结果" value={status} onChange={(e) => filter(e.target.value)}>
            <option value="">全部结果</option>
            {Object.entries(ksStates).map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div className="ks-table">
          <table>
            <thead>
              <tr>
                <th>工单 / 打款编号</th>
                <th>保单 / 退费申请号</th>
                <th>收款</th>
                <th>金额</th>
                <th>结果</th>
                <th>办理</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link className="ks-link" to={"/tickets/" + r.ticketId}>
                      {r.workOrder}
                    </Link>

                    <div className="ks-ident" title={r.id}>
                      {r.id.slice(0, 12)}…
                    </div>
                  </td>
                  <td>
                    {r.policy}
                    <div className="ks-muted">{r.endorNo}</div>
                  </td>
                  <td>
                    <RecipientInfo name={r.holder} info={r} />
                  </td>
                  <td>¥ {r.amount}</td>
                  <td>
                    <span className="ks-tag">{label(ksStates, r.state)}</span>
                    <div className="ks-muted whitespace-normal max-w-52">{r.note}</div>
                    {r.paidAt && formatDateTime(r.paidAt)}
                  </td>
                  <td>
                    <div className="ks-flow">
                      {r.receipt && <Proof id={r.id} name={r.holder} info={r} />}
                      {allowed && ["batched", "review"].includes(r.state) && (
                        <Btn
                          primary
                          onClick={() =>
                            choose({
                              id: r.id,
                              ticketId: r.ticketId,
                              batchId: id,
                              amount: r.amount,
                              work: r.workOrder,
                            })
                          }
                        >
                          {r.state === "review" ? "补齐结果" : "贴图 / 记结果"}
                        </Btn>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!visible.length && <div className="ks-muted">无匹配明细</div>}
      </section>
      <details className="ks-card">
        <summary>批次操作记录</summary>
        {v.logs.map((l) => (
          <p className="ks-muted" key={l.id}>
            {formatDateTime(l.createdAt)}　{l.event}　{l.detail}　{l.actor}
          </p>
        ))}
      </details>

      {decisions[modal] && (
        <Modal
          title={decisions[modal] ?? "登记审批"}
          sub={
            modal === "cancel"
              ? "仅用于确认未提交 OA、未付款的草稿。收款资料保留，5 分钟内不会自动重新组批。"
              : modal === "submit"
                ? "在公司 OA 已提单后登记原单号，系统不会重复发起。"
                : "请核实 OA 中的实际审批决定。这一步不会执行付款。"
          }
          close={close}
        >
          {modal === "submit" ? (
            <label>
              OA 单号
              <input value={no} onChange={(e) => change(e.target.value)} maxLength={96} />
            </label>
          ) : (
            <strong>{b.oaNo}</strong>
          )}
          <label>
            {["reject", "cancel"].includes(modal) ? "驳回或解散原因（必填）" : "核实说明"}
            <textarea value={note} onChange={(e) => write(e.target.value)} />
          </label>
          <Btn
            primary
            disabled={
              busy ||
              (modal === "submit" && !no.trim()) ||
              (["reject", "cancel"].includes(modal) && !note.trim())
            }
            onClick={() =>
              run(
                () =>
                  modal === "cancel"
                    ? dissolve.mutateAsync({ id, note })
                    : decide.mutateAsync({
                        id,
                        action: modal as "submit" | "approve" | "reject",
                        oaNo: b.oaNo || no,
                        note,
                      }),
                "已记录",
                close,
              )
            }
          >
            确认登记
          </Btn>
        </Modal>
      )}
      {modal === "pdf" && (
        <ReceiptPdf id={id} oa={!!native && b.connector === "feishu"} close={close} />
      )}
      {modal === "upload" && <Upload id={id} close={close} />}
      {result && <ResultModal item={result} title={result.work} close={() => choose(null)} />}
    </div>
  );
}
