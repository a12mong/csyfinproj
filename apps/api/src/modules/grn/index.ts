// Goods received: delivery notes, and reading a supplier's document from a picture.

export { deliveryNotesRouter } from "./delivery-notes.router.js";
export { isoDate, optionalText } from "./delivery-notes.schemas.js";
export {
  findExistingDocument,
  isUniqueViolation,
  nextNoteNumber,
  TX_OPTIONS,
} from "./delivery-notes.service.js";
export { readDocumentFile } from "./document-reader.js";
export type { SeenBike } from "./document-parser.js";
export type { Place } from "./document-table.js";
export { FIELDS, kindsInStock, settleBikes, settleRead, type Field, type Settling } from "./bike-kinds.js";
