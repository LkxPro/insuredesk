import {
  TICKET_FIELDS,
  TICKET_SOURCE_LABELS,
  type TicketCreateFieldKey,
  TicketKindKey,
} from "@insuredesk/shared";
import type { ReactNode } from "react";
import { Controller, type UseFormReturn } from "react-hook-form";
import { formatDateTime } from "@/lib/datetime";
import { DetailItem as Item, DetailSection as Section } from "@/pages/ticket-surface/DetailGrid";
import { StatusBadge } from "@/pages/ticket-surface/StatusBadge";
import { RefundModule } from "./RefundModule";
import { SubmissionTextCollapse } from "./SubmissionTextCollapse";
import { AddressDetailField, RefundDetailField, TicketDetailField } from "./TicketDetailFields";
import type { RefundEditFormValues, TicketFormValues } from "./TicketFormFields";
import type { TicketDetail } from "./ticket-detail";

function StatusSections({ ticket }: { ticket: TicketDetail }) {
  return (
    <>
      <Section title="处理状态">
        <Item label="工单状态">
          <StatusBadge status={ticket.displayStatus} />
        </Item>
        <Item label="责任人">{ticket.assigneeName}</Item>
        <Item label="分配时间">{formatDateTime(ticket.assignedAt)}</Item>
        <Item label="处理时限">
          {ticket.dueAt ? formatDateTime(ticket.dueAt) : ticket.slaPolicyId ? "不设时限" : null}
        </Item>
        <Item label="下次联系时间">{formatDateTime(ticket.nextContactTime)}</Item>
        <Item label="联系次数">{ticket.contactCount}</Item>
      </Section>

      {(ticket.completionTime || ticket.completionStatus) && (
        <Section title="完结信息">
          <Item label="完结时间">{formatDateTime(ticket.completionTime)}</Item>
          <Item label={TICKET_FIELDS.completionStatusId.label}>{ticket.completionStatus}</Item>
        </Section>
      )}
    </>
  );
}

function RefundInfoColumn({
  ticket,
  editing,
  form,
  fieldAddon,
  readOnly,
}: {
  ticket: TicketDetail;
  editing: boolean;
  form: UseFormReturn<RefundEditFormValues>;
  fieldAddon?: (name: TicketCreateFieldKey) => ReactNode;
  readOnly?: boolean;
}) {
  const { dirtyFields, errors } = form.formState;
  const field = (name: "contactPhone" | "slaPolicyId") => (
    <RefundDetailField
      name={name}
      ticket={ticket}
      editing={editing}
      form={form}
      dirty={!!dirtyFields[name]}
      error={errors[name]?.message}
      addon={fieldAddon?.(name)}
    />
  );

  return (
    <div className="flex flex-col gap-6">
      <Section title="基本信息">
        <Item label="创建时间">{formatDateTime(ticket.createdAt)}</Item>
        <Item label="更新时间">{formatDateTime(ticket.updatedAt)}</Item>
        <Item label="工单来源">{TICKET_SOURCE_LABELS[ticket.source]}</Item>
        <Item label="创建人">{ticket.createdBy}</Item>
        <Controller
          control={form.control}
          name="address"
          render={({ field }) => (
            <AddressDetailField
              ticket={ticket}
              editing={editing}
              value={field.value}
              onChange={field.onChange}
              dirty={!!dirtyFields.address}
              error={errors.address?.message}
            />
          )}
        />
      </Section>

      <RefundModule
        ticket={ticket}
        readOnly={readOnly}
        contactPhoneField={editing ? field("contactPhone") : undefined}
      />

      <Section title="分类与等级">
        {field("slaPolicyId")}
        <Item label="跟进频次要求">{ticket.followUpFrequency}</Item>
        <Item label="首响要求">{ticket.firstResponseRequirement}</Item>
      </Section>

      <StatusSections ticket={ticket} />
    </div>
  );
}

export function TicketInfoColumn({
  ticket,
  editing,
  form,
  refundForm,
  fieldAddon,
  readOnly,
}: {
  ticket: TicketDetail;
  editing: boolean;
  form: UseFormReturn<TicketFormValues>;
  refundForm: UseFormReturn<RefundEditFormValues>;
  fieldAddon?: (name: TicketCreateFieldKey) => ReactNode;
  readOnly?: boolean;
}) {
  const { dirtyFields, errors } = form.formState;
  const field = (name: TicketCreateFieldKey) => (
    <TicketDetailField
      name={name}
      ticket={ticket}
      editing={editing}
      form={form}
      dirty={!!dirtyFields[name] || (name === "policyNumbers" && !!dirtyFields.noPolicyNumber)}
      error={errors[name]?.message}
      addon={fieldAddon?.(name)}
    />
  );

  if (ticket.kindKey === TicketKindKey.RefundException) {
    return (
      <RefundInfoColumn
        ticket={ticket}
        editing={editing}
        form={refundForm}
        readOnly={readOnly}
        fieldAddon={fieldAddon}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Section title="基本信息">
        <Item label="创建时间">{formatDateTime(ticket.createdAt)}</Item>
        <Item label="更新时间">{formatDateTime(ticket.updatedAt)}</Item>
        {field("feedbackTime")}
        <Item label="工单来源">{TICKET_SOURCE_LABELS[ticket.source]}</Item>
        <Item label="创建人">{ticket.createdBy}</Item>
      </Section>

      <Section title="业务信息">
        {field("channelId")}
        {field("project")}
        {field("brokerageEntity")}
        {field("paymentChannel")}
        {field("internalOrderNumber")}
        {field("policyNumbers")}
        {field("userFeedbackChannelId")}
        {field("feedbackReceiveChannelId")}
      </Section>

      <Section title="客户信息">
        {field("customerName")}
        {field("phone")}
        {field("contactPhone")}
        {field("nuclearBodyStatus")}
        {field("hasContacted")}
        {field("contactTime")}
        {field("contactId")}
        {ticket.callLoss && (
          <Item label="被叫号码">{ticket.callLoss.calledNumberDisplay || "—"}</Item>
        )}
        <div className="sm:col-span-2 xl:col-span-3">
          <Controller
            control={form.control}
            name="address"
            render={({ field }) => (
              <AddressDetailField
                ticket={ticket}
                editing={editing}
                value={field.value}
                onChange={field.onChange}
                dirty={!!dirtyFields.address}
                error={errors.address?.message}
              />
            )}
          />
        </div>
        <div className="sm:col-span-2 xl:col-span-3">{field("customerRequest")}</div>
      </Section>

      {!editing &&
        ticket.source === "external_channel" &&
        ticket.submissionText != null &&
        ticket.submissionText !== "" && <SubmissionTextCollapse text={ticket.submissionText} />}

      <Section title="分类与等级">
        {field("categoryId")}
        {field("slaPolicyId")}
        {field("priority")}
        <Item label="跟进频次要求">{ticket.followUpFrequency}</Item>
        <Item label="首响要求">{ticket.firstResponseRequirement}</Item>
      </Section>

      <StatusSections ticket={ticket} />
    </div>
  );
}
