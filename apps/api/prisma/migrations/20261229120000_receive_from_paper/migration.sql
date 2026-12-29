-- Bikes are received from the photo of the delivery note. Scanning them, or taking a
-- picture of each, can be left out.

-- `document`: taken over from the delivery note, nobody compared it with the bike.
-- `missing`: staff said that a bike on the paper was not on the truck.
ALTER TABLE `delivery_note_bikes`
  MODIFY `scan_method` ENUM('camera', 'scanner', 'manual', 'document') NULL,
  ADD COLUMN `missing` BOOLEAN NOT NULL DEFAULT false;

-- The photo is now required. Notes begun before that go on without one.
ALTER TABLE `delivery_notes` ADD COLUMN `photo_optional` BOOLEAN NOT NULL DEFAULT false;
UPDATE `delivery_notes` SET `photo_optional` = true WHERE `bike_scan` = true AND `status` = 'pending';
