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

const ROLE_STYLES: Record<string, string> = {
  admin: "bg-purple-50 text-purple-700",
  staff: "bg-blue-50 text-blue-700",
  viewer: "bg-gray-100 text-gray-600",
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
        <label className="block text-sm font-medium text-gray-700 mb-1">
          ชื่อ-นามสกุล <span className="text-red-500">*</span>
        </label>
        <input
          required
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="ชื่อที่แสดงในระบบ"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          ชื่อผู้ใช้ (Username)
        </label>
        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="a-z 0-9 . _ - อย่างน้อย 3 ตัวอักษร"
          pattern="[a-zA-Z0-9._\-]{3,100}"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        />
        <p className="mt-1 text-[11px] text-gray-400">
          ใช้เข้าสู่ระบบแทนอีเมลได้ (เว้นว่างได้ — เข้าสู่ระบบด้วยอีเมล)
        </p>
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          อีเมล <span className="text-red-500">*</span>
        </label>
        <input
          required
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="user@example.com"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          รหัสผ่าน <span className="text-red-500">*</span>
        </label>
        <input
          required
          type="password"
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="อย่างน้อย 8 ตัวอักษร"
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">
          Role <span className="text-red-500">*</span>
        </label>
        <Select
          aria-label="Role"
          value={roleId}
          onChange={(e) => setRoleId(e.target.value)}
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        >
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
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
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
          {submitting ? "กำลังบันทึก…" : "เพิ่มผู้ใช้"}
        </button>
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
          <label className="block text-sm font-medium text-gray-700 mb-1">
            ชื่อ-นามสกุล <span className="text-red-500">*</span>
          </label>
          <input
            required
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            ชื่อผู้ใช้ (Username)
          </label>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="a-z 0-9 . _ - อย่างน้อย 3 ตัวอักษร"
            pattern="[a-zA-Z0-9._\-]{3,100}"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          <p className="mt-1 text-[11px] text-gray-400">
            ใช้เข้าสู่ระบบแทนอีเมลได้ (เว้นว่าง = เข้าสู่ระบบด้วยอีเมลเท่านั้น)
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            อีเมล <span className="text-red-500">*</span>
          </label>
          <input
            required
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Role <span className="text-red-500">*</span>
          </label>
          <Select
            aria-label="Role"
            value={roleId}
            onChange={(e) => setRoleId(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          >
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
          <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {profileError}
          </div>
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
            disabled={profileSubmitting}
            className="flex-1 px-5 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
          >
            {profileSubmitting ? "กำลังบันทึก…" : "บันทึก"}
          </button>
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
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
        >
          รีเซ็ตรหัสผ่าน
        </button>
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
              <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
              <input
                id={id}
                type="password"
                required
                autoComplete="new-password"
                value={value}
                onChange={(e) => set(e.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
            </div>
          ))}
          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
          >
            {submitting ? "กำลังบันทึก…" : "ยืนยันรีเซ็ตรหัสผ่าน"}
          </button>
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

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-8">
          {/* Header */}
          <div className="flex items-center justify-between mb-6">
            <div>
              <div className="flex items-center gap-2 text-sm text-gray-500 mb-1">
                <a href="/settings" className="hover:text-primary-600 transition-colors">
                  ตั้งค่า
                </a>
                <span>/</span>
                <span className="text-gray-700 font-medium">ผู้ใช้งาน</span>
              </div>
              <h1 className="text-2xl font-bold text-gray-900">ผู้ใช้งาน</h1>
              <p className="text-sm text-gray-500 mt-1">
                ทั้งหมด {total} คน
              </p>
            </div>
            {isAdmin && (
              <button
                onClick={() => setShowCreateModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 transition-colors"
              >
                <span>+</span> เพิ่มผู้ใช้
              </button>
            )}
          </div>

          {/* Filters */}
          <div className="flex flex-wrap gap-3 mb-6">
            <input
              type="text"
              placeholder="ค้นหาชื่อ ชื่อผู้ใช้ หรืออีเมล…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 w-60"
            />
            <Select
              aria-label="Role"
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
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
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            >
              {ACTIVE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {/* Table */}
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50">
                    <th className="text-left px-5 py-3 font-medium text-gray-500">ชื่อ</th>
                    <th className="text-left px-5 py-3 font-medium text-gray-500">ชื่อผู้ใช้</th>
                    <th className="text-left px-5 py-3 font-medium text-gray-500">อีเมล</th>
                    <th className="text-left px-5 py-3 font-medium text-gray-500">Role</th>
                    <th className="text-left px-5 py-3 font-medium text-gray-500">สถานะ</th>
                    <th className="text-left px-5 py-3 font-medium text-gray-500">วันที่เพิ่ม</th>
                    <th className="px-5 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    Array.from({ length: 5 }).map((_, i) => (
                      <tr key={i} className="border-b border-gray-50">
                        {Array.from({ length: 7 }).map((__, j) => (
                          <td key={j} className="px-5 py-3">
                            <div className="h-4 bg-gray-100 rounded animate-pulse" />
                          </td>
                        ))}
                      </tr>
                    ))
                  ) : users.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-5 py-12 text-center text-sm text-gray-400"
                      >
                        ไม่พบผู้ใช้
                      </td>
                    </tr>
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
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                              ROLE_STYLES[u.role] ?? "bg-gray-100 text-gray-600"
                            }`}
                          >
                            {roleLabel(u)}
                          </span>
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
                            <button
                              onClick={() => setEditingUser(u)}
                              className="text-xs font-medium text-primary-600 hover:text-primary-700 transition-colors"
                            >
                              แก้ไข
                            </button>
                            {currentUser && u.id !== currentUser.id && (
                              <>
                                {u.active ? (
                                  <button
                                    onClick={() => handleDeactivate(u)}
                                    className="text-xs font-medium text-red-600 hover:text-red-700 transition-colors"
                                  >
                                    ปิดใช้งาน
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => handleReactivate(u)}
                                    className="text-xs font-medium text-green-600 hover:text-green-700 transition-colors"
                                  >
                                    เปิดใช้งาน
                                  </button>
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
            {!loading && totalPages > 1 && (
              <div className="flex items-center justify-between px-5 py-3 border-t border-gray-100 bg-gray-50">
                <span className="text-xs text-gray-500">
                  หน้า {page} / {totalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    disabled={page <= 1}
                    onClick={() => setPage((p) => p - 1)}
                    className="px-3 py-1.5 text-xs rounded-md border border-gray-300 text-gray-600 disabled:opacity-40 hover:bg-white transition-colors"
                  >
                    ก่อนหน้า
                  </button>
                  <button
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="px-3 py-1.5 text-xs rounded-md border border-gray-300 text-gray-600 disabled:opacity-40 hover:bg-white transition-colors"
                  >
                    ถัดไป
                  </button>
                </div>
              </div>
            )}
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
