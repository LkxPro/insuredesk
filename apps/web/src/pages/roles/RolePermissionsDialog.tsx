import type { Permission, TicketCreateFieldKey } from "@insuredesk/shared";
import { KS_GRANTS } from "@insuredesk/shared";
import { AlertCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/lib/toast";
import { trpc } from "@/lib/trpc";
import { PermissionChecklist } from "./PermissionChecklist";
import { RequiredFieldsChecklist } from "./RequiredFieldsChecklist";
import type { RoleRow } from "./RolesPage";

/**
 * Saving replaces the full set; every holder is re-judged on their next request (即时生效).
 */
export function RolePermissionsDialog({
  role,
  editable,
  onOpenChange,
}: {
  role: RoleRow | null;
  editable: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const utils = trpc.useUtils();
  const open = role !== null;
  const canEdit = editable && role !== null;
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [requiredFields, setRequiredFields] = useState<TicketCreateFieldKey[]>([]);

  useEffect(() => {
    if (role) {
      setPermissions(role.permissions);
      setRequiredFields(role.requiredTicketFields as TicketCreateFieldKey[]);
    }
  }, [role]);

  const systemGrant = trpc.role.setSystemCallLoss.useMutation({
    onSuccess: async ({ enabled }) => {
      await Promise.all([utils.auth.me.invalidate(), utils.role.list.invalidate()]);
      if (!enabled) await utils.callLoss.invalidate();
      toast.success(
        KS_GRANTS.some((p) => permissions.includes(p) !== role?.permissions.includes(p))
          ? "已更新管理员显式权限"
          : enabled
            ? "已开启管理员呼损管理权限"
            : "已关闭管理员呼损管理权限",
      );
      onOpenChange(false);
    },
  });

  const updatePermissions = trpc.role.updatePermissions.useMutation({
    onSuccess: (result) => {
      toast.success(`已更新「${result.name}」的权限，成员下一次请求起生效`);
      utils.role.list.invalidate();
      onOpenChange(false);
    },
  });

  const updateRequiredFields = trpc.role.updateRequiredFields.useMutation({
    onSuccess: (result) => {
      toast.success(`已更新「${result.name}」的建单必填字段`);
      utils.role.list.invalidate();
      onOpenChange(false);
    },
  });

  const busy =
    systemGrant.isPending || updatePermissions.isPending || updateRequiredFields.isPending;

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="flex max-h-[min(720px,90svh)] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{canEdit ? "配置权限" : "查看权限"}</DialogTitle>
          <DialogDescription>
            {role &&
              (role.system && canEdit
                ? "仅可修改呼损和凯森显式权限。保存后对本角色下的所有管理员生效。"
                : canEdit
                  ? `勾选「${role.name}」可用的权限点，保存后自成员下一次请求起生效。`
                  : role.system
                    ? `「${role.name}」是系统角色，仅该角色的管理员可修改呼损和凯森显式权限。`
                    : `「${role.name}」的权限清单（无编辑权限，仅可查看）。`)}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <div>
            <h3 className="mb-3 text-sm font-medium">权限点</h3>
            <PermissionChecklist
              value={permissions}
              onChange={canEdit ? setPermissions : undefined}
              systemOnly={!!role?.system}
              disabled={!canEdit || busy}
            />
          </div>

          <Separator />

          <div>
            <h3 className="mb-3 text-sm font-medium">建单必填字段</h3>
            <RequiredFieldsChecklist
              value={requiredFields}
              onChange={canEdit && !role?.system ? setRequiredFields : undefined}
              disabled={!canEdit || !!role?.system || busy}
            />
          </div>
        </div>

        {(systemGrant.error || updatePermissions.error || updateRequiredFields.error) && (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>保存失败</AlertTitle>
            <AlertDescription>
              {systemGrant.error?.message ||
                updatePermissions.error?.message ||
                updateRequiredFields.error?.message}
            </AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={busy}>
              {canEdit ? "取消" : "关闭"}
            </Button>
          </DialogClose>
          {canEdit && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!role) return;
                if (role.system) {
                  const changed = KS_GRANTS.some(
                    (p) => permissions.includes(p) !== role.permissions.includes(p),
                  );
                  systemGrant.mutate({
                    enabled: permissions.includes("call_loss.manage"),
                    ...(changed
                      ? { grants: KS_GRANTS.filter((p) => permissions.includes(p)) }
                      : {}),
                  });
                  return;
                }
                Promise.all([
                  updatePermissions.mutateAsync({ id: role.id, permissions }),
                  updateRequiredFields.mutateAsync({
                    id: role.id,
                    requiredTicketFields: requiredFields,
                  }),
                ]).catch(() => {
                  // Errors are already displayed via the Alert components
                });
              }}
            >
              {busy && <Spinner data-icon="inline-start" />}
              {busy ? "保存中…" : "保存"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
