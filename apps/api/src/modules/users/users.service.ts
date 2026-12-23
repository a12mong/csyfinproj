import bcrypt from "bcryptjs";
import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import type {
  ListUsersQuery,
  CreateUserInput,
  UpdateUserInput,
  ResetPasswordInput,
} from "./users.schemas.js";
import { createDefaultPermissions } from "../permissions/permissions.service.js";

export interface UserDto {
  id: string;
  username: string | null;
  email: string;
  name: string;
  role: "admin" | "staff" | "viewer";
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function toUserDto(user: {
  id: string;
  username: string | null;
  email: string;
  name: string;
  role: string;
  active: boolean;
  roleId?: string | null;
  assignedRole?: { id: string; name: string } | null;
  createdAt: Date;
  updatedAt: Date;
}): UserDto & { roleId?: string | null; roleName?: string | null } {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    name: user.name,
    role: user.role as UserDto["role"],
    roleId: user.roleId ?? null,
    roleName: user.assignedRole?.name ?? null,
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

const withRole = { assignedRole: { select: { id: true, name: true } } } as const;

export async function listUsers(query: ListUsersQuery) {
  const skip = (query.page - 1) * query.limit;

  const where: Record<string, unknown> = {};

  if (query.role) {
    where["role"] = query.role;
  }

  if (query.role_id) {
    where["AND"] = [await hasRole(query.role_id)];
  }

  if (query.active !== undefined) {
    where["active"] = query.active === "true";
  }

  if (query.search) {
    where["OR"] = [
      { name: { contains: query.search } },
      { username: { contains: query.search } },
      { email: { contains: query.search } },
    ];
  }

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: query.limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      include: withRole,
    }),
    prisma.user.count({ where }),
  ]);

  return {
    data: users.map(toUserDto),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function getUserById(id: string) {
  const user = await prisma.user.findUnique({ where: { id }, include: withRole });
  if (!user) {
    throw httpError(404, "ไม่พบผู้ใช้");
  }
  return { data: toUserDto(user) };
}

/**
 * Resolve a Role row and the legacy enum value it maps to.
 * The enum stays in sync so requireRole("admin") keeps working.
 */
async function resolveRoleAssignment(roleId: string) {
  const role = await prisma.role.findUnique({ where: { id: roleId } });
  if (!role) {
    throw httpError(404, "ไม่พบ role ที่เลือก");
  }
  return { roleId: role.id, enumRole: role.isSystem ? ("admin" as const) : ("staff" as const) };
}

/**
 * Users shown under a role: those assigned to it, and those made before the role
 * tree (no assigned role) whose old role value has the same name.
 */
async function hasRole(roleId: string) {
  const role = await prisma.role.findUnique({ where: { id: roleId } });
  const legacy = role?.isSystem ? "admin" : (["staff", "viewer"] as const).find((r) => r === role?.name.toLowerCase());
  return { OR: [{ roleId }, ...(legacy ? [{ roleId: null, role: legacy }] : [])] };
}

export async function createUser(input: CreateUserInput) {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw httpError(409, "อีเมลนี้ถูกใช้แล้ว");
  }

  if (input.username) {
    const usernameTaken = await prisma.user.findUnique({ where: { username: input.username } });
    if (usernameTaken) {
      throw httpError(409, "ชื่อผู้ใช้นี้ถูกใช้แล้ว");
    }
  }

  const passwordHash = await bcrypt.hash(input.password, 12);

  const assignment = input.role_id ? await resolveRoleAssignment(input.role_id) : null;

  const user = await prisma.user.create({
    data: {
      username: input.username ?? null,
      email: input.email,
      passwordHash,
      name: input.name,
      role: assignment ? assignment.enumRole : input.role,
      ...(assignment && { roleId: assignment.roleId }),
    },
    include: withRole,
  });

  await createDefaultPermissions(user.id, user.role);

  return { data: toUserDto(user) };
}

