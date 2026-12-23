-- AlterTable
ALTER TABLE `payments` ADD COLUMN `batch_id` VARCHAR(36) NULL,
    ADD COLUMN `purpose` VARCHAR(20) NULL,
    ADD COLUMN `recorded_by_user_id` VARCHAR(36) NULL,
    ADD COLUMN `rejected_by_user_id` VARCHAR(36) NULL;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `token_version` INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX `payments_batch_id_idx` ON `payments`(`batch_id`);

-- CreateIndex
CREATE INDEX `payments_line_message_id_idx` ON `payments`(`line_message_id`);

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_recorded_by_user_id_fkey` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_rejected_by_user_id_fkey` FOREIGN KEY (`rejected_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- Back-fill: what each existing payment was for. The LIKE patterns are the notes
-- createSale wrote; rows that match nothing stay NULL and keep the old guess
-- (see effectivePurpose in src/lib/sale-receivables.ts).
UPDATE `payments` SET `purpose` = 'late_fee' WHERE `purpose` IS NULL AND `is_late_fee` = true;
UPDATE `payments` SET `purpose` = 'installment' WHERE `purpose` IS NULL AND `installment_id` IS NOT NULL;
UPDATE `payments` SET `purpose` = 'addon' WHERE `purpose` IS NULL AND `addon_id` IS NOT NULL;
UPDATE `payments` SET `purpose` = 'commission' WHERE `purpose` IS NULL AND `sale_id` IS NOT NULL AND `notes` LIKE 'Pending commission%';
UPDATE `payments` SET `purpose` = 'finance_payout' WHERE `purpose` IS NULL AND `sale_id` IS NOT NULL AND `notes` LIKE 'Pending payout from finance company%';
UPDATE `payments` SET `purpose` = 'down_payment' WHERE `purpose` IS NULL AND `sale_id` IS NOT NULL AND `notes` LIKE 'Pending down payment%';
UPDATE `payments` SET `purpose` = 'motorcycle' WHERE `purpose` IS NULL AND `sale_id` IS NOT NULL AND `notes` LIKE 'Cash payment for motorcycle sale%';
