import { Router, type IRouter } from "express";
import {
  listUsersQuerySchema,
  createUserSchema,
  updateUserSchema,
  resetPasswordSchema,
} from "./users.schemas.js";
import {
  listUsers,
  getUserById,
  createUser,
  updateUser,
  deactivateUser,
  reactivateUser,
  resetPassword,
} from "./users.service.js";
import { passwordFormError } from "../auth/auth.schemas.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";

export const usersRouter: IRouter = Router();

// All user management endpoints are admin-only
usersRouter.use(requireAuth, requireRole("admin"));

// GET /api/v1/users
usersRouter.get("/", async (req, res) => {
  const parsed = listUsersQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listUsers(parsed.data);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/users/:id
usersRouter.get("/:id", async (req, res) => {
  try {
    const result = await getUserById(req.params["id"] as string);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/users
usersRouter.post("/", async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await createUser(parsed.data);
    res.status(201).json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /api/v1/users/:id
usersRouter.patch("/:id", async (req, res) => {
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await updateUser(
      req.params["id"] as string,
      parsed.data,
      req.user!.sub
    );
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// DELETE /api/v1/users/:id  (soft delete — sets active=false)
usersRouter.delete("/:id", async (req, res) => {
  try {
    const result = await deactivateUser(
      req.params["id"] as string,
      req.user!.sub
    );
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /api/v1/users/:id/reactivate
usersRouter.patch("/:id/reactivate", async (req, res) => {
  try {
    const result = await reactivateUser(req.params["id"] as string);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /api/v1/users/:id/reset-password
usersRouter.patch("/:id/reset-password", async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: passwordFormError(parsed.error), details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await resetPassword(req.params["id"] as string, parsed.data);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});