export async function updateUser(
  id: string,
  input: UpdateUserInput,
  requesterId: string
) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) {
    throw httpError(404, "ไม่พบผู้ใช้");
  }

  // Prevent demoting the last admin
  if (input.role && input.role !== "admin" && user.role === "admin") {
    const adminCount = await prisma.user.count({
      where: { role: "admin", active: true },
    });
    if (adminCount <= 1) {
      throw httpError(422, "เปลี่ยน role ไม่ได้ เพราะเป็น Admin คนสุดท้ายที่ใช้งานอยู่");
    }
  }

  // The form sends the role along with every edit: one that stays the same changes nothing
  const assignment =
    input.role_id != null && input.role_id !== user.roleId ? await resolveRoleAssignment(input.role_id) : null;

  // Prevent removing the last admin via role-tree reassignment
  if (assignment && assignment.enumRole !== "admin" && user.role === "admin") {
    const adminCount = await prisma.user.count({
      where: { role: "admin", active: true },
    });
    if (adminCount <= 1) {
      throw httpError(422, "เปลี่ยน role ไม่ได้ เพราะเป็น Admin คนสุดท้ายที่ใช้งานอยู่");
    }
  }

  if (input.email !== undefined) {
    const emailTaken = await prisma.user.findFirst({ where: { email: input.email, id: { not: id } } });
    if (emailTaken) {
      throw httpError(409, "อีเมลนี้ถูกใช้แล้ว");
    }
  }

  if (input.username) {
    const usernameTaken = await prisma.user.findFirst({
      where: { username: input.username, id: { not: id } },
    });
    if (usernameTaken) {
      throw httpError(409, "ชื่อผู้ใช้นี้ถูกใช้แล้ว");
    }
  }

  const updated = await prisma.user.update({
    where: { id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.username !== undefined && { username: input.username }),
      ...(input.email !== undefined && { email: input.email }),
      ...(input.role !== undefined && !assignment && { role: input.role }),
      ...(assignment && { roleId: assignment.roleId, role: assignment.enumRole }),
      ...(input.role_id === null && { roleId: null }),
    },
    include: withRole,
  });

  return { data: toUserDto(updated) };
}

export async function deactivateUser(id: string, requesterId: string) {
  // Prevent self-deletion
  if (id === requesterId) {
    throw httpError(422, "ปิดใช้งานบัญชีของตัวเองไม่ได้");
  }

  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) {
    throw httpError(404, "ไม่พบผู้ใช้");
  }

  if (!user.active) {
    throw httpError(422, "ผู้ใช้นี้ถูกปิดใช้งานอยู่แล้ว");
  }

  // Prevent deactivating the last admin
  if (user.role === "admin") {
    const activeAdminCount = await prisma.user.count({
      where: { role: "admin", active: true },
    });
    if (activeAdminCount <= 1) {
      throw httpError(422, "ปิดใช้งานไม่ได้ เพราะเป็น Admin คนสุดท้ายที่ใช้งานอยู่");
    }
  }

  const updated = await prisma.user.update({
    where: { id },
    data: { active: false },
    include: withRole,
  });

  return { data: toUserDto(updated) };
}

export async function reactivateUser(id: string) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) {
    throw httpError(404, "ไม่พบผู้ใช้");
  }

  if (user.active) {
    throw httpError(422, "ผู้ใช้นี้ใช้งานอยู่แล้ว");
  }

  const updated = await prisma.user.update({
    where: { id },
    data: { active: true },
    include: withRole,
  });

  return { data: toUserDto(updated) };
}

export async function resetPassword(id: string, input: ResetPasswordInput) {
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) {
    throw httpError(404, "ไม่พบผู้ใช้");
  }

  const passwordHash = await bcrypt.hash(input.newPassword, 12);

  const updated = await prisma.user.update({
    where: { id },
    data: { passwordHash, tokenVersion: { increment: 1 } }, // ends the sessions already open
    include: withRole,
  });

  return { data: toUserDto(updated) };
}
