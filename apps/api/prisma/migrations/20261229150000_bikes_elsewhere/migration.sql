-- Bikes that were read from this page but are in stock or on another open note already.
-- They are not on the note's list, so it has to say where they are.
ALTER TABLE `receiving_files` ADD COLUMN `elsewhere` JSON NULL;
