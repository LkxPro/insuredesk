import type { TicketRelatedMatch } from "@insuredesk/shared";
import {
  applyNoPolicyNumber,
  CALLBACK_DELIVERY_STATUSES,
  CREATOR_BACKED_SOURCES,
  deriveDisplayStatus,
  formatFirstResponseRequirement,
  formatFollowUpFrequency,
  isCreatorBackedSource,
  ksGroups,
  nuclearBodyStatusSchema,
  prioritySchema,
  processLogActionSchema,
  refundTradePushSchema,
  reminderRulesSchema,
  substringSearchPattern,
  TICKET_CREATE_FIELD_KEYS,
  TICKET_FIELDS,
  TICKET_SOURCE_LABELS,
  type TicketCreateData,
  type TicketCreateFieldKey,
  TicketKindKey,
  type TicketListQuery,
  TicketStatus,
  ticketListFilterConditions,
  ticketSourceSchema,
  ticketStatusSchema,
} from "@insuredesk/shared";
import { z } from "zod";
import type { Clock } from "../clock.ts";
import type { Prisma, PrismaClient, SlaPolicy } from "../generated/prisma/client.ts";
import type { AuthenticatedUser } from "./auth.service.ts";
import { channelCatalog } from "./channel.service.ts";
import { applyTicketDataScope } from "./data-scope.service.ts";
import { feedbackReceiveChannelCatalog } from "./feedback-receive-channel.service.ts";
import { toTicketAddressColumns } from "./ticket-address.service.ts";
import { ticketCategoryCatalog } from "./ticket-category.service.ts";
import { displayStatusTicketWhere } from "./ticket-display-status.ts";
import { DuplicateTicketsFoundError } from "./ticket-duplicate.service.ts";
import { requireTicketKindId } from "./ticket-kind.service.ts";
import { latestTicketMessages } from "./ticket-message.service.ts";
import {
  findRelatedTickets,
  lockRelatedTicketMatch,
  relatedTicketWhere,
} from "./ticket-related.service.ts";
import { userFeedbackChannelCatalog } from "./user-feedback-channel.service.ts";

export interface TicketServiceDeps {
  prisma: PrismaClient;
  clock: Clock;
}

export class SlaPolicyNotConfiguredError extends Error {
  constructor(label: string) {
    super(`时效策略「${label}」缺少 SLA 策略配置或已停用`);
    this.name = "SlaPolicyNotConfiguredError";
  }
}

export class SlaPolicyKindMismatchError extends SlaPolicyNotConfiguredError {
  constructor(name: string) {
    super(name);
    this.name = "SlaPolicyKindMismatchError";
    this.message = `时效策略「${name}」不属于该工单的种类组`;
  }
}

export class RequiredFieldsMissingError extends Error {
  constructor(missingFields: string[]) {
    super(`以下字段为必填项：${missingFields.join("、")}`);
    this.name = "RequiredFieldsMissingError";
  }
}

const HOUR_MS = 60 * 60 * 1000;

