-- The choice between ค.ศ. and พ.ศ. now goes for papers and reports only; everything
-- else is CE (26/12/2026). The stored one was the seed's พ.ศ. and was made for the
-- screens, so papers start at ค.ศ. too, until someone picks พ.ศ. in the settings.
DELETE FROM `system_settings` WHERE `key` = 'date_format';
