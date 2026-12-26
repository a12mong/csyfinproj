-- Dates are day/month/year with the CE year everywhere (26/12/2026), so the
-- choice between พ.ศ. and ค.ศ. is gone. The stored one is no longer read.
DELETE FROM `system_settings` WHERE `key` = 'date_format';
