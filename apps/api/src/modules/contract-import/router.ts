import { Router, type IRouter, type Request, type Response } from "express";
import multer from "multer";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { commitImportSchema, completeContractSchema } from "./schemas.js";
import { commitImport, completeContract, listIncompleteContracts, previewImport } from "./service.js";
import { buildTemplate } from "./template.js";

export const contractImportRouter: IRouter = Router();
contractImportRouter.use(requireAuth);

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Kept in memory only: the file is full of personal data and is not needed afterwards
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

function sendError(res: Response, err: unknown) {
  const e = err as { statusCode?: number; message?: string };
  if (!e.statusCode) console.error("[contract-import]", err);
  res.status(e.statusCode ?? 500).json({ error: e.statusCode ? e.message : "Internal server error" });
}

/** The uploaded workbook, or null after answering 400. .xlsx files are zip archives ("PK"). */
function workbookOf(req: Request, res: Response): Buffer | null {
  const buffer = req.file?.buffer;
  if (!buffer) {
    res.status(400).json({ error: "กรุณาเลือกไฟล์ Excel" });
    return null;
  }
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    res.status(400).json({ error: "ต้องเป็นไฟล์ Excel นามสกุล .xlsx ที่ไม่ได้ตั้งรหัสผ่าน" });
    return null;
  }
  return buffer;
}

// GET /api/v1/contract-imports/template — the workbook the shop fills in
contractImportRouter.get("/template", requirePermission("contracts", "import"), async (_req, res) => {
  try {
    const file = await buildTemplate();
    res.setHeader("Content-Type", XLSX_MIME);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="contract-import-template.xlsx"; filename*=UTF-8''${encodeURIComponent("แบบกรอกสัญญาเดิม.xlsx")}`
    );
    res.send(file);
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/contract-imports/preview — check the file, save nothing
contractImportRouter.post("/preview", requirePermission("contracts", "import"), upload.single("file"), async (req, res) => {
  const buffer = workbookOf(req, res);
  if (!buffer) return;
  try {
    res.json(await previewImport(buffer));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/contract-imports — import the file that was previewed
contractImportRouter.post("/", requirePermission("contracts", "import"), upload.single("file"), async (req, res) => {
  const buffer = workbookOf(req, res);
  if (!buffer) return;
  const parsed = commitImportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "กรุณาตรวจไฟล์ก่อนนำเข้า" });
    return;
  }
  try {
    res.status(201).json(await commitImport(buffer, parsed.data.file_hash, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/contract-imports/incomplete — imported contracts that still lack details
contractImportRouter.get("/incomplete", requirePermission("contracts", "view"), async (_req, res) => {
  try {
    res.json(await listIncompleteContracts());
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /api/v1/contract-imports/incomplete/:id — fill in what is missing
contractImportRouter.patch("/incomplete/:id", requirePermission("contracts", "edit"), async (req, res) => {
  const parsed = completeContractSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json(await completeContract(req.params["id"] as string, parsed.data, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});
