-- Indexes for what the screens read most, each measured on five years of made-up
-- data: installments by due date (what is due soon, the dashboard, the monthly
-- figures), and payments with the newest first. No data is changed.

-- CreateIndex
CREATE INDEX `installments_status_due_date_idx` ON `installments`(`status`, `due_date`);

-- CreateIndex
CREATE INDEX `installments_due_date_idx` ON `installments`(`due_date`);

-- DropIndex: the first of the two above does its work too
DROP INDEX `installments_status_idx` ON `installments`;

-- CreateIndex
CREATE INDEX `payments_payment_date_created_at_idx` ON `payments`(`payment_date` DESC, `created_at` DESC);

-- CreateIndex
CREATE INDEX `payments_created_at_idx` ON `payments`(`created_at` DESC);