export function toDateOrNull(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

/** 改策略沿用原 slaAnchorAt，不重新起算时限。 */
export function computeDueAt(slaAnchorAt: Date, overdueHours: number | null): Date | null {
  return overdueHours === null ? null : new Date(slaAnchorAt.getTime() + overdueHours * HOUR_MS);
}

export async function findSlaPolicyById(
  db: Pick<PrismaClient, "slaPolicy">,
  slaPolicyId: string | null,
): Promise<SlaPolicy | null> {
  if (slaPolicyId === null) {
    return null;
  }
  const policy = await db.slaPolicy.findUnique({ where: { id: slaPolicyId } });
  if (!policy) {
    throw new SlaPolicyNotConfiguredError(slaPolicyId);
  }
  return policy;
}

export async function resolveSlaPolicy(
  db: Pick<PrismaClient, "slaPolicy">,
  slaPolicyId: string | null,
  expectedKindId: string,
): Promise<SlaPolicy | null> {
  const policy = await findSlaPolicyById(db, slaPolicyId);
  if (policy !== null && !policy.active) {
    throw new SlaPolicyNotConfiguredError(policy.name);
  }
  if (policy !== null && policy.kindId !== expectedKindId) {
    throw new SlaPolicyKindMismatchError(policy.name);
  }
  return policy;
}

/** 未指定策略不运行 SLA 时钟，也不触发 SLA 告警。 */
export function stampFromPolicy(
  policy: SlaPolicy | null,
  slaAnchorAt: Date,
): {
  slaPolicyId: string | null;
  dueAt: Date | null;
  followUpFrequency: string | null;
  firstResponseRequirement: string | null;
} {
  if (policy === null) {
    return {
      slaPolicyId: null,
      dueAt: null,
      followUpFrequency: null,
      firstResponseRequirement: null,
    };
  }
  return {
    slaPolicyId: policy.id,
    dueAt: computeDueAt(slaAnchorAt, policy.overdueHours),
    followUpFrequency: formatFollowUpFrequency(reminderRulesSchema.parse(policy.reminderRules)),
    firstResponseRequirement: formatFirstResponseRequirement(policy.firstResponseMinutes),
  };
}

export async function computeSlaStamp(
  db: Pick<PrismaClient, "slaPolicy">,
  slaPolicyId: string | null,
  slaAnchorAt: Date,
  expectedKindId: string,
) {
  return stampFromPolicy(await resolveSlaPolicy(db, slaPolicyId, expectedKindId), slaAnchorAt);
}

function validateRequiredFields(input: TicketCreateData, requiredFields: string[]): void {
  const missingLabels: string[] = [];
  for (const field of requiredFields) {
    if (!TICKET_CREATE_FIELD_KEYS.includes(field as TicketCreateFieldKey)) {
      continue;
    }
    // 「无保单号」是明确表态，不算未填写
    if (field === "policyNumbers" && input.noPolicyNumber) {
      continue;
    }
    const value = input[field as TicketCreateFieldKey];
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) {
      missingLabels.push(TICKET_FIELDS[field as TicketCreateFieldKey].label);
    }
  }
  if (missingLabels.length > 0) {
    throw new RequiredFieldsMissingError(missingLabels);
  }
}

export function complaintDetailData(
  data: TicketCreateData,
): Omit<TicketCreateData, "contactPhone" | "slaPolicyId" | "complaintLevel" | "address"> {
  const {
    contactPhone: _corePhone,
    slaPolicyId: _corePolicy,
    complaintLevel: _legacy,
    address: _coreAddress,
    ...detail
  } = data;
  return detail;
}

