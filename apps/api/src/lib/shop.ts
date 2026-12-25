/**
 * The shop as printed on tax invoices and contracts.
 * taxId, address and phone are SAMPLE DATA until the owner gives the real ones
 * (the tax ID fails the check digit). Change them here only, before real use.
 */
export const SHOP = {
  name: "ห้างหุ้นส่วนจำกัด ประเสริฐยนต์มหาราช (CSY)",
  shortName: "หจก. ประเสริฐยนต์มหาราช (CSY)",
  taxId: "0103567890123",
  address: "123/45 ถนนมหาราช ตำบลในเมือง อำเภอเมือง จังหวัดนครศรีธรรมราช 80000",
  phone: "075-345678, 081-2345678",
} as const;
