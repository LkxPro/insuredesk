import { type KsResult, ksGroups, ksPhaseKeys, type TicketListQuery } from "@insuredesk/shared";
import { type ButtonHTMLAttributes, type ReactNode, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";
import "./ks.css";

export const label = (map: Record<string, string>, key: string) => map[key] ?? key;
export function KsFilter({
  value,
  change,
}: {
  value?: TicketListQuery["ks"];
  change: (s: string | null) => void;
}) {
  const phase = ksPhaseKeys.find((key) => key === value);
  const owner = phase ? "ks" : value === "untagged" ? "" : (value ?? "");
  const style = "h-8 rounded-md border bg-background px-2 text-xs disabled:opacity-50";
  return (
    <>
      <select
        aria-label="退费归属"
        className={style}
        value={owner}
        onChange={(e) => change(e.target.value || null)}
      >
        <option value="">全部</option>
        <option value="ks">凯森</option>
        <option value="non_ks">非凯森</option>
      </select>
      <select
        aria-label="退费阶段"
        className={style}
        value={phase ?? ""}
        disabled={owner === "non_ks"}
        onChange={(e) => change(e.target.value || "ks")}
      >
        <option value="">全部阶段</option>
        {ksPhaseKeys.map((key) => (
          <option key={key} value={key}>
            {ksGroups[key].label}
          </option>
        ))}
      </select>
      {value === "untagged" && (
        <button type="button" onClick={() => change(null)}>
          清除历史单筛选
        </button>
      )}
    </>
  );
}
export function Btn({
  primary,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  return <button type="button" className={"ks-btn" + (primary ? " primary" : "")} {...props} />;
}
export function Modal({
  title,
  sub,
  children,
  close,
}: {
  title: string;
  sub?: string;
  children: ReactNode;
  close: () => void;
}) {
  return (
    <Dialog open onOpenChange={(v) => !v && close()}>
      <DialogContent
        {...(sub ? {} : { "aria-describedby": undefined })}
        className="max-h-[90svh] overflow-y-auto sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {sub && <DialogDescription>{sub}</DialogDescription>}
        </DialogHeader>
        <div className="ks ks-stack">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
export async function api(name: string, payload: unknown) {
  const r = await fetch("/api/kaisen/" + name, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw Error(data.error || "提交失败，请核对文件大小与权限");
  }
  return r;
}
export function useSave() {
  const utils = trpc.useUtils();
  const [busy, toggle] = useState(false),
    [error, set] = useState("");
  const lock = useRef(false);
  async function run(fn: () => Promise<unknown>, message = "", done?: () => void) {
    if (lock.current) return;
    lock.current = true;
    toggle(true);
    set("");
    try {
      await fn();
      await Promise.all([
        utils.kaisen.invalidate(),
        utils.ticket.detail.invalidate(),
        utils.ticket.myFollowing.invalidate(),
        utils.ticket.list.invalidate(),
      ]);
      if (message) toast.success(message);
      done?.();
    } catch (e) {
      const t = e instanceof Error ? e.message : "处理失败，请刷新核对";
      set(t);
      toast.error(t);
    } finally {
      toggle(false);
      lock.current = false;
    }
  }
  return { busy, error, run };
}
type AccountInfo = { account: string; bank: string; branch: string };
type RecipientProps = { name: string; info: AccountInfo };
export function AccountNumber({ info }: { info: AccountInfo }) {
  return (
    <>
      <div className="font-mono select-all">{info.account}</div>
      {info.bank && (
        <div className="ks-muted">
          {info.bank} {info.branch}
        </div>
      )}
    </>
  );
}
export function RecipientInfo({ name, info }: RecipientProps) {
  return (
    <div>
      {name}
      <AccountNumber info={info} />
    </div>
  );
}
const scales = [0, 1, 1.5, 2, 3];
export function ZoomableImage({ src, alt }: { src: string; alt: string }) {
  const [open, show] = useState(false);
  const [step, zoom] = useState(0);
  const [width, measure] = useState(0);
  const scale = scales[step] ?? 0;
  return (
    <>
      <button
        type="button"
        className="block w-full cursor-zoom-in"
        onClick={() => {
          zoom(0);
          show(true);
        }}
      >
        <img src={src} alt={alt} className="max-h-[60vh] w-full object-contain" />
        <span className="ks-muted">点击图片可放大查看</span>
      </button>
      {open && (
        <Dialog open onOpenChange={show}>
          <DialogContent
            aria-describedby={undefined}
            showCloseButton={false}
            className="h-[94dvh] w-[96vw] max-w-[96vw] sm:max-w-[96vw] grid-cols-1 grid-rows-[auto_minmax(0,1fr)] bg-black/95 text-white p-3"
          >
            <DialogTitle className="sr-only">{alt}放大查看</DialogTitle>
            <div className="flex flex-wrap items-center justify-center gap-3 text-sm">
              <button type="button" disabled={!step} onClick={() => zoom(step - 1)}>
                缩小 (-)
              </button>
              <output>{scale ? scale * 100 + "%" : "适应窗口"}</output>
              <button
                type="button"
                disabled={step === scales.length - 1}
                onClick={() => zoom(step + 1)}
              >
                放大 (+)
              </button>
              <button type="button" onClick={() => zoom(0)}>
                适应窗口
              </button>
              <button type="button" onClick={() => show(false)}>
                关闭
              </button>
            </div>
            <div className="overflow-auto min-w-0">
              <button
                type="button"
                className={
                  scale ? "block cursor-zoom-out mx-auto" : "block cursor-zoom-in w-full h-full"
                }
                onClick={() => zoom(step ? 0 : 3)}
              >
                <img
                  alt={alt + "大图"}
                  src={src}
                  onLoad={(e) => measure(e.currentTarget.naturalWidth)}
                  className={scale ? "max-w-none" : "w-full h-full object-contain"}
                  style={scale && width ? { width: width * scale } : undefined}
                />
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
export function Proof({ id, name, info }: RecipientProps & { id: string }) {
  const { hasPermission } = useAuth();
  const [open, set] = useState(false);
  return hasPermission("payout.proof") ? (
    <>
      <Btn onClick={() => set(true)}>查看凭证</Btn>
      {open && (
        <Modal title="付款凭证" sub="仅供核对本笔打款，查看已留痕。" close={() => set(false)}>
          <RecipientInfo name={name} info={info} />
          <ZoomableImage src={"/api/kaisen/proofs/" + id} alt="本笔付款凭证" />
        </Modal>
      )}
    </>
  ) : (
    <span className="ks-tag">凭证已归档</span>
  );
}
export function fileData(file: File, limit: number) {
  if (file.size > limit * 1024 * 1024) throw Error("文件超过 " + limit + " MB");
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(Error("文件读取失败"));
    r.readAsDataURL(file);
  });
}
export type ResultInput = Pick<KsResult, "id" | "ticketId" | "batchId" | "amount">;
export function ResultModal({
  item,
  title,
  close,
}: {
  item: ResultInput;
  title: string;
  close: () => void;
}) {
  const { busy, run } = useSave();
  const [kind, setKind] = useState<"paid" | "failed" | "review">("paid");
  const [note, setNote] = useState(""),
    [at, setTime] = useState(""),
    [image, setImage] = useState("");
  const ref = useRef<HTMLInputElement>(null),
    pic = useRef<HTMLImageElement>(null);
  const [start, a] = useState(0),
    [end, b] = useState(100);
  const [ok, check] = useState(false);
  const load = async (file?: File) => {
    if (!file) return;
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
        throw Error("请使用 PNG、JPEG 或 WebP");
      const src = await fileData(file, 12);
      const im = new Image();
      im.src = src;
      await im.decode();
      if (im.naturalWidth * im.naturalHeight > 40000000) throw Error("图片分辨率过高，请先裁剪");
      setImage(src);
      a(0);
      b(100);
      check(false);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const crop = () => {
    const el = pic.current;
    if (!el || !image) return undefined;
    if (start === 0 && end === 100 && image.length < 4000000) return image;
    const top = Math.floor((el.naturalHeight * start) / 100),
      height = Math.round((el.naturalHeight * (end - start)) / 100);
    if (height <= 0) throw Error("请调整裁切范围");
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 2200 / el.naturalWidth, 4000 / height);
    canvas.width = Math.round(el.naturalWidth * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("请换浏览器处理截图");
    ctx.drawImage(el, 0, top, el.naturalWidth, height, 0, 0, canvas.width, canvas.height);
    const v = canvas.toDataURL("image/jpeg", 0.9);
    if (v.length > 4194304) throw Error("裁剪后的图片仍超过 3 MB，请缩小范围");
    return v;
  };
  async function commit() {
    const state = await (
      await api("result", {
        id: item.id,
        ticketId: item.ticketId,
        batchId: item.batchId,
        amount: item.amount,
        outcome: kind,
        note,
        paidAt: at ? new Date(at).toISOString() : undefined,
        image: kind === "paid" ? crop() : undefined,
      })
    ).json();
    toast.success(
      state.state === "duplicate"
        ? "已处理，无需重复提交"
        : state.state === "review"
          ? "已转待核实，切勿再次付款"
          : "已保存本笔付款结果",
    );
  }
  return (
    <Modal
      title={title + " · ¥ " + item.amount}
      sub={"打款编号 " + item.id + "，本操作只记录结果，不发起转账。"}
      close={() => !busy && close()}
    >
      <label>
        实际结果
        <select
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as typeof kind);
            check(false);
          }}
        >
          <option value="paid">已付款</option>
          <option value="failed">确认打款失败</option>
          <option value="review">暂时无法确认</option>
        </select>
      </label>
      {kind === "paid" && (
        <>
          <label>
            实际付款时间（默认当前时间）
            <input type="datetime-local" value={at} onChange={(e) => setTime(e.target.value)} />
          </label>
          <input
            type="file"
            ref={ref}
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={(e) => {
              void load(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="ks-drop"
            onClick={() => ref.current?.click()}
            onPaste={(e) => {
              e.preventDefault();
              void load(e.clipboardData.files[0]);
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void load(e.dataTransfer.files[0]);
            }}
          >
            {image ? "重新选择或粘贴凭证" : "点击上传、拖入，或聚焦此处粘贴截图"}
            <br />
            <span className="ks-muted">Ctrl / ⌘ + V　支持 PNG、JPEG、WebP</span>
          </button>
          {image ? (
            <>
              <div className="relative mx-auto w-fit">
                <img ref={pic} alt="凭证预览" src={image} className="max-h-64 max-w-full" />
                <div
                  className="pointer-events-none absolute inset-x-0 border-2 border-emerald-600"
                  style={{ top: start + "%", bottom: 100 - end + "%" }}
                />
              </div>
              <details>
                <summary>裁剪图片</summary>
                <div className="ks-grid">
                  <label>
                    长图从 {start}% 开始
                    <input
                      aria-label="裁剪顶部"
                      type="range"
                      min="0"
                      max={end - 1}
                      value={start}
                      onChange={(e) => {
                        a(+e.target.value);
                        check(false);
                      }}
                    />
                  </label>
                  <label>
                    至 {end}% 结束
                    <input
                      aria-label="裁剪底部"
                      type="range"
                      max="100"
                      min={start + 1}
                      value={end}
                      onChange={(e) => {
                        b(+e.target.value);
                        check(false);
                      }}
                    />
                  </label>
                </div>
                <span className="ks-muted">仅保存框内部分，请确保没有其他客户信息。</span>
              </details>
            </>
          ) : (
            <p className="ks-note">无图会转入待核实，不允许二次付款。后续可补传凭证。</p>
          )}
        </>
      )}
      <label>
        {kind === "paid" ? "备注（选填）" : "原因（必填）"}
        <input value={note} maxLength={240} onChange={(e) => setNote(e.target.value)} />
      </label>
      <label className="ks-check">
        <input type="checkbox" checked={ok} onChange={(e) => check(e.target.checked)} />
        {kind === "failed" ? "已核实本笔确未付出，无在途付款" : "已核对本笔工单、金额与凭证归属"}
      </label>
      <Btn
        primary
        disabled={busy || !ok || (kind !== "paid" && !note.trim())}
        onClick={() => run(commit, "", close)}
      >
        {busy ? "提交中…" : "确认记录结果"}
      </Btn>
    </Modal>
  );
}
