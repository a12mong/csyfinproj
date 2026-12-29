import { Router, type IRouter, type Request, type Response } from "express";
import type { ZodTypeAny, z } from "zod";
import { requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { httpError, sendError } from "../../lib/http-error.js";
import { discardFile, sendReceivingFile, uploadPicture, uploadReceivingFile } from "../../lib/receiving-files.js";
import { verifyUploadedFiles } from "../../lib/upload.js";
import { prisma } from "../../lib/prisma.js";
import {
  addBikeSchema,
  approveSchema,
  createBikeNoteSchema,
  missingSchema,
  receiveSchema,
  returnSchema,
  scanSchema,
  submitSchema,
  updateBikeNoteSchema,
  updateBikesSchema,
} from "./schemas.js";
import {
  addBike,
  addDocument,
  addLabelPhoto,
  approveNote,
  cancelNote,
  createBikeNote,
  getBikeNote,
  removeBike,
  removeLabelPhoto,
  returnNote,
  scanBike,
  setMissing,
  setReceived,
  submitNote,
  updateBikeNote,
  updateBikes,
} from "./service.js";

// Receiving motorcycles from the delivery note that came with them. The list of notes is GET /delivery-notes.
export const bikeReceivingRouter: IRouter = Router();
bikeReceivingRouter.use(requireAuth);

const view = requirePermission("receiving", "view");
const edit = requirePermission("receiving", "edit");
const approve = requirePermission("receiving", "approve");

const id = (req: Request) => req.params["id"] as string;
const userId = (req: Request) => req.user!.sub;

/** Check the body, run the action and answer with `data`. */
function handle<S extends ZodTypeAny>(
  schema: S | null,
  action: (body: z.infer<S>, req: Request) => Promise<unknown>,
  status = 200
) {
  return async (req: Request, res: Response): Promise<void> => {
    const parsed = schema?.safeParse(req.body);
    if (parsed && !parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    try {
      res.status(status).json({ data: await action(parsed?.data, req) });
    } catch (err: unknown) {
      sendError(res, err);
    }
  };
}

bikeReceivingRouter.post("/", edit, handle(createBikeNoteSchema, (body, req) => createBikeNote(body, userId(req)), 201));
bikeReceivingRouter.get("/:id", view, handle(null, (_, req) => getBikeNote(id(req))));
bikeReceivingRouter.patch("/:id", edit, handle(updateBikeNoteSchema, (body, req) => updateBikeNote(id(req), body)));

/** Hand the uploaded file to `keep`, and delete it again when it ends up belonging to nothing. */
const keepFile = (missing: string, keep: (file: Express.Multer.File, req: Request) => Promise<unknown>) =>
  async (req: Request, res: Response): Promise<void> => {
    try {
      if (!req.file) throw httpError(400, missing);
      res.status(201).json({ data: await keep(req.file, req) });
    } catch (err: unknown) {
      if (req.file && (await prisma.receivingFile.count({ where: { fileName: req.file.filename } })) === 0) {
        await discardFile(req.file.filename);
      }
      sendError(res, err);
    }
  };

// Photo or PDF of the delivery note (multipart field "file"): kept, and read into the list
bikeReceivingRouter.post(
  "/:id/files",
  edit,
  uploadReceivingFile,
  verifyUploadedFiles,
  keepFile("กรุณาแนบรูปหรือไฟล์ PDF", (file, req) => addDocument(id(req), file, userId(req)))
);
// Also sends the pictures of bikes
bikeReceivingRouter.get("/:id/files/:fileId", view, async (req, res) => {
  try {
    await sendReceivingFile(res, req.params["fileId"] as string, { deliveryNoteId: id(req) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

bikeReceivingRouter.post("/:id/bikes", edit, handle(addBikeSchema, (body, req) => addBike(id(req), body), 201));
bikeReceivingRouter.patch(
  "/:id/bikes",
  edit,
  handle(updateBikesSchema, async (body, req) =>
    updateBikes(id(req), body.bikes, await userCan(req, "receiving.approve"))
  )
);
bikeReceivingRouter.delete(
  "/:id/bikes/:bikeId",
  edit,
  handle(null, (_, req) => removeBike(id(req), req.params["bikeId"] as string))
);
bikeReceivingRouter.post("/:id/scan", edit, handle(scanSchema, (body, req) => scanBike(id(req), body, userId(req))));
bikeReceivingRouter.put(
  "/:id/bikes/:bikeId/received",
  edit,
  handle(receiveSchema, (body, req) =>
    setReceived(id(req), req.params["bikeId"] as string, body.received, userId(req))
  )
);

bikeReceivingRouter.put(
  "/:id/bikes/:bikeId/missing",
  edit,
  handle(missingSchema, async (body, req) =>
    setMissing(id(req), req.params["bikeId"] as string, body.missing, userId(req), await userCan(req, "receiving.approve"))
  )
);

// A picture of the bike or its label (multipart field "file"). Answers with the picture, not the note
bikeReceivingRouter.post(
  "/:id/bikes/:bikeId/photos",
  edit,
  uploadPicture,
  verifyUploadedFiles,
  keepFile("กรุณาแนบรูปรถ", (file, req) => addLabelPhoto(id(req), req.params["bikeId"] as string, file, userId(req)))
);
bikeReceivingRouter.delete(
  "/:id/bikes/:bikeId/photos/:fileId",
  edit,
  handle(null, async (_, req) =>
    removeLabelPhoto(
      id(req),
      req.params["bikeId"] as string,
      req.params["fileId"] as string,
      await userCan(req, "receiving.approve")
    )
  )
);

bikeReceivingRouter.post("/:id/submit", edit, handle(submitSchema, (body, req) => submitNote(id(req), body, userId(req))));
bikeReceivingRouter.post("/:id/return", approve, handle(returnSchema, (body, req) => returnNote(id(req), body.reason)));
bikeReceivingRouter.post("/:id/approve", approve, handle(approveSchema, async (body, req) => {
  if (body.cards?.length && !(await userCan(req, "inventory.edit_card"))) throw httpError(403, "คุณไม่มีสิทธิ์จัดการรหัสรุ่นรถ");
  return approveNote(id(req), body, userId(req));
}));
bikeReceivingRouter.post("/:id/cancel", edit, handle(null, (_, req) => cancelNote(id(req))));
