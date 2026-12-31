import { z } from "zod";
import { prisma } from "../db.ts";
import { type Actor, active, log } from "./core.ts";
import { digest, InvalidReceipt, pdfLimit, processPdf, receiptAccess } from "./receipts.ts";
import { ensure } from "./rules.ts";

export function trustedFile(url: string, hosts = process.env.KS_OA_FILE_HOSTS ?? "") {
  const u = new URL(url);
  ensure(
    u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      hosts.split(",").some((part) => {
        const host = part.trim().toLowerCase();
        return host.startsWith("*.")
          ? host.length > 3 && u.hostname.endsWith(host.slice(1))
          : u.hostname === host;
      }),
    "审批附件地址未授权",
  );
  return u;
}
export async function downloadFile(url: string, limit: number) {
  const r = await fetch(trustedFile(url), {
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  ensure(
    r.ok && r.body && Number(r.headers.get("content-length") ?? 0) <= limit,
    "审批附件不可用或超限",
  );
  let size = 0;
  const parts: Uint8Array[] = [];
  for await (const chunk of r.body) {
    size += chunk.length;
    ensure(size <= limit, "审批附件超限");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
const file = z.object({
  title: z.string().optional(),
  key: z.string().optional(),
  name: z.string().optional(),
  file_name: z.string().optional(),
  url: z.string().optional(),
  download_url: z.string().optional(),
  file_id: z.string().optional(),
});
const comment = z.object({
  content: z.string().optional(),
  is_delete: z.number().optional(),
  id: z.string().optional(),
  comment_id: z.string().optional(),
  files: z.array(file).nullish(),
});
export function commentFiles(item: z.infer<typeof comment>) {
  if (item.is_delete === 1) return [];
  const files = [...(item.files ?? [])];
  if (item.content) {
    try {
      const nested = JSON.parse(item.content)?.files;
      if (Array.isArray(nested))
        for (const value of nested) {
          const parsed = file.safeParse(value);
          if (parsed.success) files.push(parsed.data);
        }
    } catch {
      /* 普通文本评论没有附件，保留顶层文件。 */
    }
  }
  return files;
}
const schema = z.object({
  code: z.literal(0),
  data: z.object({
    items: z.array(comment).optional(),
    comments: z.array(comment).optional(),
    page_token: z.string().optional(),
    has_more: z.boolean().optional(),
  }),
});
export async function comments(
  batchId: string,
  token: string,
  u: Actor | null,
  confirm?: string,
  selected?: string,
) {
  if (u) receiptAccess(u);
  await active(prisma);
  const b = await prisma.ksBatch.findUniqueOrThrow({ where: { id: batchId } });
  ensure(b.connector === "feishu" && b.oaNo && b.state === "approved", "请先同步并确认审批通过");
  const open = process.env.KS_OA_OPEN_ID;
  const uid = open || process.env.KS_OA_USER_ID;
  ensure(uid, "缺少评论读取用户");
  const query = new URLSearchParams({
    user_id: uid,
    user_id_type: open ? "open_id" : "user_id",
    page_size: "50",
  });
  let warning = false;
  let unmatched:
    | (NonNullable<Awaited<ReturnType<typeof processPdf>>> & { selected: string })
    | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await fetch(
      "https://open.feishu.cn/open-apis/approval/v4/instances/" +
        encodeURIComponent(b.oaNo) +
        "/comments?" +
        query,
      {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      },
    );
    ensure(r.ok, "审批评论读取失败");
    const { data } = schema.parse(await r.json());
    for (const item of data.items ?? data.comments ?? []) {
      for (const [i, f] of commentFiles(item).entries()) {
        const name = f.title ?? f.name ?? f.file_name ?? "",
          url = f.url ?? f.download_url;
        if (!/\.pdf$/i.test(name) || !url) continue;
        const key = digest(
          JSON.stringify([
            item.comment_id ?? item.id ?? url.split("?")[0],
            f.file_id ?? (f.key || name),
            i,
          ]),
        );
        if (selected && key !== selected) continue;
        const filtered = { event: "非回单附件已过滤", detail: "v2:" + key };
        if (
          await prisma.ksLog.findFirst({
            where: {
              batchId,
              OR: u ? [filtered] : [filtered, { event: "审批附件已核对", detail: key }],
            },
          })
        )
          continue;
        try {
          const bytes = await downloadFile(url, pdfLimit);
          const result = await processPdf(batchId, bytes, u, confirm, key);
          if (u && result) {
            if (confirm || result.preview.some((x) => x.lines.length))
              return { ...result, selected: key };
            if (result.preview.length && !unmatched) unmatched = { ...result, selected: key };
          }
          if (
            !u &&
            (await prisma.ksBatch.findUniqueOrThrow({ where: { id: batchId } })).state ===
              "finished"
          )
            return null;
        } catch (err) {
          if (confirm) throw err;
          if (err instanceof InvalidReceipt) {
            await log(prisma, u?.id ?? "feishu", filtered.event, filtered.detail, { batchId });
            continue;
          }
          warning = true;
          await log(prisma, u?.id ?? "feishu", "审批附件待核实", "文件未通过回单校验或下载失败", {
            batchId,
          });
        }
      }
    }
    if (!data.has_more) break;
    ensure(data.page_token && page < 19, "评论分页未完成");
    query.set("page_token", data.page_token);
  }
  if (unmatched) return unmatched;
  if (warning)
    await prisma.ksBatch.update({
      where: { id: batchId },
      data: { lastError: "存在未通过校验的审批附件，请人工核对，勿重复打款" },
    });
  ensure(
    !u,
    warning ? "未找到有效回单，流水表、未授权地址或超限文件已过滤" : "暂无待核对的回单 PDF",
  );
  return null;
}
