-- Sales tax invoices can be adjusted afterwards. The invoice itself keeps the amounts
-- it was made out for; every change is a row of its own. Nothing existing is changed.

-- CreateTable
CREATE TABLE `invoice_adjustment_categories` (
    `id` VARCHAR(36) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `is_default` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `invoice_adjustment_categories_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tax_invoice_adjustments` (
    `id` VARCHAR(36) NOT NULL,
    `adjustment_number` VARCHAR(20) NOT NULL,
    `tax_invoice_id` VARCHAR(36) NOT NULL,
    `category_id` VARCHAR(36) NOT NULL,
    `amount_before` DECIMAL(12, 2) NOT NULL,
    `vat_before` DECIMAL(12, 2) NOT NULL,
    `amount_after` DECIMAL(12, 2) NOT NULL,
    `vat_after` DECIMAL(12, 2) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `reverses_id` VARCHAR(36) NULL,
    `created_by_user_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `tax_invoice_adjustments_adjustment_number_key`(`adjustment_number`),
    UNIQUE INDEX `tax_invoice_adjustments_reverses_id_key`(`reverses_id`),
    INDEX `tax_invoice_adjustments_tax_invoice_id_created_at_idx`(`tax_invoice_id`, `created_at`),
    INDEX `tax_invoice_adjustments_category_id_idx`(`category_id`),
    INDEX `tax_invoice_adjustments_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tax_invoice_adjustment_lines` (
    `id` VARCHAR(36) NOT NULL,
    `adjustment_id` VARCHAR(36) NOT NULL,
    `sale_id` VARCHAR(36) NOT NULL,
    `total_before` DECIMAL(12, 2) NOT NULL,
    `total_after` DECIMAL(12, 2) NOT NULL,

    INDEX `tax_invoice_adjustment_lines_sale_id_idx`(`sale_id`),
    UNIQUE INDEX `tax_invoice_adjustment_lines_adjustment_id_sale_id_key`(`adjustment_id`, `sale_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `tax_invoices_issued_at_idx` ON `tax_invoices`(`issued_at`);

-- AddForeignKey
ALTER TABLE `tax_invoice_adjustments` ADD CONSTRAINT `tax_invoice_adjustments_tax_invoice_id_fkey` FOREIGN KEY (`tax_invoice_id`) REFERENCES `tax_invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoice_adjustments` ADD CONSTRAINT `tax_invoice_adjustments_category_id_fkey` FOREIGN KEY (`category_id`) REFERENCES `invoice_adjustment_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoice_adjustments` ADD CONSTRAINT `tax_invoice_adjustments_reverses_id_fkey` FOREIGN KEY (`reverses_id`) REFERENCES `tax_invoice_adjustments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoice_adjustments` ADD CONSTRAINT `tax_invoice_adjustments_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoice_adjustment_lines` ADD CONSTRAINT `tax_invoice_adjustment_lines_adjustment_id_fkey` FOREIGN KEY (`adjustment_id`) REFERENCES `tax_invoice_adjustments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoice_adjustment_lines` ADD CONSTRAINT `tax_invoice_adjustment_lines_sale_id_fkey` FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- One category to start with. The shop renames it and adds its own
INSERT INTO `invoice_adjustment_categories` (`id`, `name`, `is_default`, `updated_at`)
VALUES (UUID(), 'ค่ารถบันทึกผิด', true, NOW(3));

-- The new right finance.adjust_invoice goes to nobody: the Admin role, which has every
-- right, is the owner's. Others get it in ตั้งค่า > Role และสิทธิ์.
