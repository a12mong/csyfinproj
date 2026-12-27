-- Pictures of the barcode label of a bike, taken while it is received. They belong
-- to the bike's row on the note as well as to the note.
ALTER TABLE `receiving_files` ADD COLUMN `delivery_note_bike_id` VARCHAR(36) NULL;

CREATE INDEX `receiving_files_delivery_note_bike_id_idx` ON `receiving_files`(`delivery_note_bike_id`);

ALTER TABLE `receiving_files` ADD CONSTRAINT `receiving_files_delivery_note_bike_id_fkey`
  FOREIGN KEY (`delivery_note_bike_id`) REFERENCES `delivery_note_bikes`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
