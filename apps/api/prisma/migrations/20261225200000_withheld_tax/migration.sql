-- AlterTable
ALTER TABLE `payments` ADD COLUMN `withheld_tax` DECIMAL(12, 2) NULL;

-- The monthly set for the accountant gets the new report, unless the shop has changed the set
UPDATE `report_sets`
SET `reports` = JSON_ARRAY_APPEND(`reports`, '$', 'customer_deposits')
WHERE `name` = 'ชุดส่งบัญชีประจำเดือน'
  AND `reports` = CAST('["sales_vat", "purchase_vat", "stock_on_hand", "stock_movement"]' AS JSON);
