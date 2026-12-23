import { Router, type IRouter } from "express";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { parsePaging, sendError } from "../../lib/http-error.js";

export const auditRouter: IRouter = Router();

const PAGE_SIZE = 25;
const DAY_MS = 86_400_000;

const text = z.string().max(255).optional();
// A day in Thailand, as the moment it starts
const day = z
  .union([z.literal(""), z.string().date()])
  .transform((value) => (value ? new Date(`${value}T00:00:00+07:00`) : undefined))
  .optional();
const querySchema = z.object({ entity: text, user: text, date_from: day, date_to: day });

// GET /api/v1/audit-logs — admin only
// Filters: entity, user (email contains), date_from, date_to, page
auditRouter.get("/", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "ตัวกรองหรือวันที่ไม่ถูกต้อง", details: parsed.error.flatten() });
    return;
  }

  try {
    const { page, limit, skip } = parsePaging({ page: req.query["page"] }, PAGE_SIZE);
    const { entity, user, date_from: from, date_to: to } = parsed.data;
    const where = {
      ...(entity && { entity }),
      ...(user && { userName: { contains: user } }),
      ...((from || to) && {
        createdAt: { ...(from && { gte: from }), ...(to && { lt: new Date(to.getTime() + DAY_MS) }) },
      }),
    };
    const [data, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      }),
      prisma.auditLog.count({ where }),
    ]);
    res.json({ data, total, page, limit });
  } catch (err) {
    sendError(res, err);
  }
});