/** 工单和首条创建日志必须同事务落库，不能存在无时间线起点的工单。 */
export async function createTicket(
  { prisma, clock }: TicketServiceDeps,
  creator: AuthenticatedUser,
  input: TicketCreateData,
  options?: { allowDuplicate?: boolean },
) {
  const data = applyNoPolicyNumber(input);
  const role = await prisma.role.findUnique({
    where: { id: creator.roleId },
    select: { requiredTicketFields: true },
  });
  if (role) {
    validateRequiredFields(data, role.requiredTicketFields);
  }

  const now = clock.now();
  const kindId = await requireTicketKindId(prisma, TicketKindKey.Complaint);
  const slaStamp = await computeSlaStamp(prisma, data.slaPolicyId, now, kindId);
  const detail = complaintDetailData(data);
  const address = toTicketAddressColumns(data.address ?? null);

  return prisma.$transaction(async (tx) => {
    // 提交兜底查重：与插入同事务，命中即整体回滚；批量导入不经此路，天然豁免
    if (!options?.allowDuplicate) await lockRelatedTicketMatch(tx, data);
    const related = options?.allowDuplicate
      ? []
      : await findRelatedTickets({ prisma: tx, clock }, creator, {
          policyNumbers: data.policyNumbers,
          phone: data.phone,
          contactPhone: data.contactPhone,
        });
    if (related.length > 0) throw new DuplicateTicketsFoundError(related.length);
    await ticketCategoryCatalog.resolveNewRef(tx, data.categoryId);
    await channelCatalog.resolveNewRef(tx, data.channelId);
    await userFeedbackChannelCatalog.resolveNewRef(tx, data.userFeedbackChannelId);
    await feedbackReceiveChannelCatalog.resolveNewRef(tx, data.feedbackReceiveChannelId);

    const ticket = await tx.ticket.create({
      data: {
        contactPhone: data.contactPhone,
        ...address,
        createdAt: now,
        slaAnchorAt: now,
        kindId,
        source: "manual",
        creatorId: creator.id,
        status: TicketStatus.Unassigned,
        ...slaStamp,
        complaintDetail: {
          create: {
            ...detail,
            feedbackTime: toDateOrNull(detail.feedbackTime),
            contactTime: toDateOrNull(detail.contactTime),
          },
        },
      },
    });

    await tx.processLog.create({
      data: {
        ticketId: ticket.id,
        operatorId: creator.id,
        // Name snapshot on purpose: the timeline shows who it was
        // at the time, even after renames — unlike the derived createdBy.
        operatorName: creator.name,
        action: "create",
        remark: "创建工单",
        at: now,
      },
    });

    return ticket;
  });
}

const lossInclude = {
  lossDetail: { select: { calledNumber: true } },
  lossEvents: {
    where: { eventType: "REMIND" },
    orderBy: { receivedAt: "desc" },
    take: 1,
    select: { receivedAt: true, calledNumber: true },
  },
} satisfies Prisma.TicketInclude;

function lossInfo(
  row: Pick<TicketListRow, "source" | "lossDetail" | "lossEvents" | "lossPending">,
) {
  if (row.source !== "call_loss" && !row.lossDetail) return null;
  const last = row.lossEvents[0];
  return {
    pendingCount: row.lossPending,
    level: Math.min(3, row.lossPending),
    lastReminderAt: last?.receivedAt.toISOString() ?? null,
    calledNumberDisplay:
      (last?.calledNumber ?? row.lossDetail?.calledNumber)?.replace(/^0086/, "") ?? null,
  };
}
const listInclude = {
  ksCase: { select: { stage: true } },
  ...lossInclude,
  creator: { select: { name: true } },
  assignee: { select: { name: true } },
  slaPolicy: { select: { name: true } },
  complaintDetail: {
    select: {
      customerName: true,
      policyNumbers: true,
      noPolicyNumber: true,
      // Catalog references render their CURRENT names — a rename shows through
      category: { select: { name: true } },
      channel: { select: { name: true } },
    },
  },
} satisfies Prisma.TicketInclude;

type TicketListRow = Prisma.TicketGetPayload<{ include: typeof listInclude }>;

type TicketListFilters = Pick<
  TicketListQuery,
  | "ks"
  | "status"
  | "kindId"
  | "channelId"
  | "categoryId"
  | "completionStatusId"
  | "slaPolicyId"
  | "assigneeId"
  | "creatorId"
  | "firstResponse"
  | "policyNumberState"
  | "userFeedbackChannelId"
  | "locationCode"
  | "source"
  | "search"
  | "createdFrom"
  | "createdTo"
>;

/**
 * 搜索契约是子串、不区分大小写，且以各值的
 * 空格连接形态整体匹配（带空格的搜索词可跨值命中）；Prisma 的标量数组
 * 过滤器只有整项精确匹配，表达不了这条谓词，故走 raw SQL。
 */
async function searchPolicyNumbersTicketIds(
  prisma: PrismaClient,
  search: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ ticketId: string }>>`
    SELECT "ticketId" FROM ticket_complaint_details WHERE array_to_string("policyNumbers", ' ') ILIKE ${substringSearchPattern(search)}
  `;
  return rows.map((row) => row.ticketId);
}

