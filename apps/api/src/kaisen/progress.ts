import { z } from "zod";
import { Prisma } from "../generated/prisma/client.ts";
import { log, type Tx } from "./core.ts";

export const syncError = "同步异常，请检查 OA 状态与明细";
export const progressEvent = "飞书审批进度";
const person = z.object({ nodeName: z.string(), openId: z.string(), name: z.string() });
const step = person.extend({ comment: z.string(), time: z.string() });
const snapshot = z.object({
  serialNumber: z.string(),
  status: z.string(),
  pending: z.array(person),
  rejected: step.nullable(),
  timeline: z.array(step.extend({ type: z.string() })),
  syncedAt: z.string(),
});
export type Progress = z.infer<typeof snapshot>;
type Entry = {
  id?: string;
  task_id?: string;
  node_name?: string;
  open_id?: string;
  status?: string;
  type?: string;
  comment?: string;
  create_time?: string | number;
  end_time?: string | number;
};
export type Instance = {
  serial_number?: string;
  status?: string;
  open_id?: string;
  task_list?: Entry[];
  timeline?: Entry[];
};

const cache = new Map<string, { expires: number; value: Promise<string> }>();
export async function approverName(openId: string, token: string) {
  if (!openId) return "";
  const cached = cache.get(openId);
  if (cached && cached.expires > Date.now()) return cached.value;
  cache.delete(openId);
  if (cache.size >= 500) cache.delete(cache.keys().next().value ?? "");
  const entry = { expires: Date.now() + 120000, value: Promise.resolve("") };
  entry.value = (async () => {
    try {
      const res = await fetch(
        "https://open.feishu.cn/open-apis/contact/v3/users/" +
          encodeURIComponent(openId) +
          "?user_id_type=open_id",
        {
          headers: { Authorization: "Bearer " + token },
          redirect: "error",
          signal: AbortSignal.timeout(4000),
        },
      );
      if (!res.ok) return "";
      const result = z
        .object({
          code: z.literal(0),
          data: z.object({ user: z.object({ name: z.string().trim().min(1) }) }),
        })
        .safeParse(await res.json());
      if (!result.success) return "";
      entry.expires = Date.now() + 1800000;
      return result.data.data.user.name.slice(0, 64);
    } catch {
      return "";
    }
  })();
  cache.set(openId, entry);
  return entry.value;
}
function iso(value?: string | number) {
  if (!value || value === "0") return "";
  const n = Number(value);
  const d = new Date(Number.isFinite(n) ? (n < 1e11 ? n * 1000 : n) : Date.parse(String(value)));
  return Number.isFinite(d.getTime()) ? d.toISOString() : "";
}
const clean = (text?: string) =>
  String(text ?? "")
    .replace(/(?:\d[ -]?){12,}/g, "[已隐藏]")
    .trim()
    .slice(0, 240);
export async function extractProgress(item: Instance, token: string): Promise<Progress> {
  const tasks = item.task_list ?? [];
  const status = item.status ?? "UNKNOWN";
  const pending = new Map<string, { nodeName: string; openId: string }>();
  if (status === "PENDING")
    for (const t of tasks.filter((t) => t.status === "PENDING")) {
      const nodeName = clean(t.node_name),
        openId = t.open_id ?? "";
      pending.set(JSON.stringify([nodeName, openId]), { nodeName, openId });
    }
  const events = (item.timeline ?? [])
    .filter((t) => ["START", "PASS", "REJECT", "CANCEL"].includes(t.type ?? ""))
    .map((t) => {
      const task = t.task_id ? tasks.find((x) => x.id === t.task_id) : undefined;
      return {
        type: t.type ?? "",
        nodeName: clean(t.node_name || task?.node_name),
        openId: t.open_id || task?.open_id || (t.type === "START" ? item.open_id : "") || "",
        comment: clean(t.comment),
        time: iso(t.create_time),
      };
    })
    .sort((a, b) => a.time.localeCompare(b.time));
  const history =
    events.length > 30 && events[0]?.type === "START"
      ? [events[0], ...events.slice(-29)]
      : events.slice(-30);
  const pendingSteps = await Promise.all(
    [...pending.values()]
      .sort((a, b) => a.nodeName.localeCompare(b.nodeName) || a.openId.localeCompare(b.openId))
      .map(async (t) => ({ ...t, name: await approverName(t.openId, token) })),
  );
  const timeline = await Promise.all(
    history.map(async (t) => ({ ...t, name: await approverName(t.openId, token) })),
  );
  let rejected: Progress["rejected"] = null;
  if (status === "REJECTED" || status === "CANCELED") {
    const action = status === "REJECTED" ? "REJECT" : "CANCEL";
    const t = events.filter((x) => x.type === action).at(-1);
    const task = tasks.find((x) => x.status === status || x.status === action);
    const openId = t?.openId || task?.open_id || "";
    rejected = {
      nodeName: t?.nodeName || clean(task?.node_name),
      openId,
      name: await approverName(openId, token),
      comment: t?.comment || clean(task?.comment),
      time: t?.time || iso(task?.end_time),
    };
  }
  return {
    serialNumber: String(item.serial_number ?? ""),
    status,
    pending: pendingSteps,
    rejected,
    timeline,
    syncedAt: new Date().toISOString(),
  };
}
function parse(raw: string) {
  try {
    return snapshot.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}
export async function latestProgress(tx: Tx, ids: string[]) {
  const map = new Map<string, Progress | null>();
  if (!ids.length) return map;
  const rows = await tx.$queryRaw<
    { batchId: string; detail: string }[]
  >`SELECT DISTINCT ON ("batchId") "batchId",detail FROM ks_logs WHERE event=${progressEvent} AND "batchId" IN (${Prisma.join(ids)}) ORDER BY "batchId","createdAt" DESC,id DESC`;
  for (const row of rows) map.set(row.batchId, parse(row.detail));
  return map;
}
// 调用方须持有批次行锁，保证并发手动刷新和调度不会重复插入同一进度。
export async function recordProgress(
  tx: Tx,
  batch: { id: string; lastError: string | null },
  p: Progress,
) {
  const { id } = batch;
  const prev = (await latestProgress(tx, [id])).get(id);
  const normalized = snapshot.parse(p);
  if (
    !prev ||
    JSON.stringify({ ...prev, syncedAt: "" }) !== JSON.stringify({ ...normalized, syncedAt: "" })
  )
    await log(tx, "feishu", progressEvent, JSON.stringify(normalized), { batchId: id });
  await tx.ksBatch.update({
    where: { id },
    data: {
      lastSync: new Date(p.syncedAt),
      ...(batch.lastError === syncError && { lastError: null }),
    },
  });
}
