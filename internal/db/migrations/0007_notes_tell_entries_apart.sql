-- Packrat schema, version 7: an entry's notes tell it apart.
--
-- Until now an item was in a place on a list at most once: one row per list,
-- container and item (UN_List_Contents). From here on the notes count too,
-- so the same item can be in the same place more than once as long as the
-- entries' notes differ: "Socks" with the notes "wool" and "Socks" with the
-- notes "cotton" both in the suitcase, or one pair with notes and one
-- without.
--
-- Notes are compared exactly as they are stored ("Wool" and "wool" are
-- different notes; the store keeps no notes as null, never as ""), and
-- NULLS NOT DISTINCT still: two entries of an item in one place that both
-- have no notes clash, as two with the same notes do.
--
-- What does not change:
--
--   - The compartment still does not count: the same item with the same notes
--     in two compartments of one container is still a clash.
--   - A container is still on a list at most once, whatever its notes (the
--     store keeps that rule: internal/store/contents.go).
--
-- Every row already there is unique under the old key, so it is unique under
-- the new one: nothing is touched but the constraint.

ALTER TABLE List_Contents
    DROP CONSTRAINT UN_List_Contents,
    ADD CONSTRAINT UN_List_Contents UNIQUE NULLS NOT DISTINCT (List_ID, Container_ID, Item_ID, Notes);
