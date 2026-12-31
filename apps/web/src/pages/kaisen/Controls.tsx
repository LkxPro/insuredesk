import type { KsConfig } from "@insuredesk/shared";
import { useState } from "react";
import { formatDateTime } from "@/lib/datetime";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";
import { api, Btn, fileData, Modal, useSave, ZoomableImage } from "./parts";

const toggles = [
  ["intake", "接收新申请", "关停后，新命中单只待核实，不进入批次。"],
  ["autoBatch", "自动组批", "关闭后保留手动汇总。"],

  ["autoOA", "自动提 OA", "启用后会处理所有待提报批次，先确认模板和权限。"],

  [
    "autoApprove",
    "指定节点自动审批",
    "关闭后停止自动通过已配置的审批人待办，改由人工审批；开启后立即恢复。",
  ],
  ["autoResult", "自动读取结果", "同步审批结果与回单，单笔精确匹配自动入账，合笔需核对。"],
  [
    "callback",
    "结案后回传弘梵",
    "关闭时凯森工单照常回访结案，但暂不向弘梵发送回调；开启后立即恢复按实付金额回传。",
  ],
  ["paused", "紧急暂停写入", "禁止新申请、组批、导出及回填。已付可继续回访结案。"],
] as const;
const nums = [
  ["batchSize", "每批笔数", 100],
  ["waitMinutes", "最长等待（分钟）", 1440],
] as const;

