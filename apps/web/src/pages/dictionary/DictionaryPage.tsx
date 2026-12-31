import {
  channelCreateInputSchema,
  completionStatusCreateInputSchema,
  feedbackReceiveChannelCreateInputSchema,
  kaisenReserveReasonCatalogSchemas,
  ticketCategoryCreateInputSchema,
  ticketKindCreateInputSchema,
  userFeedbackChannelCreateInputSchema,
} from "@insuredesk/shared";
import { Settings2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { trpc } from "@/lib/trpc";
import { CatalogAdmin, type CatalogAdminConfig } from "./CatalogAdmin";

const kaisenReserveReasonCatalog: CatalogAdminConfig = {
  idPrefix: "kaisenReserveReason",
  title: "改用备用金原因",
  noun: "原因",
  nameNoun: "原因",
  subtitle: "凯森打款切换微信/支付宝备用金时只列启用项；停用不影响存量打款记录显示。",
  emptyDescription: "新增一个原因后即可在备用金申请中选择。",
  dialogDescription:
    "新增、改名或停用后，备用金申请下拉框实时生效；历史打款记录保留提交时所选原因。",
  createInputSchema: kaisenReserveReasonCatalogSchemas.createInputSchema,
  hooks: {
    useList: () => trpc.kaisenReserveReason.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.kaisenReserveReason.invalidate();
    },
    useCreate: (opts) => trpc.kaisenReserveReason.create.useMutation(opts),
    useUpdate: (opts) => trpc.kaisenReserveReason.update.useMutation(opts),
    useSetActive: (opts) => trpc.kaisenReserveReason.setActive.useMutation(opts),
    useReorder: (opts) => trpc.kaisenReserveReason.reorder.useMutation(opts),
    useDelete: (opts) => trpc.kaisenReserveReason.delete.useMutation(opts),
  },
};

const channelCatalog: CatalogAdminConfig = {
  idPrefix: "channel",
  title: "反馈渠道",
  noun: "渠道",
  nameNoun: "渠道",
  subtitle: "建单与编辑表单只列启用项；停用不影响存量工单的显示。",
  emptyDescription: "新增一个渠道后即可在建单表单中选择。",
  dialogDescription: "改名对存量工单全局生效。",
  createInputSchema: channelCreateInputSchema,
  hooks: {
    useList: () => trpc.channel.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.channel.invalidate();
    },
    useCreate: (opts) => trpc.channel.create.useMutation(opts),
    useUpdate: (opts) => trpc.channel.update.useMutation(opts),
    useSetActive: (opts) => trpc.channel.setActive.useMutation(opts),
    useReorder: (opts) => trpc.channel.reorder.useMutation(opts),
    useDelete: (opts) => trpc.channel.delete.useMutation(opts),
  },
};

const ticketCategoryCatalog: CatalogAdminConfig = {
  idPrefix: "category",
  title: "客诉类别",
  noun: "类别",
  nameNoun: "类别",
  subtitle: "建单与编辑表单只列启用项；停用不影响存量工单的显示。",
  emptyDescription: "新增一个类别后即可在建单表单中选择。",
  dialogDescription: "改名对存量工单全局生效。",
  createInputSchema: ticketCategoryCreateInputSchema,
  hooks: {
    useList: () => trpc.ticketCategory.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.ticketCategory.invalidate();
    },
    useCreate: (opts) => trpc.ticketCategory.create.useMutation(opts),
    useUpdate: (opts) => trpc.ticketCategory.update.useMutation(opts),
    useSetActive: (opts) => trpc.ticketCategory.setActive.useMutation(opts),
    useReorder: (opts) => trpc.ticketCategory.reorder.useMutation(opts),
    useDelete: (opts) => trpc.ticketCategory.delete.useMutation(opts),
  },
};

const completionStatusCatalog: CatalogAdminConfig = {
  idPrefix: "completion-status",
  title: "完结状态",
  noun: "完结状态",
  nameNoun: "状态",
  subtitle: "完结弹窗只列启用项；停用不影响存量工单的显示。",
  emptyDescription: "新增一个状态后即可在完结弹窗中选择。",
  dialogDescription: "改名对存量工单全局生效。",
  createInputSchema: completionStatusCreateInputSchema,
  hooks: {
    useList: () => trpc.completionStatus.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.completionStatus.invalidate();
    },
    useCreate: (opts) => trpc.completionStatus.create.useMutation(opts),
    useUpdate: (opts) => trpc.completionStatus.update.useMutation(opts),
    useSetActive: (opts) => trpc.completionStatus.setActive.useMutation(opts),
    useReorder: (opts) => trpc.completionStatus.reorder.useMutation(opts),
    useDelete: (opts) => trpc.completionStatus.delete.useMutation(opts),
  },
};

