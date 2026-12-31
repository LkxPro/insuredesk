import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { boxed, unbox } from "./core.ts";
import { ensure } from "./rules.ts";

type Key = { id: string; batchId: string | null; digest: string };
type Metadata = Key & { createdAt: Date };
export function archivePath({
  year,
  month,
  batchId,
  kind,
  id,
  digest,
}: Key & { year: number; month: number; kind: "vouchers" | "receipts" | "export" }) {
  const safe = /^[A-Za-z0-9_-]{1,96}$/;
  ensure(
    Number.isInteger(year) &&
      year >= 1000 &&
      year <= 9999 &&
      Number.isInteger(month) &&
      month >= 1 &&
      month <= 12 &&
      safe.test(batchId ?? "reserve") &&
      safe.test(id) &&
      /^[a-f0-9]{64}$/.test(digest) &&
      ["vouchers", "receipts", "export"].includes(kind),
    "凭证归档路径无效",
  );
  return [
    "kaisen-archive",
    year,
    String(month).padStart(2, "0"),
    "batch_" + (batchId ?? "reserve"),
    kind,
    id + "-" + digest + ".enc",
  ].join("/");
}
async function location(meta: Metadata, create: boolean) {
  const dir = process.env.KS_STORAGE_DIR;
  ensure(
    (!create || process.env.KS_STORAGE_DRIVER === "fs") &&
      dir &&
      isAbsolute(dir) &&
      resolve(dir) !== "/",
    "请配置有效的凭证挂载目录",
  );
  let base = resolve(dir);
  ensure((await realpath(base)) === base && (await stat(base)).isDirectory(), "存储根目录无效");
  const local = new Date(meta.createdAt.getTime() + 8 * 3600000);
  const parts = archivePath({
    ...meta,
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    kind: "vouchers",
  }).split("/");
  const name = parts.pop();
  ensure(name, "缺少凭证文件名");
  for (const part of parts) {
    base = join(base, part);
    if (create)
      await mkdir(base, { mode: 0o700 }).catch((err) => {
        if (err.code !== "EEXIST") throw err;
      });
    ensure((await realpath(base)) === base, "凭证目录不可使用符号链接");
  }
  return join(base, name);
}
async function fromFile(path: string, meta: Metadata) {
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await fh.stat();
    ensure(info.isFile() && info.size <= 3 * 1024 * 1024 + 28, "凭证文件无效");
    const data = unbox("proof/" + meta.id, await fh.readFile());
    ensure(createHash("sha256").update(data).digest("hex") === meta.digest, "凭证摘要不匹配");
    return data;
  } finally {
    await fh.close();
  }
}
const marker = Buffer.from("OSSV1:");
const limit = 3 * 1024 * 1024 + 28;
function checkDigest(meta: Metadata, data: Uint8Array) {
  ensure(createHash("sha256").update(data).digest("hex") === meta.digest, "凭证摘要不匹配");
}
function endpoint(raw: string, read: boolean) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Error("OSS 地址无效");
  }
  const local = ["127.0.0.1", "localhost"].includes(url.hostname);
  const test = local && process.env.NODE_ENV === "test";
  ensure(
    !url.username &&
      !url.password &&
      !url.hash &&
      (test
        ? ["http:", "https:"].includes(url.protocol)
        : url.protocol === "https:" &&
          !url.port &&
          !local &&
          /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)),
    "OSS 地址不安全",
  );
  if (read) {
    const hosts = (process.env.KS_OSS_ALLOWED_HOSTS ?? "static-cos.jetmobo.com")
      .split(",")
      .map((h) => h.trim().toLowerCase());
    ensure(hosts.includes(url.hostname), "OSS 回源域名未授权");
  }
  return url;
}
async function upload(meta: Metadata, encrypted: Buffer) {
  const directory = process.env.KS_OSS_DIRECTORY;
  ensure(directory && /^[a-z0-9][a-z0-9_-]{1,63}$/i.test(directory), "OSS 目录配置无效");
  ensure(/^[a-z0-9_-]{1,96}$/i.test(meta.id) && encrypted.length <= limit, "OSS 凭证无效");
  const url = endpoint(
    process.env.KS_OSS_UPLOAD_URL ?? "https://filedata.jetmobo.com/service/resource/upload_file",
    false,
  );
  const body = new FormData();
  body.set("directoryName", directory);
  body.set(
    "file",
    new Blob([new Uint8Array(encrypted)], { type: "application/octet-stream" }),
    meta.id + "-" + meta.digest.slice(0, 12) + ".enc",
  );
  const res = await fetch(url, {
    method: "POST",
    body,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw Error("OSS 上传请求失败");
  });
  ensure(res.status === 200, "OSS 上传 HTTP 状态异常");
  const result = z
    .object({ code: z.literal("0000"), data: z.object({ previewUrl: z.string().trim().min(1) }) })
    .safeParse(await res.json().catch(() => null));
  ensure(result.success, "OSS 上传未返回有效凭证地址");
  const preview = result.data.data.previewUrl;
  endpoint(preview, true);
  return Buffer.from("OSSV1:" + preview, "utf8");
}
async function download(url: URL) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000) }).catch(
    () => {
      throw Error("OSS 回源请求失败");
    },
  );
  ensure(res.status === 200 && res.body, "OSS 凭证读取失败");
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    ensure(Number(res.headers.get("content-length") ?? 0) <= limit, "OSS 凭证过大");
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      ensure(size <= limit, "OSS 凭证过大");
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
export async function storeProofBytes(meta: Metadata, data: Uint8Array) {
  const driver = process.env.KS_STORAGE_DRIVER ?? "db";
  if (driver !== "db") checkDigest(meta, data);
  const encrypted = boxed("proof/" + meta.id, data);
  if (driver === "db") return encrypted;
  if (driver === "oss") return upload(meta, encrypted);
  const path = await location(meta, true),
    tmp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, encrypted, { flag: "wx", mode: 0o600 });
    await link(tmp, path).catch(async (err) => {
      if (err.code !== "EEXIST") throw err;
      await fromFile(path, meta);
    });
  } finally {
    await unlink(tmp).catch((err) => {
      if (err.code !== "ENOENT") throw err;
    });
  }
  // 历史 AES-GCM 密文至少含 nonce 和 tag，空字节串只标记外置文件。
  return Buffer.alloc(0);
}
export async function loadProofBytes(meta: Metadata, bytes: Uint8Array) {
  if (bytes.length > marker.length && marker.equals(bytes.subarray(0, marker.length))) {
    const url = endpoint(Buffer.from(bytes.subarray(marker.length)).toString("utf8"), true);
    const data = unbox("proof/" + meta.id, await download(url));
    checkDigest(meta, data);
    return data;
  }
  if (bytes.length) return unbox("proof/" + meta.id, bytes);
  return fromFile(await location(meta, false), meta);
}
