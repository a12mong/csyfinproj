-- AlterTable
ALTER TABLE `motorcycles` ADD COLUMN `model_code` VARCHAR(50) NULL,
    ADD COLUMN `model_version` VARCHAR(50) NULL;

-- AlterTable
ALTER TABLE `delivery_notes` ADD COLUMN `carrier` VARCHAR(255) NULL,
    ADD COLUMN `document_date` DATE NULL,
    ADD COLUMN `document_total` DECIMAL(12, 2) NULL,
    ADD COLUMN `document_type` ENUM('motorcycle', 'parts') NULL,
    ADD COLUMN `due_date` DATE NULL,
    ADD COLUMN `grand_total` DECIMAL(12, 2) NULL,
    ADD COLUMN `order_date` DATE NULL,
    ADD COLUMN `order_number` VARCHAR(100) NULL,
    ADD COLUMN `payment_terms` VARCHAR(50) NULL,
    ADD COLUMN `picking_slip_number` VARCHAR(50) NULL,
    ADD COLUMN `stock_posted` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `subtotal` DECIMAL(12, 2) NULL,
    ADD COLUMN `supplier_account_code` VARCHAR(50) NULL,
    ADD COLUMN `supplier_branch` VARCHAR(50) NULL,
    ADD COLUMN `supplier_doc_number` VARCHAR(50) NULL,
    ADD COLUMN `supplier_tax_id` VARCHAR(20) NULL,
    ADD COLUMN `vat_amount` DECIMAL(12, 2) NULL,
    ADD COLUMN `vat_rate` DECIMAL(5, 2) NULL,
    ADD COLUMN `verified_at` DATETIME(3) NULL,
    ADD COLUMN `verified_by_user_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `delivery_note_items` ADD COLUMN `addon_id` VARCHAR(36) NULL,
    ADD COLUMN `color` VARCHAR(50) NULL,
    ADD COLUMN `discount_percent` DECIMAL(5, 2) NULL,
    ADD COLUMN `list_price` DECIMAL(12, 2) NULL,
    ADD COLUMN `model_code` VARCHAR(50) NULL,
    ADD COLUMN `model_version` VARCHAR(50) NULL,
    ADD COLUMN `part_number` VARCHAR(100) NULL,
    ADD COLUMN `selling_price` DECIMAL(12, 2) NULL,
    ADD COLUMN `sort_order` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `units` JSON NULL,
    ADD COLUMN `year` INTEGER NULL;

-- CreateIndex
CREATE INDEX `motorcycles_model_version_idx` ON `motorcycles`(`model_version`);

-- CreateIndex
CREATE INDEX `delivery_notes_supplier_doc_number_idx` ON `delivery_notes`(`supplier_doc_number`);

-- CreateIndex
CREATE INDEX `delivery_note_items_addon_id_idx` ON `delivery_note_items`(`addon_id`);

-- CreateIndex
CREATE INDEX `delivery_note_items_part_number_idx` ON `delivery_note_items`(`part_number`);

-- AddForeignKey
ALTER TABLE `delivery_notes` ADD CONSTRAINT `delivery_notes_verified_by_user_id_fkey` FOREIGN KEY (`verified_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `delivery_note_items` ADD CONSTRAINT `delivery_note_items_addon_id_fkey` FOREIGN KEY (`addon_id`) REFERENCES `addons`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

