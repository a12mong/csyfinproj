-- AlterTable
ALTER TABLE `role_permissions` MODIFY `page` ENUM('dashboard', 'inventory', 'receiving', 'sales', 'customers', 'contracts', 'finance', 'payments', 'settings', 'cash_drawer') NOT NULL;

-- AlterTable
ALTER TABLE `user_permissions` MODIFY `page` ENUM('dashboard', 'inventory', 'receiving', 'sales', 'customers', 'contracts', 'finance', 'payments', 'settings', 'cash_drawer') NOT NULL;

-- CreateTable
CREATE TABLE `cash_counts` (
    `id` VARCHAR(36) NOT NULL,
    `business_date` DATE NOT NULL,
    `is_start` BOOLEAN NOT NULL DEFAULT false,
    `status` ENUM('submitted', 'approved', 'returned') NOT NULL DEFAULT 'submitted',
    `opening_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `total_in` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `total_out` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `expected_amount` DECIMAL(12, 2) NOT NULL,
    `counted_amount` DECIMAL(12, 2) NOT NULL,
    `denominations` JSON NULL,
    `notes` VARCHAR(500) NULL,
    `counted_by_user_id` VARCHAR(36) NOT NULL,
    `counted_at` DATETIME(3) NOT NULL,
    `decided_by_user_id` VARCHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `decision_note` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `cash_counts_business_date_idx`(`business_date`),
    INDEX `cash_counts_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cash_entries` (
    `id` VARCHAR(36) NOT NULL,
    `doc_number` VARCHAR(20) NOT NULL,
    `line_number` INTEGER NOT NULL,
    `business_date` DATE NOT NULL,
    `direction` ENUM('cash_in', 'cash_out') NOT NULL,
    `category` VARCHAR(30) NOT NULL,
    `description` VARCHAR(255) NULL,
    `reference` VARCHAR(100) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `transfer_amount` DECIMAL(12, 2) NULL,
    `status` ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
    `count_id` VARCHAR(36) NULL,
    `recorded_by_user_id` VARCHAR(36) NOT NULL,
    `decided_by_user_id` VARCHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `reject_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `cash_entries_business_date_idx`(`business_date`),
    INDEX `cash_entries_count_id_idx`(`count_id`),
    INDEX `cash_entries_status_idx`(`status`),
    UNIQUE INDEX `cash_entries_doc_number_line_number_key`(`doc_number`, `line_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cash_count_items` (
    `id` VARCHAR(36) NOT NULL,
    `count_id` VARCHAR(36) NOT NULL,
    `payment_id` VARCHAR(36) NOT NULL,
    `kind` ENUM('received', 'returned', 'left_out') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `note` VARCHAR(500) NULL,

    INDEX `cash_count_items_count_id_idx`(`count_id`),
    UNIQUE INDEX `cash_count_items_payment_id_kind_key`(`payment_id`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `cash_counts` ADD CONSTRAINT `cash_counts_counted_by_user_id_fkey` FOREIGN KEY (`counted_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_counts` ADD CONSTRAINT `cash_counts_decided_by_user_id_fkey` FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_entries` ADD CONSTRAINT `cash_entries_count_id_fkey` FOREIGN KEY (`count_id`) REFERENCES `cash_counts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_entries` ADD CONSTRAINT `cash_entries_recorded_by_user_id_fkey` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_entries` ADD CONSTRAINT `cash_entries_decided_by_user_id_fkey` FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_count_items` ADD CONSTRAINT `cash_count_items_count_id_fkey` FOREIGN KEY (`count_id`) REFERENCES `cash_counts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_count_items` ADD CONSTRAINT `cash_count_items_payment_id_fkey` FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Back-fill: who may use the new page. Whoever sees or records payments sees or
-- records the drawer. Approving goes to the Manager role; other roles get it in
-- the role settings. INSERT IGNORE keeps what was already set.
INSERT IGNORE INTO `role_permissions` (`id`, `role_id`, `page`, `action`, `allow`)
SELECT UUID(), `role_id`, 'cash_drawer', `action`, `allow` FROM `role_permissions` WHERE `page` = 'payments' AND `action` IN ('view', 'edit');
INSERT IGNORE INTO `role_permissions` (`id`, `role_id`, `page`, `action`, `allow`)
SELECT UUID(), `id`, 'cash_drawer', 'approve_cash', true FROM `roles` WHERE `name` = 'Manager' AND `is_system` = false;
