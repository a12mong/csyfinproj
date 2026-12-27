-- What was read from a photo of a delivery note, kept so that staff only have to look
-- at what was not read clearly, beside a picture of that very cell.
ALTER TABLE `delivery_note_bikes`
  ADD COLUMN `doubtful` JSON NULL,
  ADD COLUMN `reading` JSON NULL;

-- The table of a photographed page, cut out and laid straight. It goes with its page.
ALTER TABLE `receiving_files`
  ADD COLUMN `made_from_id` VARCHAR(36) NULL,
  ADD COLUMN `unread` JSON NULL;

CREATE INDEX `receiving_files_made_from_id_idx` ON `receiving_files`(`made_from_id`);

ALTER TABLE `receiving_files` ADD CONSTRAINT `receiving_files_made_from_id_fkey`
  FOREIGN KEY (`made_from_id`) REFERENCES `receiving_files`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
