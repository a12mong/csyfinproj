-- AlterTable
-- Sales made before this keep "false": without an amount nobody can tell whether a
-- commission is still to come. Staff put those that wait on the list from the sale's page
ALTER TABLE `sales` ADD COLUMN `commission_awaited` BOOLEAN NOT NULL DEFAULT false;
