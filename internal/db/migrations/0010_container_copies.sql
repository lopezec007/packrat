-- 0.8.0: a container can be on a list more than once, each copy with what
-- is packed inside it.
--
-- Until now an entry said which container it is in by the container's item
-- (Container_ID, as spec.md has it), so "inside the Packing Cube" could only
-- mean one place: a container was on a list once. From here on an entry also
-- says which *entry* it is inside (Parent_ID: the container's own row on the
-- same list), so two packing cubes on one list each hold their own things.
--
--   Parent_ID        the entry this one is inside; null = the top level.
--                    Container_ID stays, and is always that entry's item:
--                    FK_List_Contents_Parent_ID holds the three together (the
--                    parent is on the same list and is that item), and
--                    CK_List_Contents_Parent makes them null together.
--   UN_List_Contents an item is in one place once for each of its notes, as
--                    before, but the place is now the entry it is inside,
--                    not the container's item: socks can be in both cubes.
--
-- The copies of a container on one list are told apart by their notes (no
-- two of them have the same notes, wherever on the list they are). That
-- spans rows of another table (Items.Is_Container), so the store keeps it
-- (internal/store/contents.go), as it keeps "no circles".
--
-- Every entry already there is inside the one copy of its container that the
-- list has: Parent_ID is filled in from it, and nothing else changes. (An
-- entry whose container is not on its list, which the store has never
-- allowed, goes to the top level.)

ALTER TABLE List_Contents
    ADD COLUMN Parent_ID int;                                                    -- [+]

UPDATE List_Contents c
SET Parent_ID = (SELECT min(p.ID) FROM List_Contents p WHERE p.List_ID = c.List_ID AND p.Item_ID = c.Container_ID)
WHERE c.Container_ID IS NOT NULL;

UPDATE List_Contents
SET Container_ID = NULL, Compartment_ID = NULL
WHERE Container_ID IS NOT NULL AND Parent_ID IS NULL;

ALTER TABLE List_Contents
    -- What FK_List_Contents_Parent_ID points at: an entry together with its
    -- list and its item.
    ADD CONSTRAINT UN_List_Contents_Entry UNIQUE (ID, List_ID, Item_ID),         -- [+]
    ADD CONSTRAINT FK_List_Contents_Parent_ID FOREIGN KEY (Parent_ID, List_ID, Container_ID)
        REFERENCES List_Contents (ID, List_ID, Item_ID),                         -- [+]
    ADD CONSTRAINT CK_List_Contents_Parent CHECK ((Parent_ID IS NULL) = (Container_ID IS NULL)),   -- [+]
    DROP CONSTRAINT UN_List_Contents,
    ADD CONSTRAINT UN_List_Contents UNIQUE NULLS NOT DISTINCT (List_ID, Parent_ID, Item_ID, Notes);   -- [~]

CREATE INDEX IX_List_Contents_Parent_ID ON List_Contents (Parent_ID);            -- [+]