export function locationCodeTicketWhere(code: string): Prisma.TicketWhereInput {
  return {
    OR: [
      { districtCode: code },
      { districtCode: null, cityCode: code },
      { districtCode: null, cityCode: null, provinceCode: code },
    ],
  };
}

/** 列表与导出必须使用相同的数据范围和筛选口径。 */
export async function buildTicketListWhere(
  prisma: PrismaClient,
  viewer: AuthenticatedUser,
  query: TicketListFilters,
  now: Date,
): Promise<Prisma.TicketWhereInput> {
  const filters: Prisma.TicketWhereInput[] = [];
  if (query.ks === "untagged")
    filters.push({
      source: "jb-insurance",
      refundDetail: { isNot: null },
      ksCase: { is: null },
      status: { not: "completed" },
    });
  else if (query.ks === "non_ks")
    filters.push({ OR: [{ ksCase: { is: null } }, { ksCase: { stage: "other" } }] });
  else if (query.ks === "ks") filters.push({ ksCase: { is: { stage: { not: "other" } } } });
  else if (query.ks) filters.push({ ksCase: { stage: { in: ksGroups[query.ks].stages } } });
  if (query.creatorId && query.creatorId.length > 0) {
    filters.push({
      source: { in: [...CREATOR_BACKED_SOURCES] },
      creatorId: { in: query.creatorId },
    });
  }
  if (query.channelId && query.channelId.length > 0) {
    // 退费行无 detail：渠道/类别筛选对退费恒不命中（故意）
    filters.push({ complaintDetail: { channelId: { in: query.channelId } } });
  }
  if (query.categoryId && query.categoryId.length > 0) {
    filters.push({ complaintDetail: { categoryId: { in: query.categoryId } } });
  }
  if (query.completionStatusId && query.completionStatusId.length > 0) {
    filters.push({ completionStatusId: { in: query.completionStatusId } });
  }
  if (query.userFeedbackChannelId && query.userFeedbackChannelId.length > 0) {
    filters.push({
      complaintDetail: { userFeedbackChannelId: { in: query.userFeedbackChannelId } },
    });
  }
  if (query.locationCode !== undefined) {
    filters.push(locationCodeTicketWhere(query.locationCode));
  }
  if (query.policyNumberState?.includes("none")) {
    filters.push({ complaintDetail: { noPolicyNumber: true } });
  }
  if (query.source && query.source.length > 0) {
    filters.push({ source: { in: query.source } });
  }
  for (const condition of ticketListFilterConditions(query)) {
    switch (condition.kind) {
      case "statusIn":
        filters.push({
          OR: condition.statuses.map((status) => displayStatusTicketWhere(status, now)),
        });
        break;
      case "kindIn":
        filters.push({ kindId: { in: [...condition.kindIds] } });
        break;
      case "assigneeIn":
        filters.push({ assigneeId: { in: [...condition.assigneeIds] } });
        break;
      case "firstResponsePending":
        // 待首响口径（业务 invariant）= 在途已分配（assigned/processing）且零次
        // 联系：与 dashboard 待首响卡、我的待办 awaiting_first_response 同口径；
        // 未分配不算待首响（未分配不进任何人的待办）。
        filters.push({
          status: { in: [TicketStatus.Assigned, TicketStatus.Processing] },
          contactCount: 0,
        });
        break;
      case "slaPolicyIn": {
        const inPolicies = { slaPolicyId: { in: [...condition.policyIds] } };
        filters.push(condition.orNull ? { OR: [inPolicies, { slaPolicyId: null }] } : inPolicies);
        break;
      }
      case "search":
        filters.push({
          OR: [
            { workOrderNumber: { contains: condition.term, mode: "insensitive" } },
            {
              complaintDetail: {
                customerName: { contains: condition.term, mode: "insensitive" },
              },
            },
            { id: { in: await searchPolicyNumbersTicketIds(prisma, condition.term) } },
            {
              complaintDetail: { phone: { contains: condition.term, mode: "insensitive" } },
            },
            {
              refundDetail: {
                OR: [
                  { holderName: { contains: condition.term, mode: "insensitive" } },
                  { holderPhone: { contains: condition.term, mode: "insensitive" } },
                  { policyNo: { contains: condition.term, mode: "insensitive" } },
                ],
              },
            },
            { contactPhone: { contains: condition.term, mode: "insensitive" } },
          ],
        });
        break;
      case "createdAtRange":
        filters.push({
          createdAt: {
            ...(condition.gte !== undefined && { gte: condition.gte }),
            ...(condition.lte !== undefined && { lte: condition.lte }),
          },
        });
        break;
    }
  }

  return {
    deletedAt: null,
    ...applyTicketDataScope(viewer),
    AND: filters,
  };
}

