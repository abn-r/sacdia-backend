-- An inactive coordination zone owns no districts. Free the districts that
-- zones deactivated before this rule still hold (the unique index on active
-- district links otherwise keeps them locked).
UPDATE coordination_zone_districts zd
SET active = false, modified_at = now()
FROM coordination_zones z
WHERE zd.zone_id = z.zone_id AND z.active = false AND zd.active = true;
