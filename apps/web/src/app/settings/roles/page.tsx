"use client";

import { useEffect, useRef, useState, useCallback, FormEvent } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import PermissionGuard from "@/components/PermissionGuard";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { confirm, toastSuccess, alertError } from "@/lib/swal";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Role {
  id: string;
  name: string;
  parentId: string | null;
  isSystem: boolean;
  _count: { users: number; children: number };
}

interface PageMeta {
  page: string;
  actions: string[];
}

const PAGE_LABELS: Record<string, string> = {
  dashboard: "แดชบอร์ด",
  inventory: "คลังสินค้า",
  receiving: "รับสินค้า",
  sales: "การขาย",
  customers: "ลูกค้า",
  contracts: "สัญญา",
  finance: "การเงิน",
  payments: "รับชำระ",
  cash_drawer: "รายการเบ็ดเตล็ด",
  settings: "ตั้งค่า",
};

const ACTION_LABELS: Record<string, string> = {
  view: "ดู",
  edit: "แก้ไข",
  view_cost_price: "เห็นราคาทุน",
  edit_cost_price: "แก้ราคาทุน",
  view_selling_price: "เห็นราคาขาย",
  set_selling_price: "ตั้งราคาขายรถ",
  edit_card: "แก้ item card รถ",
  view_pii: "เห็นข้อมูลส่วนบุคคลเต็ม",
  edit_schedule: "แก้ตารางค่างวด",
  send_reminder: "ส่งแจ้งเตือน",
  import: "นำเข้าสัญญาจาก Excel",
  late_fee: "ตั้งและยกเว้นค่าปรับ",
  approve_payment: "อนุมัติ/ปฏิเสธการชำระ",
  approve_cash: "อนุมัติเงินเข้าออกและยอดนับ",
  approve_own: "อนุมัติรายการที่ตัวเองบันทึกได้",
  approve: "อนุมัติรับรถเข้าสต็อก",
  purchase_invoice: "ทำใบกำกับภาษีซื้อ (เห็นราคาทุน)",
};

// ─── Name dialog ──────────────────────────────────────────────────────────────

type NameDialog = { mode: "add"; parent: Role | null } | { mode: "rename"; role: Role };

function nameDialogTitle(dialog: NameDialog): string {
  if (dialog.mode === "rename") return `แก้ชื่อ role "${dialog.role.name}"`;
  return dialog.parent ? `เพิ่ม sub-role ใต้ ${dialog.parent.name}` : "เพิ่ม role";
}

interface RoleNameFormProps {
  initial: string;
  /** Saves the name; what it throws is shown in the form */
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}

