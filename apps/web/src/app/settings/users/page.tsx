"use client";

import { useEffect, useState, useCallback, FormEvent } from "react";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import PermissionGuard from "@/components/PermissionGuard";
import Select from "@/components/Select";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { toastSuccess, alertError, confirm } from "@/lib/swal";
import { newPasswordError } from "../password/rules";
import { Badge, Button, EmptyRow, filterClass, HeadRow, Input, Label, LoadingRows, Notice, PageHeader, Pager, Th, type Tone } from "@/components/ui";

// ─── Types ────────────────────────────────────────────────────────────────────

interface UserDto {
  id: string;
  username?: string | null;
  email: string;
  name: string;
  role: "admin" | "staff" | "viewer";
  roleId?: string | null;
  roleName?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ListResponse {
  data: UserDto[];
  total: number;
  page: number;
  limit: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const PAGE_SIZE = 20;

const ACTIVE_OPTIONS = [
  { value: "", label: "ทุกสถานะ" },
  { value: "true", label: "ใช้งานอยู่" },
  { value: "false", label: "ปิดใช้งาน" },
];

const ROLE_TONES: Record<string, Tone> = {
  admin: "purple",
  staff: "blue",
  viewer: "gray",
};

/** Users made before the role tree have no assigned role, only the old value */
const roleLabel = (u: UserDto) => u.roleName ?? u.role;

// ─── Create User Form ─────────────────────────────────────────────────────────

interface CreateUserFormProps {
  roles: RoleOption[];
  onSuccess: (user: UserDto) => void;
  onCancel: () => void;
}

interface RoleOption {
  id: string;
  name: string;
  parentId: string | null;
  isSystem: boolean;
}

function useRoleOptions() {
  const [roles, setRoles] = useState<RoleOption[]>([]);
  useEffect(() => {
    apiFetch<{ data: RoleOption[] }>("/roles")
      .then((res) => setRoles(res.data))
      .catch(() => setRoles([]));
  }, []);
  return roles;
}

function CreateUserForm({ roles, onSuccess, onCancel }: CreateUserFormProps) {
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [roleId, setRoleId] = useState("");
  useEffect(() => {
    if (!roleId && roles.length > 0) {
      const staff = roles.find((r) => r.name === "Staff") ?? roles.find((r) => !r.isSystem);
      setRoleId((staff ?? roles[0]!).id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roles]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ data: UserDto }>("/users", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          ...(username.trim() && { username: username.trim() }),
          email: email.trim(),
          password,
          role_id: roleId,
        }),
      });
      toastSuccess("เพิ่มผู้ใช้แล้ว");
      onSuccess(res.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "เพิ่มผู้ใช้ไม่สำเร็จ";
      setError(msg);
      alertError(msg);
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <Label required>ชื่อ-นามสกุล</Label>
        <Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="ชื่อที่แสดงในระบบ" />
      </div>

      <div>
        <Label>ชื่อผู้ใช้ (Username)</Label>
        <Input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="a-z 0-9 . _ - อย่างน้อย 3 ตัวอักษร"
          pattern="[a-zA-Z0-9._\-]{3,100}"
        />
        <p className="mt-1 text-[11px] text-gray-400">
          ใช้เข้าสู่ระบบแทนอีเมลได้ (เว้นว่างได้ — เข้าสู่ระบบด้วยอีเมล)
        </p>
      </div>

      <div>
        <Label required>อีเมล</Label>
        <Input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="user@example.com" />
      </div>

      <div>
        <Label required>รหัสผ่าน</Label>
        <Input
          required
          type="password"
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="อย่างน้อย 8 ตัวอักษร"
        />
      </div>

      <div>
        <Label required>Role</Label>
        <Select aria-label="Role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
              {r.isSystem ? " (ระบบ)" : ""}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-[11px] text-gray-400">
          จัดการสิทธิ์ของแต่ละ role ได้ที่ ตั้งค่า → Role และสิทธิ์
        </p>
      </div>

      {error && (
        <Notice tone="error">{error}</Notice>
      )}

      <div className="flex gap-3 pt-2 border-t border-gray-100">
        <Button onClick={onCancel}>ยกเลิก</Button>
        <Button type="submit" disabled={submitting} variant="primary" size="lg" className="flex-1">
          {submitting ? "กำลังบันทึก…" : "เพิ่มผู้ใช้"}
        </Button>
      </div>
    </form>
  );
}

// ─── Edit User Form ───────────────────────────────────────────────────────────

interface EditUserFormProps {
  user: UserDto;
  roles: RoleOption[];
  isSelf: boolean;
  onSuccess: (user: UserDto) => void;
  onCancel: () => void;
}

function EditUserForm({ user, roles, isSelf, onSuccess, onCancel }: EditUserFormProps) {
  // Profile state
  const [name, setName] = useState(user.name);
  const [username, setUsername] = useState(user.username ?? "");
  const [email, setEmail] = useState(user.email);
  const [roleId, setRoleId] = useState(user.roleId ?? "");
  const [profileSubmitting, setProfileSubmitting] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  async function handleProfileSubmit(e: FormEvent) {
    e.preventDefault();
    setProfileError(null);
    setProfileSubmitting(true);
    try {
      const res = await apiFetch<{ data: UserDto }>(`/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim(),
          username: username.trim() || null,
          email: email.trim(),
          // Sent only when changed: a save must not move anyone to another role
          ...(roleId !== (user.roleId ?? "") && { role_id: roleId }),
        }),
      });
      toastSuccess("บันทึกแล้ว");
      onSuccess(res.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "บันทึกไม่สำเร็จ";
      setProfileError(msg);
      alertError(msg);
      setProfileSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleProfileSubmit} className="space-y-4">
        <div>
          <Label required>ชื่อ-นามสกุล</Label>
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </div>

        <div>
          <Label>ชื่อผู้ใช้ (Username)</Label>
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="a-z 0-9 . _ - อย่างน้อย 3 ตัวอักษร"
            pattern="[a-zA-Z0-9._\-]{3,100}"
          />
          <p className="mt-1 text-[11px] text-gray-400">
            ใช้เข้าสู่ระบบแทนอีเมลได้ (เว้นว่าง = เข้าสู่ระบบด้วยอีเมลเท่านั้น)
          </p>
        </div>

        <div>
          <Label required>อีเมล</Label>
          <Input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>

        <div>
          <Label required>Role</Label>
          <Select aria-label="Role" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            {!user.roleId && <option value="">{user.role} (ยังไม่ได้กำหนด role)</option>}
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.isSystem ? " (ระบบ)" : ""}
              </option>
            ))}
          </Select>
          <p className="mt-1 text-[11px] text-gray-400">
            สิทธิ์ทั้งหมดกำหนดผ่าน role — จัดการได้ที่ ตั้งค่า → Role และสิทธิ์
          </p>
        </div>

        {profileError && (
          <Notice tone="error">{profileError}</Notice>
        )}

        <div className="flex gap-3 pt-2 border-t border-gray-100">
          <Button onClick={onCancel}>ยกเลิก</Button>
          <Button type="submit" disabled={profileSubmitting} variant="primary" size="lg" className="flex-1">
            {profileSubmitting ? "กำลังบันทึก…" : "บันทึก"}
          </Button>
        </div>
      </form>

      <ResetPassword user={user} isSelf={isSelf} />
    </div>
  );
}

// ─── Reset Password ───────────────────────────────────────────────────────────

function ResetPassword({ user, isSelf }: { user: UserDto; isSelf: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const invalid = newPasswordError(password, repeat);
    setError(invalid);
    if (invalid) return;
    setSubmitting(true);
    try {
      await apiFetch(`/users/${user.id}/reset-password`, {
        method: "PATCH",
        body: JSON.stringify({ newPassword: password }),
      });
      setOpen(false);
      setPassword("");
      setRepeat("");
      toastSuccess(`รีเซ็ตรหัสผ่านของ ${user.name} แล้ว`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "รีเซ็ตรหัสผ่านไม่สำเร็จ");
    } finally {
      setSubmitting(false);
    }
  }

  if (isSelf) {
    return (
      <p className="text-sm text-gray-600 border-t border-gray-100 pt-4">
        รหัสผ่านของคุณเอง เปลี่ยนได้ที่{" "}
        <Link href="/settings/password" className="text-primary-600 hover:underline">เปลี่ยนรหัสผ่าน</Link>
      </p>
    );
  }

  return (
    <div className="border-t border-gray-100 pt-4">
      {!open ? (
        <Button onClick={() => setOpen(true)}>รีเซ็ตรหัสผ่าน</Button>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          <p className="text-sm text-gray-600">
            ตั้งรหัสผ่านใหม่ให้ {user.name} แล้วแจ้งผู้ใช้ ทุกเครื่องที่เข้าสู่ระบบด้วยบัญชีนี้อยู่จะต้องเข้าสู่ระบบใหม่
          </p>
          {[
            { id: "reset-password", label: "รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)", value: password, set: setPassword },
            { id: "reset-repeat", label: "รหัสผ่านใหม่อีกครั้ง", value: repeat, set: setRepeat },
          ].map(({ id, label, value, set }) => (
            <div key={id}>
              <Label htmlFor={id}>{label}</Label>
              <Input
                id={id}
                type="password"
                required
                autoComplete="new-password"
                value={value}
                onChange={(e) => set(e.target.value)}
              />
            </div>
          ))}
          {error && (
            <Notice tone="error">{error}</Notice>
          )}
          <Button type="submit" disabled={submitting} variant="danger">
            {submitting ? "กำลังบันทึก…" : "ยืนยันรีเซ็ตรหัสผ่าน"}
          </Button>
        </form>
      )}
    </div>
  );
}

// ─── Users Page ───────────────────────────────────────────────────────────────

export default function UsersPage() {
  const { user: currentUser, isLoading: authLoading } = useAuth();
  const isAdmin = currentUser?.role === "admin";
  const roles = useRoleOptions();

  const [users, setUsers] = useState<UserDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [activeFilter, setActiveFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingUser, setEditingUser] = useState<UserDto | null>(null);

  const fetchUsers = useCallback(
    async (
      currentPage: number,
      searchVal: string,
      role: string,
      active: string
    ) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ page: String(currentPage), limit: String(PAGE_SIZE) });
        if (searchVal) params.set("search", searchVal);
        if (role) params.set("role_id", role);
        if (active) params.set("active", active);
        const res = await apiFetch<ListResponse>(`/users?${params}`);
        setUsers(res.data);
        setTotal(res.total);
      } catch (err) {
        setError(err instanceof Error ? err.message : "โหลดรายชื่อผู้ใช้ไม่สำเร็จ");
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (authLoading || !currentUser) return;
    fetchUsers(page, search, roleFilter, activeFilter);
  }, [page, search, roleFilter, activeFilter, fetchUsers, authLoading, currentUser]);

  async function handleDeactivate(u: UserDto) {
    const ok = await confirm({
      title: `ปิดใช้งาน ${u.name}?`,
      text: "ผู้ใช้นี้จะเข้าสู่ระบบไม่ได้",
      confirmText: "ปิดใช้งาน",
      cancelText: "ยกเลิก",
      icon: "warning",
    });
    if (!ok) return;
    try {
      await apiFetch(`/users/${u.id}`, { method: "DELETE" });
      toastSuccess(`ปิดใช้งาน ${u.name} แล้ว`);
      setUsers((prev) =>
        prev.map((x) => (x.id === u.id ? { ...x, active: false } : x))
      );
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ปิดใช้งานไม่สำเร็จ");
    }
  }

  async function handleReactivate(u: UserDto) {
    const ok = await confirm({
      title: `เปิดใช้งาน ${u.name}?`,
      text: "ผู้ใช้นี้จะเข้าสู่ระบบได้อีกครั้ง",
      confirmText: "เปิดใช้งาน",
      cancelText: "ยกเลิก",
      icon: "question",
    });
    if (!ok) return;
    try {
      await apiFetch(`/users/${u.id}/reactivate`, { method: "PATCH" });
      toastSuccess(`เปิดใช้งาน ${u.name} แล้ว`);
      setUsers((prev) =>
        prev.map((x) => (x.id === u.id ? { ...x, active: true } : x))
      );
    } catch (err) {
      alertError(err instanceof Error ? err.message : "เปิดใช้งานไม่สำเร็จ");
    }
  }

  function handleCreateSuccess(newUser: UserDto) {
    setShowCreateModal(false);
    setUsers((prev) => [newUser, ...prev]);
    setTotal((t) => t + 1);
  }

  function handleEditSuccess(updated: UserDto) {
    setEditingUser(null);
    setUsers((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  }

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-8">
          {/* Header */}
          <PageHeader title="ผู้ใช้งาน" note={`ทั้งหมด ${total} คน`} trail={[{ href: "/settings", label: "ตั้งค่า" }]}>
            {isAdmin && (
              <Button onClick={() => setShowCreateModal(true)} variant="primary">
                <span>+</span> เพิ่มผู้ใช้
              </Button>
            )}
          </PageHeader>

          {/* Filters */}
          <div className="flex flex-wrap gap-3 mb-6">
            <Input
              placeholder="ค้นหาชื่อ ชื่อผู้ใช้ หรืออีเมล…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="!w-60"
            />
            <Select
              aria-label="Role"
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className={filterClass}
            >
              <option value="">ทุก role</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="สถานะ"
              value={activeFilter}
              onChange={(e) => {
                setActiveFilter(e.target.value);
                setPage(1);
              }}
              className={filterClass}
            >
              {ACTIVE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>

          {error && (
            <Notice tone="error" className="mb-4">{error}</Notice>
          )}

          {/* Table */}
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <HeadRow>
                    <Th>ชื่อ</Th>
                    <Th>ชื่อผู้ใช้</Th>
                    <Th>อีเมล</Th>
                    <Th>Role</Th>
                    <Th>สถานะ</Th>
                    <Th>วันที่เพิ่ม</Th>
                    <Th />
                  </HeadRow>
                </thead>
                <tbody>
                  {loading ? (
                    <LoadingRows columns={7} rows={5} />
                  ) : users.length === 0 ? (
                    <EmptyRow columns={7}>ไม่พบผู้ใช้</EmptyRow>
                  ) : (
                    users.map((u) => (
                      <tr
                        key={u.id}
                        className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                      >
                        <td className="px-5 py-3 font-medium text-gray-900">
                          {u.name}
                          {currentUser && u.id === currentUser.id && (
                            <span className="ml-2 text-xs text-gray-400">(คุณ)</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-gray-600 font-mono text-xs">
                          {u.username ?? "—"}
                        </td>
                        <td className="px-5 py-3 text-gray-600">{u.email}</td>
                        <td className="px-5 py-3">
                          <Badge tone={ROLE_TONES[u.role] ?? "gray"}>{roleLabel(u)}</Badge>
                        </td>
                        <td className="px-5 py-3">
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                u.active ? "bg-green-500" : "bg-gray-400"
                              }`}
                            />
                            <span className={u.active ? "text-green-700" : "text-gray-500"}>
                              {u.active ? "ใช้งานอยู่" : "ปิดใช้งาน"}
                            </span>
                          </span>
                        </td>
                        <td className="px-5 py-3 text-gray-500 text-xs">
                          {formatDate(u.createdAt)}
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex items-center justify-end gap-3">
                            <Button onClick={() => setEditingUser(u)} variant="link" size="sm">แก้ไข</Button>
                            {currentUser && u.id !== currentUser.id && (
                              <>
                                {u.active ? (
                                  <Button onClick={() => handleDeactivate(u)} variant="dangerLink" size="sm">ปิดใช้งาน</Button>
                                ) : (
                                  <Button onClick={() => handleReactivate(u)} variant="successLink" size="sm">เปิดใช้งาน</Button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <Pager inCard page={page} pageSize={PAGE_SIZE} total={total} disabled={loading} onChange={setPage} />
          </div>
        </div>

        {/* Create User Modal */}
        <FormModal
          open={showCreateModal}
          onClose={() => setShowCreateModal(false)}
          title="เพิ่มผู้ใช้"
        >
          <CreateUserForm
            roles={roles}
            onSuccess={handleCreateSuccess}
            onCancel={() => setShowCreateModal(false)}
          />
        </FormModal>

        {/* Edit User Modal */}
        <FormModal
          open={!!editingUser}
          onClose={() => setEditingUser(null)}
          title="แก้ไขผู้ใช้"
        >
          {editingUser && (
            <EditUserForm
              user={editingUser}
              roles={roles}
              isSelf={editingUser.id === currentUser?.id}
              onSuccess={handleEditSuccess}
              onCancel={() => setEditingUser(null)}
            />
          )}
        </FormModal>
      </DashboardLayout>
    </PermissionGuard>
  );
}
