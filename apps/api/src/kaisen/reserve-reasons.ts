import { randomUUID } from "node:crypto";
import { KS_BANK_FAILURE_REASON, ksNote } from "@insuredesk/shared";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.ts";
import {
  CatalogInUseError,
  CatalogNameConflictError,
  CatalogNotFoundError,
  CatalogOrderMismatchError,
  type CatalogRow,
  type CatalogService,
  CatalogUnavailableError,
} from "../services/dictionary-catalog.service.ts";
import type { Tx } from "./core.ts";
import { ensure } from "./rules.ts";

// id=1 belongs exclusively to the module settings.
const id = 2;
const labels = { noun: "改用备用金原因", nameNoun: "原因", refNoun: "原因" };
const schema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    active: z.boolean(),
    displayOrder: z.number().int(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
);
type Rows = z.output<typeof schema>;
type Db = Parameters<CatalogService["list"]>[0];
async function read(db: Db): Promise<Rows> {
  const row = await db.ksSettings.findUnique({ where: { id } });
  if (row)
    return schema
      .parse(row.value)
      .sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name, "zh"));
  const epoch = new Date(0).toISOString();
  return [
    "客户不愿提供银行卡信息",
    "客户名下已无其他可用银行卡",
    "三方代为投诉",
    KS_BANK_FAILURE_REASON,
  ].map((name, i) => ({
    id: "reserve-" + (i + 1),
    name,
    active: true,
    displayOrder: i + 1,
    createdAt: epoch,
    updatedAt: epoch,
  }));
}
// The advisory lock covers the absent row too. Submissions share the same
// critical section so deactivation/deletion cannot race a new reference.
async function locked(tx: Tx) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(126375,2)`;
  await tx.$queryRaw`SELECT id FROM ks_settings WHERE id=2 FOR UPDATE`;
  return read(tx);
}
export async function checkReserveReason(tx: Tx, name: string) {
  ensure(
    name && (await locked(tx)).some((r) => r.active && r.name === name),
    "请选择有效的改用备用金原因",
  );
}
function find(rows: Rows, key: string) {
  const row = rows.find((r) => r.id === key);
  if (!row) throw new CatalogNotFoundError(labels);
  return row;
}
function unique(rows: Rows, name: string, key?: string) {
  ensure(ksNote.safeParse(name).success, "请勿在原因中填写卡号、证件号");
  if (rows.some((r) => r.name === name && r.id !== key)) throw new CatalogNameConflictError(labels);
}
async function resolveNewRef(db: Db, key: string): Promise<CatalogRow>;
async function resolveNewRef(db: Db, key: string | null): Promise<CatalogRow | null>;
async function resolveNewRef(db: Db, key: string | null) {
  if (key === null) return null;
  const row = (await read(db)).find((r) => r.id === key);
  if (!row?.active) throw new CatalogUnavailableError(labels, row ? "disabled" : "missing");
  return { ...row, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) };
}
export function reserveReasons(actor: string) {
  function edit<T>(db: Db, fn: (rows: Rows, now: string, tx: Tx) => T | Promise<T>): Promise<T> {
    async function write(tx: Tx) {
      const rows = await locked(tx);
      const result = await fn(rows, new Date().toISOString(), tx);
      const data = { value: rows, actor };
      await tx.ksSettings.upsert({ where: { id }, create: { id, ...data }, update: data });
      return result;
    }
    const client = db as PrismaClient;
    return typeof client.$transaction === "function" ? client.$transaction(write) : write(db);
  }
  return {
    resolveNewRef,
    async list(db) {
      const rows = await read(db);
      const counts = await db.ksTransfer.groupBy({
        by: ["changeReason"],
        where: { method: { not: "bank" }, changeReason: { in: rows.map((r) => r.name) } },
        _count: { _all: true },
      });
      const usage = new Map(counts.map((c) => [c.changeReason, c._count._all]));
      return rows.map((r) => ({
        ...r,
        sortOrder: r.displayOrder,
        usageCount: usage.get(r.name) ?? 0,
        pinned: false,
      }));
    },
    async listOptions(db) {
      return (await read(db)).filter((r) => r.active).map(({ id, name }) => ({ id, name }));
    },
    async listFilterOptions(db) {
      return (await read(db)).map(({ id, name, active }) => ({ id, name, active }));
    },
    create(db, input) {
      return edit(db, (rows, now) => {
        unique(rows, input.name);
        const row = {
          id: randomUUID(),
          name: input.name,
          active: true,
          displayOrder: input.displayOrder ?? (rows.at(-1)?.displayOrder ?? 0) + 1,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(row);
        return row;
      });
    },
    update(db, input) {
      return edit(db, (rows, now) => {
        const row = find(rows, input.id);
        unique(rows, input.name, row.id);
        return Object.assign(row, input, { updatedAt: now });
      });
    },
    setActive(db, key, active) {
      return edit(db, (rows, now) => Object.assign(find(rows, key), { active, updatedAt: now }));
    },
    reorder(db, ids) {
      return edit(db, (rows, now) => {
        const order = new Map(ids.map((key, i) => [key, i + 1]));
        if (
          ids.length !== rows.length ||
          order.size !== rows.length ||
          rows.some((r) => !order.has(r.id))
        )
          throw new CatalogOrderMismatchError(labels);
        for (const r of rows) {
          r.displayOrder = order.get(r.id) ?? r.displayOrder;
          r.updatedAt = now;
        }
        return { ids };
      });
    },
    delete(db, key) {
      return edit(db, async (rows, _now, tx) => {
        const row = find(rows, key);
        const count = await tx.ksTransfer.count({
          where: { method: { not: "bank" }, changeReason: row.name },
        });
        if (count) throw new CatalogInUseError(labels, count);
        rows.splice(rows.indexOf(row), 1);
        return { id: key };
      });
    },
  } satisfies CatalogService;
}