export function Controls({ seed, close }: { seed: KsConfig; close: () => void }) {
  const { data } = trpc.kaisen.settings.useQuery();
  const mutation = trpc.kaisen.configure.useMutation();
  const [cfg, set] = useState(seed),
    [codes, input] = useState(seed.codes.join(", ")),
    [allowed, permit] = useState(seed.authorized.join(", "));
  const { busy, run } = useSave();
  const split = (s: string) =>
    s
      .split(/[,，\n]/)
      .map((v) => v.trim())
      .filter(Boolean);
  return (
    <Modal
      title="打款模块设置"
      sub="单独关闭功能不会清除历史。停用自动化前请核对发送中的申请。保存后服务端生效。"
      close={close}
    >
      <form
        className="ks-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            data?.connected.native &&
            cfg.autoOA &&
            !window.confirm("确认启用外部 OA 并处理待提报批次？")
          )
            return;
          if (
            allowed !== seed.authorized.join(", ") &&
            split(allowed).length &&
            !window.confirm("确认已取得所填商户的银行卡明文处理授权？")
          )
            return;
          void run(
            () => mutation.mutateAsync({ ...cfg, codes: split(codes), authorized: split(allowed) }),
            "设置已生效",
            close,
          );
        }}
      >
        <div className="ks-grid">
          {data?.connected.native && (
            <Btn
              onClick={() => set({ ...cfg, autoOA: false, autoResult: false, autoApprove: false })}
            >
              切回人工 OA
            </Btn>
          )}
          {toggles
            .filter(([k]) => {
              const connected = data?.connected;
              if (k === "autoOA") return connected?.native;
              if (k === "autoApprove") return connected?.native && connected.autoApprove;
              if (k === "autoResult")
                return connected?.native && (connected.details || connected.hook);
              return true;
            })
            .map(([k, title, hint]) => (
              <div key={k}>
                <label className="ks-check">
                  <input
                    type="checkbox"
                    checked={cfg[k]}
                    onChange={(e) => set({ ...cfg, [k]: e.target.checked })}
                  />
                  {title}
                </label>
                <p className="ks-muted">{hint}</p>
              </div>
            ))}
        </div>
        <div className="ks-grid ks-line">
          {nums.map(([k, name, limit]) => (
            <label key={k}>
              {name}
              <input
                type="number"
                min={1}
                max={limit}
                step={1}
                required
                value={cfg[k]}
                onChange={(e) => set({ ...cfg, [k]: Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
        <label>
          凯森主体编码或简称（逗号分隔）
          <input required value={codes} onChange={(e) => input(e.target.value)} />
        </label>
        <label>
          已取得商户明文授权的编码（默认留空）
          <input value={allowed} onChange={(e) => permit(e.target.value)} />
        </label>

        <p className="ks-muted">收款资料仅供内部核对，文件导出和凭证查看需单独授权。</p>
        <Btn type="submit" primary disabled={busy}>
          保存模块设置
        </Btn>
        {data?.logs.length ? (
          <details>
            <summary>最近变更</summary>
            {data.logs.map((l) => (
              <div key={l.id} className="ks-muted">
                {formatDateTime(l.createdAt)}　{l.detail}
              </div>
            ))}
          </details>
        ) : null}
      </form>
    </Modal>
  );
}
type Preview = {
  hash: string;
  summary: { id: string; workOrder: string; amount: string; action: string; note: string }[];
};
export function Upload({ id, close }: { id: string; close: () => void }) {
  const [body, set] = useState(""),
    [preview, show] = useState<Preview>();
  const { run, busy } = useSave();
  const parse = async (file?: File) => {
    set("");
    show(undefined);
    if (!file) return;
    await run(async () => {
      const content = (await fileData(file, 12)).split(",")[1] ?? "";
      const r = await api("import", { id, body: content });
      set(content);
      show(await r.json());
    });
  };
  async function save() {
    const result = await (await api("import", { id, body, hash: preview?.hash })).json();
    toast.success(
      "写入 " +
        result.applied +
        " 笔，重复跳过 " +
        (result.summary.length - result.applied) +
        " 笔",
    );
  }
  return (
    <Modal
      title="从 Excel 回填结果"
      sub="仅处理本批打款记录。请按模板填写 K 至 N 列，截图为浮动图片，左上角定位在本行 N 列。空结果跳过。"
      close={() => !busy && close()}
    >
      <input
        type="file"
        aria-label="上传结果表"
        accept=".xlsx"
        disabled={busy}
        onChange={(e) => {
          void parse(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <p className="ks-muted">
        文件最多 12 MB，每张图片最多 3 MB。成功缺图时转待核实。失败或待核实请填原因。
      </p>
      {preview && (
        <>
          <div className="ks-table">
            <table>
              <thead>
                <tr>
                  <th>工单</th>
                  <th>金额</th>
                  <th>结果</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {preview.summary.map((v) => (
                  <tr key={v.id}>
                    <td>{v.workOrder}</td>
                    <td>{v.amount}</td>
                    <td>{v.action}</td>
                    <td>{v.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ks-note">写入时会再次逐行复核。若有冲突，整份文件不写入。</div>
          <Btn primary disabled={busy} onClick={() => run(save, "", close)}>
            确认回填 {preview.summary.length} 笔
          </Btn>
        </>
      )}
    </Modal>
  );
}
export async function download(id: string, mode: false | "bank" | "policy") {
  if (mode && !window.confirm("导出文件将包含完整银行卡号，仅供授权批次办理。确认导出？")) return;
  try {
    const res = await api("export", mode ? { id, mode } : { id, plain: false });
    const href = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = href;
    a.download =
      "凯森-" +
      id +
      (mode === "bank" ? "-招行批量转模板" : mode === "policy" ? "-保单明细" : "-脱敏回填模板") +
      ".xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
type PdfPreview = {
  hash: string;
  selected?: string;
  skipped: number;
  unmatchedTransfers: string[];
  preview: {
    key: string;
    level: string;
    amount: string;
    image: string;
    lines: { id: string; amount: string }[];
  }[];
};
export function ReceiptPdf({ id, oa, close }: { id: string; oa: boolean; close: () => void }) {
  const { run, busy } = useSave();
  const [result, set] = useState<PdfPreview>(),
    [body, save] = useState<string>();
  function preview(file?: File) {
    set(undefined);
    void run(async () => {
      const data = file ? (await fileData(file, 15)).split(",")[1] : undefined;
      if (file && !data) throw Error("无法读取文件");
      save(data);
      set(await (await api("receipt-pdf", { id, body: data })).json());
    });
  }
  return (
    <Modal
      title="招行出账回单"
      sub="仅限本批次，最大 15 MB。请逐张核实金额、账号与归属。未匹配的明细保持原状态。"
      close={close}
    >
      <label>
        上传回单 PDF
        <input
          type="file"
          accept="application/pdf"
          disabled={busy}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            if (f) preview(f);
            e.currentTarget.value = "";
          }}
        />
      </label>
      {oa && (
        <Btn disabled={busy} onClick={() => preview()}>
          拉取 OA 评论回单
        </Btn>
      )}
      {result && (
        <>
          <p>
            已入账跳过 {result.skipped} 张 · 未匹配打款 {result.unmatchedTransfers.length} 笔
          </p>
          {result.unmatchedTransfers.map((x) => (
            <code key={x}>{x}</code>
          ))}
          {result.preview.map((m) => (
            <section className="ks-stack ks-line" key={m.key}>
              <strong>
                {m.level === "L4"
                  ? "🟡 L4 合笔，须核对分摊"
                  : m.level === "unmatched"
                    ? "⚠️ 未匹配，不写入"
                    : "🟢 " + m.level + " 精确匹配"}{" "}
                · ¥ {m.amount}
              </strong>
              {m.lines.map((line) => (
                <div key={line.id}>
                  {line.id} · ¥ {line.amount}
                </div>
              ))}
              <ZoomableImage src={"data:image/png;base64," + m.image} alt="单笔招行回单预览" />
            </section>
          ))}
          <Btn
            primary
            disabled={busy || !result.preview.some((x) => x.lines.length)}
            onClick={() => {
              if (window.confirm("已核对回单及合笔分摊，确认写入所有匹配明细？"))
                void run(
                  () =>
                    api("receipt-pdf", { id, body, hash: result.hash, selected: result.selected }),
                  "已记录匹配回单",
                  close,
                );
            }}
          >
            确认入账
          </Btn>
        </>
      )}
    </Modal>
  );
}
