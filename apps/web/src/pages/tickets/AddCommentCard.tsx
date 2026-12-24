import { AlertCircle } from "lucide-react";
import { useRef, useState } from "react";
import { DateTimePicker } from "@/components/DateTimePicker";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  isCompleteLocalDate,
  isCompleteLocalTime,
  isPartialLocalDateTime,
  localDateTimeToIso,
  splitLocalDateTime,
} from "@/lib/local-date-time";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";

export function AddCommentCard({ ticketId }: { ticketId: string }) {
  const utils = trpc.useUtils();
  const [remark, setRemark] = useState("");
  const [nextContactTime, setNextContactTime] = useState("");
  const [nextContactTimeError, setNextContactTimeError] = useState("");
  // 默认不勾：跟进对外可见是常态，仅内部可见是坐席的显式决定
  const [internalOnly, setInternalOnly] = useState(false);

  const attempt = useRef<{ key: string; id: string } | null>(null);
  const addComment = trpc.ticket.addComment.useMutation({
    onSuccess: (result) => {
      toast.success(
        `工单 ${result.workOrderNumber} 已添加跟进（第 ${result.contactCount} 次联系）`,
      );
      attempt.current = null;
      setRemark("");
      setNextContactTime("");
      setNextContactTimeError("");
      setInternalOnly(false);
      // Status, 联系次数 and the timeline all change server-side
      utils.ticket.detail.invalidate();
      utils.ticket.list.invalidate();
      void utils.ticket.myFollowing.invalidate();
    },
  });

  function submit() {
    if (!remark.trim()) {
      return;
    }
    if (isPartialLocalDateTime(nextContactTime)) {
      const { date, time } = splitLocalDateTime(nextContactTime);
      if (date && !isCompleteLocalDate(date)) {
        setNextContactTimeError("下次联系时间日期格式不正确，请按 YY-MM-DD 输入");
      } else if (time && !isCompleteLocalTime(time)) {
        setNextContactTimeError("下次联系时间时间格式不正确");
      } else {
        setNextContactTimeError("下次联系时间需同时选择日期和时间");
      }
      return;
    }
    if (addComment.isPending) return;
    const key = JSON.stringify([ticketId, remark, nextContactTime, internalOnly]);
    if (attempt.current?.key !== key) {
      const id =
        crypto.randomUUID?.() ??
        "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
          const r = crypto.getRandomValues(new Uint8Array(1))[0]! & 15;
          return (ch === "x" ? r : (r & 3) | 8).toString(16);
        });
      attempt.current = { key, id };
    }
    addComment.mutate({
      clientMutationId: attempt.current.id,
      ticketId,
      remark,
      nextContactTime: localDateTimeToIso(nextContactTime),
      internalOnly,
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <Field>
        <FieldLabel htmlFor="follow-up-remark" className="text-xs text-muted-foreground">
          跟进备注
        </FieldLabel>
        <Textarea
          id="follow-up-remark"
          placeholder="记录本次电话联系客户的情况"
          rows={3}
          value={remark}
          onChange={(event) => setRemark(event.target.value)}
          maxLength={2000}
          disabled={addComment.isPending}
        />
      </Field>

      <Field data-invalid={!!nextContactTimeError}>
        <FieldLabel
          htmlFor="next-contact-time-date"
          className="text-xs font-normal text-muted-foreground"
        >
          下次联系时间（可选，留空则清除已有计划）
        </FieldLabel>
        <DateTimePicker
          id="next-contact-time"
          value={nextContactTime}
          onChange={(value) => {
            setNextContactTime(value);
            if (!isPartialLocalDateTime(value)) {
              setNextContactTimeError("");
            }
          }}
          datePickerAriaLabel="下次联系时间的日期选择器"
          timeAriaLabel="下次联系时间的时分"
          invalid={!!nextContactTimeError}
        />
        <FieldError>{nextContactTimeError}</FieldError>
      </Field>

      {addComment.error && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>添加跟进失败</AlertTitle>
          <AlertDescription>{addComment.error.message}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Checkbox
            id="internal-only"
            checked={internalOnly}
            onCheckedChange={(checked) => setInternalOnly(checked === true)}
            disabled={addComment.isPending}
          />
          <FieldLabel htmlFor="internal-only" className="font-normal text-muted-foreground">
            仅内部可见
          </FieldLabel>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={submit}
          disabled={addComment.isPending || !remark.trim()}
        >
          {addComment.isPending && <Spinner data-icon="inline-start" />}
          {addComment.isPending ? "提交中…" : "提交跟进"}
        </Button>
      </div>
    </div>
  );
}
