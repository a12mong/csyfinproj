-- Commissions that a finance company pays in one sum for a month, with their own tax invoice.
-- Payments, invoices and sales get a column that points at it. Nothing existing is changed.

-- AlterTable
ALTER TABLE `payments` ADD COLUMN `promotion_fee_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `sales` ADD COLUMN `promotion_fee_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `tax_invoices` ADD COLUMN `promotion_fee_id` VARCHAR(36) NULL;

-- CreateTable
CREATE TABLE `promotion_fees` (
    `id` VARCHAR(36) NOT NULL,
    `fee_number` VARCHAR(20) NOT NULL,
    `customer_id` VARCHAR(36) NOT NULL,
    `month` DATE NOT NULL,
    `description` VARCHAR(255) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `vat_amount` DECIMAL(12, 2) NOT NULL,
    `notes` VARCHAR(500) NULL,
    `created_by_user_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,

    UNIQUE INDEX `promotion_fees_fee_number_key`(`fee_number`),
    INDEX `promotion_fees_customer_id_month_idx`(`customer_id`, `month`),
    INDEX `promotion_fees_month_idx`(`month`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `payments_promotion_fee_id_idx` ON `payments`(`promotion_fee_id`);

-- CreateIndex
CREATE INDEX `sales_promotion_fee_id_idx` ON `sales`(`promotion_fee_id`);

-- CreateIndex
CREATE UNIQUE INDEX `tax_invoices_promotion_fee_id_key` ON `tax_invoices`(`promotion_fee_id`);

-- AddForeignKey
ALTER TABLE `sales` ADD CONSTRAINT `sales_promotion_fee_id_fkey` FOREIGN KEY (`promotion_fee_id`) REFERENCES `promotion_fees`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `promotion_fees` ADD CONSTRAINT `promotion_fees_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `promotion_fees` ADD CONSTRAINT `promotion_fees_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_promotion_fee_id_fkey` FOREIGN KEY (`promotion_fee_id`) REFERENCES `promotion_fees`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_promotion_fee_id_fkey` FOREIGN KEY (`promotion_fee_id`) REFERENCES `promotion_fees`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