export async function listCreatorOptions({ prisma }: TicketServiceDeps, viewer: AuthenticatedUser) {
  return prisma.user.findMany({
    where: {
      createdTickets: {
        some: {
          deletedAt: null,
          source: { in: [...CREATOR_BACKED_SOURCES] },
          ...applyTicketDataScope(viewer),
        },
      },
    },
    select: { id: true, name: true, active: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

export function buildTicketListOrderBy(
  query: Pick<TicketListQuery, "sortBy" | "sortOrder">,
): Prisma.TicketOrderByWithRelationInput[] {
  // 无时限不代表最紧急，正反向排序都必须置后。
  const orderBy: Prisma.TicketOrderByWithRelationInput =
    query.sortBy === "dueAt"
      ? { dueAt: { sort: query.sortOrder, nulls: "last" } }
      : { createdAt: query.sortOrder };
  return [orderBy, { id: "desc" }];
}

/** 状态筛选和展示必须共用同一时刻，避免请求跨越时效边界后口径不一致。 */
export async function listTickets(
  { prisma, clock }: TicketServiceDeps,
  viewer: AuthenticatedUser,
  query: TicketListQuery,
  following = false,
) {
  const now = clock.now();
  const filters = await buildTicketListWhere(prisma, viewer, query, now);
  const where = following
    ? { AND: [filters, { assigneeId: viewer.id, deletedAt: null, status: { not: "completed" } }] }
    : filters;

  const [rows, total] = await prisma.$transaction([
    prisma.ticket.findMany({
      where,
      include: listInclude,
      orderBy: following
        ? [{ lossPending: "desc" }, { updatedAt: "desc" }, { id: "desc" }]
        : buildTicketListOrderBy(query),
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.ticket.count({ where }),
  ]);

  const latestMessages = await latestTicketMessages(
    prisma,
    rows.map((row) => row.id),
  );
  return {
    items: rows.map((row) => ({
      ...serializeTicketListItem(row, now),
      latestMessage: latestMessages.get(row.id)?.remark ?? null,
      latestMessageAction: latestMessages.get(row.id)?.action ?? null,
      latestMessageAuthor: latestMessages.get(row.id)?.operatorName ?? null,
      latestMessageAt: latestMessages.get(row.id)?.at.toISOString() ?? null,
    })),
    total,
    page: query.page,
    pageSize: query.pageSize,
  };
}

function parseNullable<T>(
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  value: string | null,
  field: string,
  ticketId: string,
): T | null {
  if (value === null) return null;
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  console.warn("Invalid ticket detail enum", { ticketId, field });
  return null;
}

function serializeTicketListItem(ticket: TicketListRow, now: Date) {
  const source = ticketSourceSchema.parse(ticket.source);
  const status = ticketStatusSchema.parse(ticket.status);
  const detail = ticket.complaintDetail;

  return {
    id: ticket.id,
    workOrderNumber: ticket.workOrderNumber,
    ...(ticket.ksCase && ticket.ksCase.stage !== "other" ? { ksStage: ticket.ksCase.stage } : {}),
    callLoss: lossInfo(ticket),
    createdAt: ticket.createdAt.toISOString(),
    source,
    channel: detail?.channel?.name ?? null,
    category: detail?.category?.name ?? null,
    slaPolicyId: ticket.slaPolicyId,
    slaPolicyName: ticket.slaPolicy?.name ?? null,
    customerName: detail?.customerName ?? null,
    policyNumbers: detail?.policyNumbers ?? [],
    noPolicyNumber: detail?.noPolicyNumber ?? false,
    status,
    displayStatus: deriveDisplayStatus(status, ticket.dueAt, now),
    createdBy: isCreatorBackedSource(source)
      ? (ticket.creator?.name ?? null)
      : TICKET_SOURCE_LABELS[source],
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assignee?.name ?? null,
    dueAt: ticket.dueAt?.toISOString() ?? null,
  };
}

const detailInclude = {
  ksCase: { select: { stage: true } },
  ...lossInclude,
  creator: { select: { name: true } },
  assignee: { select: { name: true } },
  slaPolicy: { select: { id: true, name: true, active: true } },
  kind: { select: { key: true } },
  completionStatus: { select: { name: true } },
  complaintDetail: {
    include: {
      // id/active ride along for the edit form: a disabled current value stays
      // selectable (labelled 已停用) while other disabled options never appear
      category: { select: { id: true, name: true, active: true } },
      channel: { select: { id: true, name: true, active: true } },
      userFeedbackChannel: { select: { id: true, name: true, active: true } },
      feedbackReceiveChannel: { select: { id: true, name: true, active: true } },
    },
  },
  refundDetail: true,
  // 详情页只展示最新一次投递（完结一次 = 至多一条业务投递，重投复位同一行）
  callbackDeliveries: { orderBy: [{ createdAt: "desc" as const }], take: 1 },
  processLogs: { orderBy: [{ at: "asc" }, { id: "asc" }] },
} satisfies Prisma.TicketInclude;

type TicketWithDetail = Prisma.TicketGetPayload<{ include: typeof detailInclude }>;

/** 无权访问与不存在均返回 null，不泄露工单是否存在。 */
export async function getTicketDetail(
  { prisma, clock }: TicketServiceDeps,
  viewer: AuthenticatedUser,
  ticketId: string,
  relatedMatch?: TicketRelatedMatch,
) {
  const ticket = await prisma.ticket.findFirst({
    where: {
      id: ticketId,
      deletedAt: null,
      ...(relatedMatch ? relatedTicketWhere(viewer, relatedMatch) : applyTicketDataScope(viewer)),
    },
    include: detailInclude,
  });
  return ticket === null ? null : serializeTicketDetail(ticket, clock.now());
}

function serializeTicketDetail(ticket: TicketWithDetail, now: Date) {
  const source = ticketSourceSchema.parse(ticket.source);
  const status = ticketStatusSchema.parse(ticket.status);
  const detail = ticket.complaintDetail;
  const priority = parseNullable(prioritySchema, detail?.priority ?? null, "priority", ticket.id);

  return {
    id: ticket.id,
    workOrderNumber: ticket.workOrderNumber,
    callLoss: lossInfo(ticket),
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    feedbackTime: detail?.feedbackTime?.toISOString() ?? null,
    source,
    // 由谁创建 is derived at read time, never snapshotted onto the ticket:
    // creator-backed tickets show the creator's *current* name, external ones
    // the source label.
    createdBy: isCreatorBackedSource(source)
      ? (ticket.creator?.name ?? null)
      : TICKET_SOURCE_LABELS[source],
    channel: detail?.channel ?? null,
    project: detail?.project ?? null,
    brokerageEntity: detail?.brokerageEntity ?? null,
    paymentChannel: detail?.paymentChannel ?? null,
    internalOrderNumber: detail?.internalOrderNumber ?? null,
    policyNumbers: detail?.policyNumbers ?? [],
    noPolicyNumber: detail?.noPolicyNumber ?? false,
    userFeedbackChannel: detail?.userFeedbackChannel ?? null,
    feedbackReceiveChannel: detail?.feedbackReceiveChannel ?? null,
    customerName: detail?.customerName ?? null,
    phone: detail?.phone ?? null,
    contactPhone: ticket.contactPhone,
    address:
      ticket.provinceCode === null || ticket.provinceName === null
        ? null
        : {
            provinceCode: ticket.provinceCode,
            provinceName: ticket.provinceName,
            cityCode: ticket.cityCode,
            cityName: ticket.cityName,
            districtCode: ticket.districtCode,
            districtName: ticket.districtName,
          },
    customerRequest: detail?.customerRequest ?? null,
    submissionText: ticket.submissionText,
    nuclearBodyStatus: parseNullable(
      nuclearBodyStatusSchema,
      detail?.nuclearBodyStatus ?? null,
      "nuclearBodyStatus",
      ticket.id,
    ),
    hasContacted: detail?.hasContacted ?? null,
    contactTime: detail?.contactTime?.toISOString() ?? null,
    contactId: detail?.contactId ?? null,
    category: detail?.category ?? null,
    slaPolicyId: ticket.slaPolicyId,
    slaPolicy: ticket.slaPolicy,
    kindKey: ticket.kind.key,
    ...(ticket.ksCase && ticket.ksCase.stage !== "other" ? { ksStage: ticket.ksCase.stage } : {}),
    refundDetail:
      ticket.refundDetail === null
        ? null
        : {
            sysOrderId: ticket.refundDetail.sysOrderId,
            endorNo: ticket.refundDetail.endorNo,
            workOrderType: ticket.refundDetail.workOrderType,
            expectedAmount: ticket.refundDetail.expectedAmount,
            refundCreateTime: ticket.refundDetail.refundCreateTime.toISOString(),
            refundTrades: z.array(refundTradePushSchema).parse(ticket.refundDetail.refundTrades),
            holderName: ticket.refundDetail.holderName,
            holderPhone: ticket.refundDetail.holderPhone,
            companyName: ticket.refundDetail.companyName,
            productId: ticket.refundDetail.productId,
            productName: ticket.refundDetail.productName,
            policyNo: ticket.refundDetail.policyNo,
            failureReason: ticket.refundDetail.failureReason,
            pushedFields: ticket.refundDetail.pushedFields,
            compensationAmount: ticket.refundDetail.compensationAmount,
          },
    callbackDelivery:
      ticket.callbackDeliveries[0] === undefined
        ? null
        : {
            id: ticket.callbackDeliveries[0].id,
            status: z.enum(CALLBACK_DELIVERY_STATUSES).parse(ticket.callbackDeliveries[0].status),
            attempts: ticket.callbackDeliveries[0].attempts,
            lastError: ticket.callbackDeliveries[0].lastError,
            deliveredAt: ticket.callbackDeliveries[0].deliveredAt?.toISOString() ?? null,
          },
    priority,
    followUpFrequency: ticket.followUpFrequency,
    firstResponseRequirement: ticket.firstResponseRequirement,
    status,
    displayStatus: deriveDisplayStatus(status, ticket.dueAt, now),
    assigneeId: ticket.assigneeId,
    assigneeName: ticket.assignee?.name ?? null,
    assignedAt: ticket.assignedAt?.toISOString() ?? null,
    dueAt: ticket.dueAt?.toISOString() ?? null,
    nextContactTime: ticket.nextContactTime?.toISOString() ?? null,
    contactCount: ticket.contactCount,
    completionTime: ticket.completionTime?.toISOString() ?? null,
    completionStatusId: ticket.completionStatusId,
    completionStatus: ticket.completionStatus?.name ?? null,
    processLogs: ticket.processLogs.map((log) => ({
      id: log.id,
      operatorId: log.operatorId,
      operatorName: log.operatorName,
      operatorAvatar: log.operatorAvatar,
      action: processLogActionSchema.parse(log.action),
      from: log.from,
      to: log.to,
      remark: log.remark,
      at: log.at.toISOString(),
    })),
  };
}
