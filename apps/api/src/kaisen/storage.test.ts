import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { boxed, enabled } from "./core.ts";
import { archivePath, loadProofBytes, storeProofBytes } from "./storage.ts";

const data = Buffer.from("test receipt content"),
  digest = createHash("sha256").update(data).digest("hex");
const meta = {
  id: "transfer-1",
  batchId: "b-1",
  digest,
  createdAt: new Date("2026-12-31T16:00:00Z"),
};
const key = { ...meta, kind: "vouchers" as const, year: 2027, month: 1 };
afterEach(() => {
  vi.unstubAllEnvs();
});
it("统一归档路径与路径越界保护", () => {
  for (const kind of ["vouchers", "receipts", "export"] as const)
    expect(archivePath({ ...key, kind })).toBe(
      "kaisen-archive/2027/01/batch_b-1/" + kind + "/transfer-1-" + digest + ".enc",
    );
  expect(archivePath({ ...key, batchId: null })).toContain("batch_reserve/");
  for (const patch of [{ id: "../x" }, { batchId: "a/b" }, { month: 13 }, { digest: "bad" }])
    expect(() => archivePath({ ...key, ...patch })).toThrow();
});
it("db 默认兼容旧密文，fs 加密落盘后验证回读与篡改拒绝", async () => {
  vi.stubEnv("KS_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("KS_STORAGE_DRIVER", undefined);
  const old = boxed("proof/" + meta.id, data);
  const bytes = await storeProofBytes(meta, data);
  expect(bytes.equals(data)).toBe(false);
  expect(await loadProofBytes(meta, bytes)).toEqual(data);
  vi.stubEnv("KS_STORAGE_DRIVER", "fs");
  vi.stubEnv("KS_STORAGE_DIR", "relative");
  await expect(storeProofBytes(meta, data)).rejects.toThrow();
  const dir = await mkdtemp(join(tmpdir(), "ks-r6-"));
  try {
    vi.stubEnv("KS_STORAGE_DIR", dir);
    expect(await loadProofBytes(meta, old)).toEqual(data);
    const marker = await storeProofBytes(meta, data);
    expect(marker.length).toBe(0);
    const file = join(dir, archivePath(key));
    expect((await readFile(file)).includes(data)).toBe(false);
    expect(await loadProofBytes(meta, marker)).toEqual(data);
    await storeProofBytes(meta, data);
    await writeFile(file, Buffer.alloc(80));
    await expect(loadProofBytes(meta, marker)).rejects.toThrow();
    await symlink(dir, join(dir, "kaisen-archive", "2028"));
    await expect(
      storeProofBytes({ ...meta, createdAt: new Date("2028-01-01") }, data),
    ).rejects.toThrow();
    vi.stubEnv("KS_STORAGE_DRIVER", "db");
    await expect(loadProofBytes(meta, marker)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("生产开关优先级和旧模式", () => {
  vi.stubEnv("KS_TEST_MODE", undefined);
  vi.stubEnv("KS_ENABLED", "on");
  expect(enabled()).toBe(true);
  vi.stubEnv("KS_TEST_MODE", "on");
  for (const flag of ["off", "false"]) {
    vi.stubEnv("KS_ENABLED", flag);
    expect(enabled()).toBe(false);
  }
  vi.stubEnv("KS_ENABLED", undefined);
  expect(enabled()).toBe(true);
});
it("OSS 本地加密上传、白名单、状态、摘要、大小上限及历史混合读取", async () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("KS_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("KS_STORAGE_DRIVER", "db");
  const db = await storeProofBytes(meta, data);
  let payload = Buffer.alloc(0),
    code = "0000",
    status = 200,
    preview = "",
    calls = 0;
  const server = createServer(async (req, res) => {
    calls++;
    if (req.method === "GET") {
      res.end(payload);
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Response(Buffer.concat(chunks), {
      headers: { "Content-Type": req.headers["content-type"] ?? "" },
    }).formData();
    const file = form.get("file") as File;
    if (
      form.get("directoryName") !== "insuredesk-kaisen-test" ||
      file.name !== meta.id + "-" + digest.slice(0, 12) + ".enc"
    ) {
      res.writeHead(400).end();
      return;
    }
    payload = Buffer.from(await file.arrayBuffer());
    res.writeHead(status).end(JSON.stringify({ code, data: { previewUrl: preview } }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const url = "http://127.0.0.1:" + addr.port;
    preview = url + "/image";
    vi.stubEnv("KS_STORAGE_DRIVER", "oss");
    vi.stubEnv("KS_OSS_ALLOWED_HOSTS", "127.0.0.1");
    vi.stubEnv("KS_OSS_UPLOAD_URL", url);
    vi.stubEnv("KS_OSS_DIRECTORY", "../bad");
    await expect(storeProofBytes(meta, data)).rejects.toThrow("目录");
    vi.stubEnv("KS_OSS_DIRECTORY", "insuredesk-kaisen-test");
    await expect(storeProofBytes(meta, Buffer.from("wrong"))).rejects.toThrow("摘要");
    expect(calls).toBe(0);
    const pointer = await storeProofBytes(meta, data);
    expect(pointer.toString()).toBe("OSSV1:" + preview);
    expect(payload.length).toBe(data.length + 28);
    expect(payload.includes(data)).toBe(false);
    expect(await loadProofBytes(meta, db)).toEqual(data);
    vi.stubEnv("KS_STORAGE_DRIVER", "db");
    expect(await loadProofBytes(meta, pointer)).toEqual(data);
    await expect(loadProofBytes({ ...meta, digest: "0".repeat(64) }, pointer)).rejects.toThrow(
      "摘要",
    );
    payload = Buffer.alloc(3 * 1024 * 1024 + 29);
    await expect(loadProofBytes(meta, pointer)).rejects.toThrow("过大");
    vi.stubEnv("KS_STORAGE_DRIVER", "oss");
    code = "9999";
    await expect(storeProofBytes(meta, data)).rejects.toThrow("上传");
    code = "0000";
    status = 201;
    await expect(storeProofBytes(meta, data)).rejects.toThrow("HTTP");
    status = 200;
    preview = "https://static-cos.jetmobo.com.invalid/file";
    await expect(storeProofBytes(meta, data)).rejects.toThrow("域名");
    await expect(loadProofBytes(meta, Buffer.from("OSSV1:" + preview))).rejects.toThrow("域名");
    vi.stubEnv("NODE_ENV", "production");
    await expect(loadProofBytes(meta, pointer)).rejects.toThrow("不安全");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
