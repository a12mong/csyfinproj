-- Baseline: everything schema.prisma had gained through `prisma db push`
-- that the earlier migrations never recorded (generated with prisma migrate diff).
-- Existing databases get this marked as applied by prisma/deploy-db.mjs instead of running it.

-- AlterTable
ALTER TABLE `addons` ADD COLUMN `cost_price` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `sku` VARCHAR(100) NULL,
    ADD COLUMN `stock_qty` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `type` ENUM('part', 'accessory', 'service') NOT NULL DEFAULT 'service',
    ADD COLUMN `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);

-- AlterTable
ALTER TABLE `contracts` ADD COLUMN `installment_rounding` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `interest_method` ENUM('declining_balance', 'flat_monthly') NOT NULL DEFAULT 'declining_balance';

-- AlterTable
ALTER TABLE `customers` ADD COLUMN `anonymized_at` DATETIME(3) NULL,
    ADD COLUMN `consent_accepted_at` DATETIME(3) NULL,
    ADD COLUMN `id_card_image_path` VARCHAR(255) NULL,
    ADD COLUMN `id_card_selfie_path` VARCHAR(255) NULL,
    ADD COLUMN `line_link_code` VARCHAR(16) NULL,
    ADD COLUMN `line_link_code_expires_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `payments` ADD COLUMN `addon_id` VARCHAR(36) NULL,
    ADD COLUMN `rejected_at` DATETIME(3) NULL,
    ADD COLUMN `sale_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `sale_addons` ADD COLUMN `billing_option` VARCHAR(50) NOT NULL DEFAULT 'pay_separately';

-- AlterTable
ALTER TABLE `sales` ADD COLUMN `commission_amount` DECIMAL(12, 2) NULL,
    ADD COLUMN `discount_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `user_permissions` MODIFY `page` ENUM('dashboard', 'inventory', 'receiving', 'sales', 'customers', 'contracts', 'finance', 'payments', 'settings') NOT NULL;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `role_id` VARCHAR(36) NULL,
    ADD COLUMN `username` VARCHAR(100) NULL;

-- CreateTable
CREATE TABLE `tax_invoices` (
    `id` VARCHAR(36) NOT NULL,
    `invoice_number` VARCHAR(50) NOT NULL,
    `sale_id` VARCHAR(36) NULL,
    `payment_id` VARCHAR(36) NULL,
    `customer_id` VARCHAR(36) NOT NULL,
    `type` VARCHAR(50) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `vat_amount` DECIMAL(12, 2) NOT NULL,
    `total_amount` DECIMAL(12, 2) NOT NULL,
    `issued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `tax_invoices_invoice_number_key`(`invoice_number`),
    INDEX `tax_invoices_sale_id_idx`(`sale_id`),
    INDEX `tax_invoices_payment_id_idx`(`payment_id`),
    INDEX `tax_invoices_customer_id_idx`(`customer_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `system_settings` (
    `key` VARCHAR(64) NOT NULL,
    `value` VARCHAR(500) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_batches` (
    `id` VARCHAR(36) NOT NULL,
    `source` VARCHAR(20) NOT NULL DEFAULT 'manual',
    `channel` ENUM('line', 'sms', 'email') NULL,
    `status` ENUM('pending', 'processing', 'completed', 'failed') NOT NULL DEFAULT 'pending',
    `total_count` INTEGER NOT NULL DEFAULT 0,
    `sent_count` INTEGER NOT NULL DEFAULT 0,
    `failed_count` INTEGER NOT NULL DEFAULT 0,
    `created_by_user_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `started_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,

    INDEX `notification_batches_status_idx`(`status`),
    INDEX `notification_batches_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_batch_items` (
    `id` VARCHAR(36) NOT NULL,
    `batch_id` VARCHAR(36) NOT NULL,
    `installment_id` VARCHAR(36) NOT NULL,
    `customer_id` VARCHAR(36) NULL,
    `customer_name` VARCHAR(255) NULL,
    `contract_number` VARCHAR(50) NULL,
    `amount` DECIMAL(12, 2) NULL,
    `channel` ENUM('line', 'sms', 'email') NULL,
    `status` ENUM('sent', 'failed', 'pending') NOT NULL DEFAULT 'pending',
    `error` VARCHAR(500) NULL,
    `sent_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `notification_batch_items_batch_id_idx`(`batch_id`),
    INDEX `notification_batch_items_installment_id_idx`(`installment_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `roles` (
    `id` VARCHAR(36) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `parent_id` VARCHAR(36) NULL,
    `is_system` BOOLEAN NOT NULL DEFAULT false,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `roles_name_key`(`name`),
    INDEX `roles_parent_id_idx`(`parent_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `role_permissions` (
    `id` VARCHAR(36) NOT NULL,
    `role_id` VARCHAR(36) NOT NULL,
    `page` ENUM('dashboard', 'inventory', 'receiving', 'sales', 'customers', 'contracts', 'finance', 'payments', 'settings') NOT NULL,
    `action` VARCHAR(40) NOT NULL,
    `allow` BOOLEAN NOT NULL,

    INDEX `role_permissions_role_id_idx`(`role_id`),
    UNIQUE INDEX `role_permissions_role_id_page_action_key`(`role_id`, `page`, `action`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` VARCHAR(36) NOT NULL,
    `user_id` VARCHAR(36) NULL,
    `user_name` VARCHAR(255) NULL,
    `action` VARCHAR(20) NOT NULL,
    `entity` VARCHAR(60) NOT NULL,
    `entity_id` VARCHAR(64) NULL,
    `summary` VARCHAR(500) NOT NULL,
    `changes` JSON NULL,
    `ip_address` VARCHAR(45) NULL,
    `status_code` INTEGER NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_entity_entity_id_idx`(`entity`, `entity_id`),
    INDEX `audit_logs_user_id_idx`(`user_id`),
    INDEX `audit_logs_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `addons_sku_key` ON `addons`(`sku`);

-- CreateIndex
CREATE UNIQUE INDEX `customers_line_link_code_key` ON `customers`(`line_link_code`);

-- CreateIndex
CREATE INDEX `payments_sale_id_idx` ON `payments`(`sale_id`);

-- CreateIndex
CREATE INDEX `payments_addon_id_idx` ON `payments`(`addon_id`);

-- CreateIndex
CREATE UNIQUE INDEX `users_username_key` ON `users`(`username`);

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_sale_id_fkey` FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_addon_id_fkey` FOREIGN KEY (`addon_id`) REFERENCES `addons`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_sale_id_fkey` FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_payment_id_fkey` FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_batches` ADD CONSTRAINT `notification_batches_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_batch_items` ADD CONSTRAINT `notification_batch_items_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `notification_batches`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `roles` ADD CONSTRAINT `roles_parent_id_fkey` FOREIGN KEY (`parent_id`) REFERENCES `roles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

