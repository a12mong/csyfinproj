-- A selling price is set for each bike by the shop's owner, after it entered stock
ALTER TABLE `motorcycles` MODIFY `selling_price` DECIMAL(12, 2) NULL;
-- so a receiving note no longer has one
ALTER TABLE `delivery_note_bikes` DROP COLUMN `selling_price`;

-- CreateTable
CREATE TABLE `bike_cards` (
    `id` VARCHAR(36) NOT NULL,
    `model_version` VARCHAR(50) NOT NULL,
    `brand` VARCHAR(100) NOT NULL,
    `model` VARCHAR(255) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `bike_cards_model_version_key`(`model_version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The first cards come from the bikes the shop already had: for each SKU what
-- the newest bike says
INSERT INTO `bike_cards` (`id`, `model_version`, `brand`, `model`, `updated_at`)
SELECT UUID(), `model_version`, `brand`, `model`, CURRENT_TIMESTAMP(3)
FROM (
  SELECT `model_version`, `brand`, `model`,
    ROW_NUMBER() OVER (PARTITION BY `model_version` ORDER BY `created_at` DESC, `id`) AS nth
  FROM `motorcycles`
  WHERE `model_version` <> '' AND `model` <> ''
) newest
WHERE nth = 1;

-- Three new rights.
-- inventory.edit_card: whoever approved bikes into stock wrote their model names, and keeps doing so.
INSERT INTO `role_permissions` (`id`, `role_id`, `page`, `action`, `allow`)
SELECT UUID(), `role_id`, 'inventory', 'edit_card', `allow`
FROM `role_permissions` WHERE `page` = 'receiving' AND `action` = 'approve';

-- inventory.edit_cost_price: until now whoever saw a cost could also change it.
INSERT INTO `role_permissions` (`id`, `role_id`, `page`, `action`, `allow`)
SELECT UUID(), `role_id`, 'inventory', 'edit_cost_price', `allow`
FROM `role_permissions` WHERE `page` = 'inventory' AND `action` = 'view_cost_price';

-- inventory.set_selling_price goes to nobody: the Admin role, which has every
-- right, is the owner's. Others get it in ตั้งค่า > Role และสิทธิ์.
