import type { AppRouter } from "@insuredesk/api";
import type { inferRouterOutputs } from "@trpc/server";
import type { ReactNode } from "react";
import { formatDateTime } from "@/lib/datetime";

type Batch = inferRouterOutputs<AppRouter>["kaisen"]["batch"]["batch"];
type Progress = NonNullable<Batch["oaProgress"]>;
const actions: Record<string, string> = {
  START: "发起",
  PASS: "通过",
  REJECT: "驳回",
  CANCEL: "撤回",
};
function pendingText(t: Progress["pending"][number]) {
  return t.name
    ? "待 " + t.name + " 审批" + (t.nodeName ? "（" + t.nodeName + "）" : "")
    : (t.nodeName ? t.nodeName + " " : "") + "审批中";
}
function summary(p: Progress) {
  if (p.status === "APPROVED") return "飞书已通过";
  if (p.status === "CANCELED") return "飞书已撤回";
  if (p.status === "REJECTED") {
    const info = [p.rejected?.name, p.rejected?.comment].filter(Boolean).join("：");
    return info ? "已驳回 · " + info : "飞书已驳回";
  }
  if (p.status === "PENDING") return p.pending.map(pendingText).join("、") || "飞书审批中";
  return "飞书 · " + p.status;
}
export function ProgressBadge({ batch }: { batch: Batch }) {
  const p = batch.oaProgress;
  if (!p) return <span className="ks-muted">等待同步</span>;
  const text = summary(p);
  return (
    <span title={text} className={"ks-tag ks-oa-label" + (p.status === "REJECTED" ? " warn" : "")}>
      {text}
    </span>
  );
}
export function ApprovalTimeline({ batch, button }: { batch: Batch; button: ReactNode }) {
  const p = batch.oaProgress;
  return (
    <section className="ks-card ks-stack" aria-label="飞书审批进度">
      <div className="ks-flow ks-spread">
        <h2>飞书审批进度</h2>
        {button}
      </div>
      <div className="ks-flow">
        <strong>{p?.serialNumber || batch.oaNo || "暂无单号"}</strong>
        <ProgressBadge batch={batch} />
        <span className="ks-muted">上次同步 {formatDateTime(batch.lastSync ?? p?.syncedAt)}</span>
      </div>
      {p?.rejected && (
        <p className="ks-note">
          {[
            p.rejected.nodeName,
            p.rejected.name,
            p.rejected.comment,
            p.rejected.time && formatDateTime(p.rejected.time),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {p && (
        <ol className="ks-oa-steps">
          {p.timeline.map((t, i) => (
            <li key={[t.type, t.time, t.nodeName, t.openId, i].join("-")}>
              <strong>{actions[t.type]}</strong>{" "}
              {[t.nodeName, t.name, t.comment].filter(Boolean).join(" · ")}{" "}
              {t.time && <time className="ks-muted">{formatDateTime(t.time)}</time>}
            </li>
          ))}
          {p.pending.map((t) => (
            <li className="ks-oa-now" key={JSON.stringify([t.openId, t.nodeName])}>
              {pendingText(t)}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