function RoleNameForm({ initial, onSubmit, onCancel }: RoleNameFormProps) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("กรุณาระบุชื่อ role");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(name.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="role-name" className="block text-sm font-medium text-gray-700 mb-1">
          ชื่อ role
        </label>
        <input
          id="role-name"
          type="text"
          autoFocus
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        />
      </div>
      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      <div className="flex gap-3 pt-2 border-t border-gray-100">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
        >
          ยกเลิก
        </button>
        <button
          type="submit"
          disabled={submitting}
          className="flex-1 px-5 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
        >
          {submitting ? "กำลังบันทึก…" : "บันทึก"}
        </button>
      </div>
    </form>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function RolesSettingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [roles, setRoles] = useState<Role[]>([]);
  const [meta, setMeta] = useState<PageMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRole, setSelectedRole] = useState<Role | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null);
  // Rights of the selected role; null until its own answer has arrived, so that
  // one role's ticks are never shown or saved under another
  const [matrix, setMatrix] = useState<Record<string, boolean> | null>(null);
  const [matrixError, setMatrixError] = useState<string | null>(null);
  const openRequest = useRef(0);
  const [saving, setSaving] = useState(false);

  const fetchRoles = useCallback(async () => {
    setLoading(true);
    try {
      const [rolesRes, metaRes] = await Promise.all([
        apiFetch<{ data: Role[] }>("/roles"),
        apiFetch<{ data: { pages: PageMeta[] } }>("/roles/meta"),
      ]);
      setRoles(rolesRes.data);
      setMeta(metaRes.data.pages);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "โหลดข้อมูล role ไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  async function openRole(role: Role) {
    const request = ++openRequest.current;
    setSelectedRole(role);
    setMatrix(null);
    setMatrixError(null);
    if (role.isSystem) return;
    try {
      const res = await apiFetch<{ data: Record<string, boolean> }>(
        `/roles/${role.id}/permissions`
      );
      if (request === openRequest.current) setMatrix(res.data);
    } catch (err) {
      if (request === openRequest.current) {
        setMatrixError(err instanceof Error ? err.message : "โหลดสิทธิ์ไม่สำเร็จ");
      }
    }
  }

  async function saveName(dialog: NameDialog, name: string) {
    if (dialog.mode === "rename") {
      const { role } = dialog;
      if (name !== role.name) {
        await apiFetch(`/roles/${role.id}`, { method: "PATCH", body: JSON.stringify({ name }) });
        toastSuccess("เปลี่ยนชื่อแล้ว");
        setSelectedRole((prev) => (prev?.id === role.id ? { ...prev, name } : prev));
        fetchRoles();
      }
    } else {
      await apiFetch("/roles", {
        method: "POST",
        body: JSON.stringify({ name, parent_id: dialog.parent?.id ?? null }),
      });
      toastSuccess(`สร้าง role "${name}" แล้ว`);
      fetchRoles();
    }
    setNameDialog(null);
  }

  async function handleDelete(role: Role) {
    const ok = await confirm({
      title: `ลบ role "${role.name}"?`,
      text: "ลบได้เฉพาะ role ที่ไม่มีผู้ใช้และไม่มี sub-role",
      confirmText: "ลบ",
      cancelText: "ยกเลิก",
      icon: "warning",
    });
    if (!ok) return;
    try {
      await apiFetch(`/roles/${role.id}`, { method: "DELETE" });
      toastSuccess("ลบ role แล้ว");
      if (selectedRole?.id === role.id) setSelectedRole(null);
      fetchRoles();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ลบไม่สำเร็จ");
    }
  }

  async function handleSaveMatrix() {
    if (!selectedRole || !matrix) return;
    // Every right on a page needs "view": without it the page doesn't open
    const unseen = meta.filter(
      ({ page, actions }) =>
        !matrix[`${page}.view`] && actions.some((action) => action !== "view" && matrix[`${page}.${action}`])
    );
    if (unseen.length > 0) {
      const names = unseen.map(({ page }) => PAGE_LABELS[page] ?? page).join(", ");
      const ok = await confirm({
        title: "มีหน้าที่ให้แก้ไขแต่ไม่ให้ดู",
        text: `${names} ผู้ใช้บทบาทนี้จะเปิดหน้าเหล่านี้ไม่ได้ ต้องการบันทึกแบบนี้หรือไม่`,
        confirmText: "บันทึกแบบนี้",
        cancelText: "กลับไปแก้",
        icon: "warning",
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      const entries = meta.flatMap((pm) =>
        pm.actions.map((action) => ({
          page: pm.page,
          action,
          allow: matrix[`${pm.page}.${action}`] ?? false,
        }))
      );
      await apiFetch(`/roles/${selectedRole.id}/permissions`, {
        method: "PUT",
        body: JSON.stringify({ entries }),
      });
      toastSuccess(`บันทึกสิทธิ์ของ "${selectedRole.name}" แล้ว`);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกสิทธิ์ไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  // Build tree ordering: roots first, then children indented
  function treeRows(): Array<{ role: Role; depth: number }> {
    const byParent = new Map<string | null, Role[]>();
    for (const r of roles) {
      const key = r.parentId ?? null;
      byParent.set(key, [...(byParent.get(key) ?? []), r]);
    }
    const rows: Array<{ role: Role; depth: number }> = [];
    function walk(parentId: string | null, depth: number) {
      for (const r of byParent.get(parentId) ?? []) {
        rows.push({ role: r, depth });
        walk(r.id, depth + 1);
      }
    }
    walk(null, 0);
    return rows;
  }

  const specialActions = new Set([
    "view_cost_price",
    "edit_cost_price",
    "view_selling_price",
    "set_selling_price",
    "edit_card",
    "view_pii",
    "edit_schedule",
    "import",
    "late_fee",
    "send_reminder",
    "approve_payment",
    "approve_cash",
    "approve_own",
    "approve",
    "purchase_invoice",
  ]);

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-8">
          {/* Header */}
          <div className="mb-6 flex items-center justify-between">
            <div>
              <div className="flex items-center gap-2 text-sm text-gray-500 mb-1">
                <a href="/settings" className="hover:text-primary-600 transition-colors">
                  ตั้งค่า
                </a>
                <span>/</span>
                <span className="text-gray-700 font-medium">Role และสิทธิ์</span>
              </div>
              <h1 className="text-2xl font-bold text-gray-900">Role และสิทธิ์การใช้งาน</h1>
              <p className="text-sm text-gray-500 mt-1">
                สร้าง role / sub-role (สืบทอดสิทธิ์จาก role แม่ ลึกสุด 3 ชั้น)
                และกำหนดสิทธิ์รายหน้าจอ
              </p>
            </div>
            {isAdmin && (
              <button
                onClick={() => setNameDialog({ mode: "add", parent: null })}
                className="px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 transition-colors"
              >
                + เพิ่ม Role
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Role tree */}
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden self-start">
              <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
                <h2 className="text-sm font-semibold text-gray-900">โครงสร้าง Role</h2>
              </div>
              {loading ? (
                <div className="px-5 py-6 text-sm text-gray-400">กำลังโหลด…</div>
              ) : (
                <ul className="divide-y divide-gray-50">
                  {treeRows().map(({ role, depth }) => (
                    <li
                      key={role.id}
                      className={`px-4 py-2.5 flex items-center gap-2 cursor-pointer hover:bg-gray-50 ${
                        selectedRole?.id === role.id ? "bg-primary-50" : ""
                      }`}
                      style={{ paddingLeft: `${16 + depth * 22}px` }}
                      onClick={() => openRole(role)}
                    >
                      <span className="text-gray-300 text-xs">{depth > 0 ? "└" : ""}</span>
                      <span className="flex-1 min-w-0">
                        <span className="text-sm font-medium text-gray-900">{role.name}</span>
                        {role.isSystem && (
                          <span className="ml-2 inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold bg-gray-900 text-white">
                            ระบบ
                          </span>
                        )}
                        <span className="block text-[11px] text-gray-400">
                          ผู้ใช้ {role._count.users} คน
                          {role._count.children > 0 ? ` · sub-role ${role._count.children}` : ""}
                        </span>
                      </span>
                      <span className="flex gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                        {isAdmin && depth < 2 && !role.isSystem && (
                          <button
                            onClick={() => setNameDialog({ mode: "add", parent: role })}
                            title="เพิ่ม sub-role"
                            className="text-xs text-primary-600 hover:underline"
                          >
                            +sub
                          </button>
                        )}
                        {isAdmin && !role.isSystem && (
                          <>
                            <button
                              onClick={() => setNameDialog({ mode: "rename", role })}
                              className="text-xs text-gray-500 hover:underline"
                            >
                              แก้ชื่อ
                            </button>
                            <button
                              onClick={() => handleDelete(role)}
                              className="text-xs text-red-500 hover:underline"
                            >
                              ลบ
                            </button>
                          </>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Permission matrix */}
            <div className="lg:col-span-2 bg-white rounded-xl border border-gray-200 overflow-hidden self-start">
              <div className="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-900">
                  {selectedRole ? `สิทธิ์ของ "${selectedRole.name}"` : "เลือก role เพื่อกำหนดสิทธิ์"}
                </h2>
                {isAdmin && selectedRole && !selectedRole.isSystem && (
                  <button
                    onClick={handleSaveMatrix}
                    disabled={saving || !matrix}
                    className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 transition-colors"
                  >
                    {saving ? "กำลังบันทึก…" : "บันทึกสิทธิ์"}
                  </button>
                )}
              </div>

              {!selectedRole ? (
                <div className="px-5 py-12 text-center text-sm text-gray-400">
                  คลิกเลือกบทบาทจากรายการ
                </div>
              ) : selectedRole.isSystem ? (
                <div className="px-5 py-12 text-center text-sm text-gray-500">
                  🔒 Role ระบบ (Admin) มีสิทธิ์ทุกอย่างเสมอ แก้ไขไม่ได้
                </div>
              ) : matrixError ? (
                <div className="px-5 py-12 text-center text-sm text-red-600">{matrixError}</div>
              ) : !matrix ? (
                <div className="px-5 py-12 text-center text-sm text-gray-400">กำลังโหลดสิทธิ์…</div>
              ) : (
                <div className="p-5 space-y-4">
                  <p className="text-[11px] text-gray-400">
                    ค่าเริ่มต้นของ sub-role สืบทอดจาก role แม่ — เมื่อบันทึกแล้วจะเป็นสิทธิ์ของ
                    role นี้เอง
                  </p>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-xs text-gray-400">
                          <th className="text-left py-2 font-medium">หน้าจอ</th>
                          <th className="text-center py-2 font-medium w-16">ดู</th>
                          <th className="text-center py-2 font-medium w-16">แก้ไข</th>
                          <th className="text-left py-2 font-medium">สิทธิ์พิเศษ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {meta.map((pm) => (
                          <tr key={pm.page}>
                            <td className="py-2.5 font-medium text-gray-800">
                              {PAGE_LABELS[pm.page] ?? pm.page}
                              {pm.page === "payments" && (
                                <span className="block min-w-[12rem] max-w-xs whitespace-normal text-[11px] font-normal text-gray-500">
                                  บทบาทรับชำระต้องมีสิทธิ์ &quot;ดูลูกค้า&quot; และ &quot;ดูสัญญา&quot; ด้วย
                                  จึงจะค้นหาในหน้ารับชำระได้
                                  ถ้าไม่ติ๊ก &quot;อนุมัติรายการที่ตัวเองบันทึกได้&quot;
                                  ผู้อื่นที่มีสิทธิ์ต้องเป็นผู้อนุมัติ รวมถึงเงินจากการขายเงินสด
                                </span>
                              )}
                            </td>
                            {["view", "edit"].map((action) => (
                              <td key={action} className="py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={matrix[`${pm.page}.${action}`] ?? false}
                                  onChange={(e) =>
                                    setMatrix((prev) => ({
                                      ...prev,
                                      [`${pm.page}.${action}`]: e.target.checked,
                                    }))
                                  }
                                  className="rounded border-gray-300"
                                />
                              </td>
                            ))}
                            <td className="py-2.5">
                              <div className="flex flex-wrap gap-3">
                                {pm.actions
                                  .filter((a) => specialActions.has(a))
                                  .map((action) => (
                                    <label
                                      key={action}
                                      className="inline-flex items-center gap-1.5 text-xs text-gray-600"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={matrix[`${pm.page}.${action}`] ?? false}
                                        onChange={(e) =>
                                          setMatrix((prev) => ({
                                            ...prev,
                                            [`${pm.page}.${action}`]: e.target.checked,
                                          }))
                                        }
                                        className="rounded border-gray-300"
                                      />
                                      {ACTION_LABELS[action] ?? action}
                                    </label>
                                  ))}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <FormModal
          open={nameDialog !== null}
          onClose={() => setNameDialog(null)}
          title={nameDialog ? nameDialogTitle(nameDialog) : ""}
          maxWidth="max-w-md"
        >
          {nameDialog && (
            <RoleNameForm
              initial={nameDialog.mode === "rename" ? nameDialog.role.name : ""}
              onSubmit={(name) => saveName(nameDialog, name)}
              onCancel={() => setNameDialog(null)}
            />
          )}
        </FormModal>
      </DashboardLayout>
    </PermissionGuard>
  );
}