const userFeedbackChannelCatalog: CatalogAdminConfig = {
  idPrefix: "user-feedback-channel",
  title: "用户反馈渠道",
  noun: "用户反馈渠道",
  nameNoun: "渠道",
  subtitle: "客户发起侧的反馈途径；建单与编辑表单只列启用项，停用不影响存量工单的显示。",
  emptyDescription: "新增一个渠道后即可在建单表单中选择。",
  dialogDescription: "改名对存量工单全局生效。",
  createInputSchema: userFeedbackChannelCreateInputSchema,
  hooks: {
    useList: () => trpc.userFeedbackChannel.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.userFeedbackChannel.invalidate();
    },
    useCreate: (opts) => trpc.userFeedbackChannel.create.useMutation(opts),
    useUpdate: (opts) => trpc.userFeedbackChannel.update.useMutation(opts),
    useSetActive: (opts) => trpc.userFeedbackChannel.setActive.useMutation(opts),
    useReorder: (opts) => trpc.userFeedbackChannel.reorder.useMutation(opts),
    useDelete: (opts) => trpc.userFeedbackChannel.delete.useMutation(opts),
  },
};

const feedbackReceiveChannelCatalog: CatalogAdminConfig = {
  idPrefix: "feedback-receive-channel",
  title: "反馈信息接收渠道",
  noun: "反馈信息接收渠道",
  nameNoun: "渠道",
  subtitle: "我方收到反馈信息的途径；建单与编辑表单只列启用项，停用不影响存量工单的显示。",
  emptyDescription: "新增一个渠道后即可在建单表单中选择。",
  dialogDescription: "改名对存量工单全局生效。",
  createInputSchema: feedbackReceiveChannelCreateInputSchema,
  hooks: {
    useList: () => trpc.feedbackReceiveChannel.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.feedbackReceiveChannel.invalidate();
    },
    useCreate: (opts) => trpc.feedbackReceiveChannel.create.useMutation(opts),
    useUpdate: (opts) => trpc.feedbackReceiveChannel.update.useMutation(opts),
    useSetActive: (opts) => trpc.feedbackReceiveChannel.setActive.useMutation(opts),
    useReorder: (opts) => trpc.feedbackReceiveChannel.reorder.useMutation(opts),
    useDelete: (opts) => trpc.feedbackReceiveChannel.delete.useMutation(opts),
  },
};

const ticketKindCatalog: CatalogAdminConfig = {
  idPrefix: "ticket-kind",
  title: "工单种类",
  noun: "种类",
  nameNoun: "种类",
  subtitle: "工单的业务种类；绑定系统行为的种类行只能停用，不提供删除入口。",
  emptyDescription: "新增一个种类后即可使用。",
  dialogDescription: "改名对存量工单全局生效。",
  createInputSchema: ticketKindCreateInputSchema,
  hooks: {
    useList: () => trpc.ticketKind.list.useQuery(),
    useInvalidate: () => {
      const utils = trpc.useUtils();
      return () => void utils.ticketKind.invalidate();
    },
    useCreate: (opts) => trpc.ticketKind.create.useMutation(opts),
    useUpdate: (opts) => trpc.ticketKind.update.useMutation(opts),
    useSetActive: (opts) => trpc.ticketKind.setActive.useMutation(opts),
    useReorder: (opts) => trpc.ticketKind.reorder.useMutation(opts),
  },
};

const DICTIONARY_CATALOGS = [
  channelCatalog,
  kaisenReserveReasonCatalog,
  ticketCategoryCatalog,
  completionStatusCatalog,
  userFeedbackChannelCatalog,
  feedbackReceiveChannelCatalog,
  ticketKindCatalog,
];

function CatalogCard({ config, onManage }: { config: CatalogAdminConfig; onManage: () => void }) {
  const list = config.hooks.useList();
  const rows = list.data ?? [];
  const preview = rows
    .slice(0, 3)
    .map((row) => row.name)
    .join("、");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {config.title}
          <Badge variant="secondary">{list.data ? rows.length : "…"}</Badge>
        </CardTitle>
        <CardAction>
          <Button variant="outline" size="sm" aria-label={`管理${config.title}`} onClick={onManage}>
            <Settings2 data-icon="inline-start" />
            管理
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <p className="truncate text-sm text-muted-foreground">
          {preview || config.emptyDescription}
          {rows.length > 3 ? ` 等 ${rows.length} 项` : ""}
        </p>
      </CardContent>
    </Card>
  );
}

export function DictionaryPage() {
  const [managing, setManaging] = useState<CatalogAdminConfig | null>(null);

  return (
    <div className="flex flex-1 flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">字典管理</h1>
        <p className="text-sm text-muted-foreground">
          维护工单和打款可选项。工单字典改名全局生效，历史打款保留原原因。
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {DICTIONARY_CATALOGS.map((config) => (
          <CatalogCard key={config.idPrefix} config={config} onManage={() => setManaging(config)} />
        ))}
      </div>

      <Sheet open={managing !== null} onOpenChange={(open) => !open && setManaging(null)}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
          {managing && (
            <>
              <SheetHeader>
                <SheetTitle>{managing.title}</SheetTitle>
                <SheetDescription>{managing.subtitle}</SheetDescription>
              </SheetHeader>
              <div className="px-4 pb-6">
                <CatalogAdmin config={managing} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
