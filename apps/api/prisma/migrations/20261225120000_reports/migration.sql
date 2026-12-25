-- AlterTable
ALTER TABLE `customers` ADD COLUMN `tax_branch` VARCHAR(50) NULL;

-- AlterTable
ALTER TABLE `sales` ADD COLUMN `cancelled_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `stock_adjustments` (
    `id` VARCHAR(36) NOT NULL,
    `addon_id` VARCHAR(36) NOT NULL,
    `change` INTEGER NOT NULL,
    `stock_after` INTEGER NOT NULL,
    `user_id` VARCHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `stock_adjustments_addon_id_created_at_idx`(`addon_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `report_sets` (
    `id` VARCHAR(36) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `period` VARCHAR(10) NOT NULL,
    `reports` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `report_sets_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_addon_id_fkey` FOREIGN KEY (`addon_id`) REFERENCES `addons`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Back-fill: the last change of a cancelled sale is the closest known time of its cancelling
UPDATE `sales` SET `cancelled_at` = `updated_at` WHERE `status` = 'cancelled' AND `cancelled_at` IS NULL;

-- From this day on, stock changed by hand is on record (the movement report says so)
INSERT IGNORE INTO `system_settings` (`key`, `value`, `updated_at`)
VALUES ('stock_history_since', DATE_FORMAT(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 HOUR), '%Y-%m-%d'), NOW(3));

-- Two sets to start with; the shop can change or delete them
INSERT IGNORE INTO `report_sets` (`id`, `name`, `period`, `reports`, `updated_at`) VALUES
    (UUID(), 'ชุดปิดร้านประจำวัน', 'day', '["daily_cash_flow", "stock_movement"]', NOW(3)),
    (UUID(), 'ชุดส่งบัญชีประจำเดือน', 'month', '["sales_vat", "purchase_vat", "stock_on_hand", "stock_movement"]', NOW(3));
