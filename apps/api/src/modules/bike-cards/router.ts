import { Router, type IRouter } from "express";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import { cardSchema } from "./schemas.js";
import { createCard, deleteCard, listCards, updateCard } from "./service.js";

// Item cards: the master data of the motorcycles the shop deals in
export const bikeCardsRouter: IRouter = Router();
bikeCardsRouter.use(requireAuth);

const edit = requirePermission("inventory", "edit_card");

bikeCardsRouter.get("/", requirePermission("inventory", "view"), async (_req, res) => {
  try {
    res.json({ data: await listCards() });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

bikeCardsRouter.post("/", edit, async (req, res) => {
  const parsed = cardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.status(201).json({ data: await createCard(parsed.data) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

bikeCardsRouter.put("/:id", edit, async (req, res) => {
  const parsed = cardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json({ data: await updateCard(req.params["id"] as string, parsed.data) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

bikeCardsRouter.delete("/:id", edit, async (req, res) => {
  try {
    res.json({ data: await deleteCard(req.params["id"] as string) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});
