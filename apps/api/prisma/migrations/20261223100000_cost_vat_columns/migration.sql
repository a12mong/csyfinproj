-- AlterTable
ALTER TABLE `motorcycles` ADD COLUMN `cost_vat` DECIMAL(12, 2) NULL;

-- AlterTable
ALTER TABLE `addons` ADD COLUMN `cost_vat` DECIMAL(12, 2) NULL;

-- AlterTable
ALTER TABLE `delivery_notes` ADD COLUMN `prices_include_vat` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `delivery_note_items` ADD COLUMN `amount` DECIMAL(12, 2) NULL,
    ADD COLUMN `vat_amount` DECIMAL(12, 2) NULL;

