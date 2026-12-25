-- AlterTable
ALTER TABLE `delivery_notes` ADD COLUMN `bike_scan` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `expected_count` INTEGER NULL,
    ADD COLUMN `return_reason` VARCHAR(500) NULL,
    ADD COLUMN `submitted_at` DATETIME(3) NULL,
    ADD COLUMN `submitted_by_user_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `motorcycles` MODIFY `engine_number` VARCHAR(100) NULL,
    MODIFY `cost_price` DECIMAL(12, 2) NULL;

-- CreateTable
CREATE TABLE `delivery_note_bikes` (
    `id` VARCHAR(36) NOT NULL,
    `delivery_note_id` VARCHAR(36) NOT NULL,
    `chassis_number` VARCHAR(100) NOT NULL,
    `engine_number` VARCHAR(100) NULL,
    `model` VARCHAR(255) NULL,
    `model_version` VARCHAR(50) NULL,
    `model_code` VARCHAR(50) NULL,
    `color` VARCHAR(50) NULL,
    `year` INTEGER NULL,
    `selling_price` DECIMAL(12, 2) NULL,
    `on_document` BOOLEAN NOT NULL DEFAULT true,
    `unsure` JSON NULL,
    `condition_note` VARCHAR(500) NULL,
    `received_at` DATETIME(3) NULL,
    `received_by_user_id` VARCHAR(36) NULL,
    `scan_method` ENUM('camera', 'scanner', 'manual') NULL,
    `motorcycle_id` VARCHAR(36) NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `delivery_note_bikes_motorcycle_id_key`(`motorcycle_id`),
    INDEX `delivery_note_bikes_chassis_number_idx`(`chassis_number`),
    UNIQUE INDEX `delivery_note_bikes_delivery_note_id_chassis_number_key`(`delivery_note_id`, `chassis_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_invoices` (
    `id` VARCHAR(36) NOT NULL,
    `invoice_number` VARCHAR(50) NOT NULL,
    `supplier_name` VARCHAR(255) NOT NULL,
    `supplier_tax_id` VARCHAR(20) NULL,
    `supplier_branch` VARCHAR(50) NULL,
    `invoice_date` DATE NULL,
    `due_date` DATE NULL,
    `order_number` VARCHAR(100) NULL,
    `notes` TEXT NULL,
    `vat_rate` DECIMAL(5, 2) NOT NULL,
    `prices_include_vat` BOOLEAN NOT NULL DEFAULT false,
    `document_subtotal` DECIMAL(12, 2) NULL,
    `document_vat` DECIMAL(12, 2) NULL,
    `document_total` DECIMAL(12, 2) NULL,
    `subtotal` DECIMAL(12, 2) NOT NULL,
    `vat_amount` DECIMAL(12, 2) NOT NULL,
    `grand_total` DECIMAL(12, 2) NOT NULL,
    `difference_reason` VARCHAR(500) NULL,
    `status` ENUM('draft', 'confirmed', 'cancelled') NOT NULL DEFAULT 'draft',
    `created_by_user_id` VARCHAR(36) NOT NULL,
    `confirmed_by_user_id` VARCHAR(36) NULL,
    `confirmed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `purchase_invoices_status_idx`(`status`),
    INDEX `purchase_invoices_invoice_number_idx`(`invoice_number`),
    INDEX `purchase_invoices_invoice_date_idx`(`invoice_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_invoice_items` (
    `id` VARCHAR(36) NOT NULL,
    `purchase_invoice_id` VARCHAR(36) NOT NULL,
    `motorcycle_id` VARCHAR(36) NOT NULL,
    `active_motorcycle_id` VARCHAR(36) NULL,
    `price` DECIMAL(12, 2) NULL,
    `cost_price` DECIMAL(12, 2) NULL,
    `cost_vat` DECIMAL(12, 2) NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `purchase_invoice_items_active_motorcycle_id_key`(`active_motorcycle_id`),
    INDEX `purchase_invoice_items_purchase_invoice_id_idx`(`purchase_invoice_id`),
    INDEX `purchase_invoice_items_motorcycle_id_idx`(`motorcycle_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `receiving_files` (
    `id` VARCHAR(36) NOT NULL,
    `delivery_note_id` VARCHAR(36) NULL,
    `purchase_invoice_id` VARCHAR(36) NULL,
    `file_name` VARCHAR(255) NOT NULL,
    `mime_type` VARCHAR(100) NOT NULL,
    `uploaded_by_user_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `receiving_files_delivery_note_id_idx`(`delivery_note_id`),
    INDEX `receiving_files_purchase_invoice_id_idx`(`purchase_invoice_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `delivery_notes` ADD CONSTRAINT `delivery_notes_submitted_by_user_id_fkey` FOREIGN KEY (`submitted_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `delivery_note_bikes` ADD CONSTRAINT `delivery_note_bikes_delivery_note_id_fkey` FOREIGN KEY (`delivery_note_id`) REFERENCES `delivery_notes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `delivery_note_bikes` ADD CONSTRAINT `delivery_note_bikes_received_by_user_id_fkey` FOREIGN KEY (`received_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `delivery_note_bikes` ADD CONSTRAINT `delivery_note_bikes_motorcycle_id_fkey` FOREIGN KEY (`motorcycle_id`) REFERENCES `motorcycles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_invoices` ADD CONSTRAINT `purchase_invoices_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_invoices` ADD CONSTRAINT `purchase_invoices_confirmed_by_user_id_fkey` FOREIGN KEY (`confirmed_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_invoice_items` ADD CONSTRAINT `purchase_invoice_items_purchase_invoice_id_fkey` FOREIGN KEY (`purchase_invoice_id`) REFERENCES `purchase_invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_invoice_items` ADD CONSTRAINT `purchase_invoice_items_motorcycle_id_fkey` FOREIGN KEY (`motorcycle_id`) REFERENCES `motorcycles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receiving_files` ADD CONSTRAINT `receiving_files_delivery_note_id_fkey` FOREIGN KEY (`delivery_note_id`) REFERENCES `delivery_notes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receiving_files` ADD CONSTRAINT `receiving_files_purchase_invoice_id_fkey` FOREIGN KEY (`purchase_invoice_id`) REFERENCES `purchase_invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receiving_files` ADD CONSTRAINT `receiving_files_uploaded_by_user_id_fkey` FOREIGN KEY (`uploaded_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Two new rights: receiving.approve (put scanned motorcycles into stock) and
-- receiving.purchase_invoice (enter the supplier's tax invoice and its costs).
-- Roles that already approve payments and see costs, i.e. managers, get both.
-- Everyone else gets them from an admin in ตั้งค่า > บทบาท.
INSERT INTO `role_permissions` (`id`, `role_id`, `page`, `action`, `allow`)
SELECT UUID(), pay.`role_id`, 'receiving', new_right.`action`, true
FROM `role_permissions` pay
JOIN `role_permissions` cost
  ON cost.`role_id` = pay.`role_id` AND cost.`page` = 'inventory' AND cost.`action` = 'view_cost_price' AND cost.`allow` = true
CROSS JOIN (SELECT 'approve' AS `action` UNION ALL SELECT 'purchase_invoice') new_right
WHERE pay.`page` = 'payments' AND pay.`action` = 'approve_payment' AND pay.`allow` = true
  AND NOT EXISTS (
    SELECT 1 FROM `role_permissions` have
    WHERE have.`role_id` = pay.`role_id` AND have.`page` = 'receiving' AND have.`action` = new_right.`action`
  );
