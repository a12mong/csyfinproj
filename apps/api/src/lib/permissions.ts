import type { PermissionPage } from "@prisma/client";
import { prisma } from "./prisma.js";

// What each role may do. The routes ask through middleware/auth.ts; roles and
// their rights are changed in modules/roles.

export const PAGES: PermissionPage[] = [
  "dashboard",
  "inventory",
  "receiving",
  "sales",
  "customers",
  "contracts",
  "finance",
  "payments",
  "cash_drawer",
  "settings",
];

// Base actions apply to every page; special actions only where listed
export const BASE_ACTIONS = ["view", "edit"] as const;
export const SPECIAL_ACTIONS: Partial<Record<PermissionPage, string[]>> = {
  // edit_card: the item cards of motorcycles. set_selling_price: of a motorcycle, the owner's
  inventory: ["view_cost_price", "edit_cost_price", "view_selling_price", "set_selling_price", "edit_card"],
  receiving: ["approve", "purchase_invoice"],
  customers: ["view_pii"],
  contracts: ["edit_schedule", "import", "late_fee"],
  // adjust_invoice: change the amounts of sales tax invoices, and the categories they are booked under
  finance: ["send_reminder", "adjust_invoice"],
  // approve_own: also what the user recorded or counted; without it someone else must approve
  payments: ["approve_payment", "approve_own"],
  cash_drawer: ["approve_cash", "approve_own"],
};

export const MAX_TREE_DEPTH = 3;

export function actionsForPage(page: PermissionPage): string[] {
  return [...BASE_ACTIONS, ...(SPECIAL_ACTIONS[page] ?? [])];
}

/** All valid page.action pairs, e.g. "inventory.view_cost_price" */
export function allPermissionKeys(): string[] {
  return PAGES.flatMap((p) => actionsForPage(p).map((a) => `${p}.${a}`));
}

// ─── Effective permission resolution (with tiny TTL cache) ────────────────────

type PermMap = Record<string, boolean>;

const cache = new Map<string, { perms: PermMap; at: number }>();
const CACHE_TTL_MS = 30_000;

export function invalidatePermissionCache() {
  cache.clear();
}

/**
 * Walk the role chain root→leaf; child rows override parent rows.
 * System roles (admin) get every permission.
 */
export async function getEffectivePermissions(roleId: string): Promise<PermMap> {
  const cached = cache.get(roleId);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.perms;

  // Build ancestor chain (leaf → root), bounded by MAX_TREE_DEPTH
  const chain: Array<{ id: string; isSystem: boolean }> = [];
  let currentId: string | null = roleId;
  for (let i = 0; i < MAX_TREE_DEPTH && currentId; i++) {
    const role: { id: string; isSystem: boolean; parentId: string | null } | null =
      await prisma.role.findUnique({
        where: { id: currentId },
        select: { id: true, isSystem: true, parentId: true },
      });
    if (!role) break;
    chain.push({ id: role.id, isSystem: role.isSystem });
    currentId = role.parentId;
  }

  const perms: PermMap = {};

  if (chain.some((r) => r.isSystem)) {
    for (const key of allPermissionKeys()) perms[key] = true;
  } else {
    const roleIds = chain.map((r) => r.id);
    const rows = await prisma.rolePermission.findMany({
      where: { roleId: { in: roleIds } },
    });
    // Apply root first, leaf last so the leaf overrides
    for (const id of [...roleIds].reverse()) {
      for (const row of rows.filter((r) => r.roleId === id)) {
        perms[`${row.page}.${row.action}`] = row.allow;
      }
    }
  }

  cache.set(roleId, { perms, at: Date.now() });
  return perms;
}

/** Legacy-enum fallback for users not yet assigned a Role row. */
export function legacyEnumPermissions(role: "admin" | "staff" | "viewer"): PermMap {
  const perms: PermMap = {};
  if (role === "admin") {
    for (const key of allPermissionKeys()) perms[key] = true;
    return perms;
  }
  for (const page of PAGES) {
    perms[`${page}.view`] = true;
    perms[`${page}.edit`] = role === "staff" && page !== "settings";
  }
  if (role === "staff") {
    perms["inventory.view_selling_price"] = true;
    perms["finance.send_reminder"] = true;
    perms["payments.approve_payment"] = true;
  } else {
    perms["inventory.view_selling_price"] = true;
  }
  return perms;
}
