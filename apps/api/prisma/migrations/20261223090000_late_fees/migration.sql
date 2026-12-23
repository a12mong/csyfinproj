-- AlterTable
ALTER TABLE `payments` ADD COLUMN `is_late_fee` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `contracts` ADD COLUMN `late_fee_cap_rate` DECIMAL(5, 2) NULL,
    ADD COLUMN `late_fee_from` DATE NULL,
    ADD COLUMN `late_fee_grace_days` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `late_fee_period` ENUM('day', 'month', 'year', 'once') NULL,
    ADD COLUMN `late_fee_round_down` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `late_fee_type` ENUM('percent', 'fixed') NULL,
    ADD COLUMN `late_fee_value` DECIMAL(10, 2) NULL;

-- CreateTable
CREATE TABLE `late_fee_waivers` (
    `id` VARCHAR(36) NOT NULL,
    `installment_id` VARCHAR(36) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `created_by_user_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `late_fee_waivers_installment_id_idx`(`installment_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `late_fee_waivers` ADD CONSTRAINT `late_fee_waivers_installment_id_fkey` FOREIGN KEY (`installment_id`) REFERENCES `installments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `late_fee_waivers` ADD CONSTRAINT `late_fee_waivers_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

