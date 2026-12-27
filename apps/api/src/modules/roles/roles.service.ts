import { httpError } from "../../lib/http-error.js";
import { MAX_TREE_DEPTH, allPermissionKeys, getEffectivePermissions, invalidatePermissionCache } from "../../lib/permissions.js";
import { prisma } from "../../lib/prisma.js";
import type { PermissionPage } from "@prisma/client";

async function roleDepth(roleId: string): Promise<number> {
  let depth = 1;
  let currentId: string | null = roleId;
  while (currentId && depth <= MAX_TREE_DEPTH + 1) {
    const role: { parentId: string | null } | null = await prisma.role.findUnique({
      where: { id: currentId },
      select: { parentId: true },
    });
    if (!role?.parentId) break;
    depth++;
    currentId = role.parentId;
  }
  return depth;
}

export async function listRoles() {
  const roles = await prisma.role.findMany({
    orderBy: [{ createdAt: "asc" }],
    include: { _count: { select: { users: true, children: true } } },
  });
  return roles;
}

export async function createRole(input: { name: string; parent_id?: string | null }) {
  const name = input.name.trim();
  if (!name) {
    throw Object.assign(new Error("กรุณาระบุชื่อ role"), { statusCode: 400 });
  }

  if (input.parent_id) {
    const parent = await prisma.role.findUnique({ where: { id: input.parent_id } });
    if (!parent) {
      throw Object.assign(new Error("ไม่พบ role แม่"), { statusCode: 404 });
    }
    // Everything under a system role has every right, whatever is ticked for it
    if (parent.isSystem) throw httpError(400, `สร้างบทบาทย่อยใต้ ${parent.name} ไม่ได้`);
    const parentDepth = await roleDepth(parent.id);
    if (parentDepth >= MAX_TREE_DEPTH) {
      throw Object.assign(
        new Error(`role tree ลึกได้สูงสุด ${MAX_TREE_DEPTH} ชั้น`),
        { statusCode: 422 }
      );
    }
  }

  try {
    const role = await prisma.role.create({
      data: { name, parentId: input.parent_id ?? null },
    });
    return role;
  } catch (err) {
    throw nameTaken(err, name);
  }
}

/** The error to throw when saving a role fails: a name already in use gets its own message. */
function nameTaken(err: unknown, name: string): unknown {
  return (err as { code?: string }).code === "P2002" ? httpError(409, `มี role ชื่อ "${name}" อยู่แล้ว`) : err;
}

export async function updateRole(id: string, input: { name?: string }) {
  const role = await prisma.role.findUnique({ where: { id } });
  if (!role) throw Object.assign(new Error("ไม่พบ role"), { statusCode: 404 });
  if (role.isSystem) {
    throw Object.assign(new Error("แก้ไข role ระบบไม่ได้"), { statusCode: 422 });
  }
  const name = input.name?.trim();
  const updated = await prisma.role
    .update({ where: { id }, data: { ...(name && { name }) } })
    .catch((err: unknown) => {
      throw nameTaken(err, name ?? "");
    });
  invalidatePermissionCache();
  return updated;
}

export async function deleteRole(id: string) {
  const role = await prisma.role.findUnique({
    where: { id },
    include: { _count: { select: { users: true, children: true } } },
  });
  if (!role) throw Object.assign(new Error("ไม่พบ role"), { statusCode: 404 });
  if (role.isSystem) {
    throw Object.assign(new Error("ลบ role ระบบไม่ได้"), { statusCode: 422 });
  }
  if (role._count.users > 0) {
    throw Object.assign(
      new Error(`ลบไม่ได้ — มีผู้ใช้ ${role._count.users} คนอยู่ใน role นี้`),
      { statusCode: 422 }
    );
  }
  if (role._count.children > 0) {
    throw Object.assign(
      new Error(`ลบไม่ได้ — มี sub-role ${role._count.children} ตัวอยู่ใต้ role นี้`),
      { statusCode: 422 }
    );
  }
  await prisma.role.delete({ where: { id } });
  invalidatePermissionCache();
  return { success: true };
}

/**
 * Replace the full explicit permission matrix of a role.
 * The editor loads effective (inherited) values and saves the whole matrix,
 * so a saved role no longer changes when its parent changes.
 */
export async function setRolePermissions(
  roleId: string,
  entries: Array<{ page: PermissionPage; action: string; allow: boolean }>
) {
  const role = await prisma.role.findUnique({ where: { id: roleId } });
  if (!role) throw Object.assign(new Error("ไม่พบ role"), { statusCode: 404 });
  if (role.isSystem) {
    throw Object.assign(new Error("role ระบบมีสิทธิ์ทุกอย่างเสมอ แก้ไขไม่ได้"), {
      statusCode: 422,
    });
  }

  const validKeys = new Set(allPermissionKeys());
  for (const e of entries) {
    if (!validKeys.has(`${e.page}.${e.action}`)) {
      throw Object.assign(new Error(`สิทธิ์ไม่ถูกต้อง: ${e.page}.${e.action}`), {
        statusCode: 400,
      });
    }
  }

  await prisma.$transaction([
    prisma.rolePermission.deleteMany({ where: { roleId } }),
    prisma.rolePermission.createMany({
      data: entries.map((e) => ({ roleId, page: e.page, action: e.action, allow: e.allow })),
    }),
  ]);
  invalidatePermissionCache();
  return getEffectivePermissions(roleId);
}
