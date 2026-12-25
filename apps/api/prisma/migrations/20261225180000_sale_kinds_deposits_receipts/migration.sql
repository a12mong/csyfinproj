-- AlterTable
ALTER TABLE `payments` ADD COLUMN `deposit_id` VARCHAR(36) NULL,
    ADD COLUMN `wholesale_bill_id` VARCHAR(36) NULL,
    MODIFY `payment_channel` ENUM('cash', 'bank_transfer', 'line', 'deposit') NOT NULL DEFAULT 'cash';

-- AlterTable
ALTER TABLE `sales` ADD COLUMN `wholesale_bill_id` VARCHAR(36) NULL,
    MODIFY `payment_method` ENUM('cash', 'installment', 'finance_company', 'wholesale') NOT NULL;

-- AlterTable
ALTER TABLE `tax_invoices` ADD COLUMN `wholesale_bill_id` VARCHAR(36) NULL;

-- CreateTable
CREATE TABLE `wholesale_bills` (
    `id` VARCHAR(36) NOT NULL,
    `bill_number` VARCHAR(20) NOT NULL,
    `customer_id` VARCHAR(36) NOT NULL,
    `bill_date` DATE NOT NULL,
    `credit_days` INTEGER NOT NULL,
    `due_date` DATE NOT NULL,
    `status` ENUM('open', 'paid', 'cancelled') NOT NULL DEFAULT 'open',
    `notes` TEXT NULL,
    `sold_by_user_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `wholesale_bills_bill_number_key`(`bill_number`),
    INDEX `wholesale_bills_customer_id_idx`(`customer_id`),
    INDEX `wholesale_bills_status_due_date_idx`(`status`, `due_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `customer_deposits` (
    `id` VARCHAR(36) NOT NULL,
    `deposit_number` VARCHAR(20) NOT NULL,
    `kind` ENUM('booking', 'transfer_fee') NOT NULL,
    `customer_id` VARCHAR(36) NOT NULL,
    `motorcycle_id` VARCHAR(36) NULL,
    `wanted` VARCHAR(255) NULL,
    `sale_id` VARCHAR(36) NULL,
    `notes` VARCHAR(500) NULL,
    `closed_at` DATETIME(3) NULL,
    `created_by_user_id` VARCHAR(36) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `customer_deposits_deposit_number_key`(`deposit_number`),
    INDEX `customer_deposits_customer_id_idx`(`customer_id`),
    INDEX `customer_deposits_motorcycle_id_idx`(`motorcycle_id`),
    INDEX `customer_deposits_sale_id_idx`(`sale_id`),
    INDEX `customer_deposits_closed_at_idx`(`closed_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `deposit_payouts` (
    `id` VARCHAR(36) NOT NULL,
    `deposit_id` VARCHAR(36) NOT NULL,
    `kind` ENUM('refund', 'fee_paid', 'kept') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `paid_on` DATE NOT NULL,
    `channel` ENUM('cash', 'bank_transfer', 'line', 'deposit') NULL,
    `slip_image_url` VARCHAR(500) NULL,
    `notes` VARCHAR(500) NULL,
    `cash_entry_id` VARCHAR(36) NULL,
    `status` ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
    `recorded_by_user_id` VARCHAR(36) NOT NULL,
    `decided_by_user_id` VARCHAR(36) NULL,
    `decided_at` DATETIME(3) NULL,
    `reject_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `deposit_payouts_cash_entry_id_key`(`cash_entry_id`),
    INDEX `deposit_payouts_deposit_id_idx`(`deposit_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `receipts` (
    `id` VARCHAR(36) NOT NULL,
    `receipt_number` VARCHAR(20) NOT NULL,
    `customer_id` VARCHAR(36) NOT NULL,
    `received_on` DATE NOT NULL,
    `total_amount` DECIMAL(12, 2) NOT NULL,
    `balance_after` DECIMAL(12, 2) NULL,
    `issued_by_user_id` VARCHAR(36) NOT NULL,
    `issued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `voided_at` DATETIME(3) NULL,
    `void_reason` VARCHAR(500) NULL,
    `voided_by_user_id` VARCHAR(36) NULL,

    UNIQUE INDEX `receipts_receipt_number_key`(`receipt_number`),
    INDEX `receipts_customer_id_idx`(`customer_id`),
    INDEX `receipts_received_on_idx`(`received_on`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `receipt_items` (
    `id` VARCHAR(36) NOT NULL,
    `receipt_id` VARCHAR(36) NOT NULL,
    `payment_id` VARCHAR(36) NOT NULL,
    `active_payment_id` VARCHAR(36) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `receipt_items_active_payment_id_key`(`active_payment_id`),
    INDEX `receipt_items_receipt_id_idx`(`receipt_id`),
    INDEX `receipt_items_payment_id_idx`(`payment_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `payments_wholesale_bill_id_idx` ON `payments`(`wholesale_bill_id`);

-- CreateIndex
CREATE INDEX `payments_deposit_id_idx` ON `payments`(`deposit_id`);

-- CreateIndex
CREATE INDEX `sales_wholesale_bill_id_idx` ON `sales`(`wholesale_bill_id`);

-- CreateIndex
CREATE INDEX `tax_invoices_wholesale_bill_id_idx` ON `tax_invoices`(`wholesale_bill_id`);

-- AddForeignKey
ALTER TABLE `sales` ADD CONSTRAINT `sales_wholesale_bill_id_fkey` FOREIGN KEY (`wholesale_bill_id`) REFERENCES `wholesale_bills`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wholesale_bills` ADD CONSTRAINT `wholesale_bills_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wholesale_bills` ADD CONSTRAINT `wholesale_bills_sold_by_user_id_fkey` FOREIGN KEY (`sold_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_deposits` ADD CONSTRAINT `customer_deposits_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_deposits` ADD CONSTRAINT `customer_deposits_motorcycle_id_fkey` FOREIGN KEY (`motorcycle_id`) REFERENCES `motorcycles`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_deposits` ADD CONSTRAINT `customer_deposits_sale_id_fkey` FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_deposits` ADD CONSTRAINT `customer_deposits_created_by_user_id_fkey` FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `deposit_payouts` ADD CONSTRAINT `deposit_payouts_deposit_id_fkey` FOREIGN KEY (`deposit_id`) REFERENCES `customer_deposits`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `deposit_payouts` ADD CONSTRAINT `deposit_payouts_cash_entry_id_fkey` FOREIGN KEY (`cash_entry_id`) REFERENCES `cash_entries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `deposit_payouts` ADD CONSTRAINT `deposit_payouts_recorded_by_user_id_fkey` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `deposit_payouts` ADD CONSTRAINT `deposit_payouts_decided_by_user_id_fkey` FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_issued_by_user_id_fkey` FOREIGN KEY (`issued_by_user_id`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_voided_by_user_id_fkey` FOREIGN KEY (`voided_by_user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipt_items` ADD CONSTRAINT `receipt_items_receipt_id_fkey` FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `receipt_items` ADD CONSTRAINT `receipt_items_payment_id_fkey` FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_wholesale_bill_id_fkey` FOREIGN KEY (`wholesale_bill_id`) REFERENCES `wholesale_bills`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_deposit_id_fkey` FOREIGN KEY (`deposit_id`) REFERENCES `customer_deposits`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_wholesale_bill_id_fkey` FOREIGN KEY (`wholesale_bill_id`) REFERENCES `wholesale_bills`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

