-- Packrat schema, version 14: a linked list has a place on the list that
-- links it, and a list can be a container.
--
-- At the owner's request ("put a linked list inside a container in the
-- linking list ... assign a container as the list's top-level item. This
-- avoids an extra level of nesting with linked lists such as first aid
-- kits"):
--
--   List_Links.Parent_ID       where on the linking list the linked list is
--                              shown: inside that entry of the linking list
--                              (List_ID's own entry, whose item is a
--                              container); null = the top level.
--   List_Links.Compartment_ID  and in which of that container's compartments;
--                              null = in none (always null at the top level).
--   Lists.Root_Content_ID      the list's own top-level container: one of its
--                              entries, at the top level, whose item is a
--                              container. It says the list *is* that container
--                              and what goes in it (a first aid kit), so that
--                              where the list is linked the container can be
--                              drawn in place of a box for the list. Null =
--                              none.
--
-- The foreign keys hold the entry to the right list (an entry of the linking
-- list, an entry of the list itself: UN_List_Contents_List is what they point
-- at). That the entry's item is a container, that a link's compartment is
-- one of its container's and that the list's container is at the top level
-- span rows of other tables (Items.Is_Container, Compartments.Item_ID, the
-- entry's Parent_ID), so the store keeps them (internal/store/links.go,
-- lists.go), as it keeps the rules for entries.
--
-- Neither column ever loses a link or a list: when the entry goes, the store
-- moves the links placed in it first (to the top level, or to where the
-- container's kept contents go), and ON DELETE SET NULL (the entry's column
-- alone) is the backstop that leaves a link at the top level, and a list with
-- no container, whoever deletes the entry. A compartment that is deleted
-- leaves the links in it in their container, in no compartment, as it leaves
-- the entries in it.
--
-- Every link there is starts at the top level, and every list with no
-- container: nothing else is touched.

ALTER TABLE List_Contents
    -- What FK_List_Links_Parent_ID and FK_Lists_Root_Content_ID point at: an
    -- entry together with its list.
    ADD CONSTRAINT UN_List_Contents_List UNIQUE (ID, List_ID);                  -- [+]

ALTER TABLE List_Links
    ADD COLUMN Parent_ID      int,                                              -- [+] null = the top level of the linking list
    ADD COLUMN Compartment_ID int,                                              -- [+] null = in no particular compartment
    ADD CONSTRAINT FK_List_Links_Parent_ID FOREIGN KEY (Parent_ID, List_ID)
        REFERENCES List_Contents (ID, List_ID) ON DELETE SET NULL (Parent_ID),   -- [+]
    ADD CONSTRAINT FK_List_Links_Compartment_ID FOREIGN KEY (Compartment_ID)
        REFERENCES Compartments (ID) ON DELETE SET NULL;                         -- [+]
CREATE INDEX IX_List_Links_Parent_ID ON List_Links (Parent_ID);                 -- [+]
CREATE INDEX IX_List_Links_Compartment_ID ON List_Links (Compartment_ID);       -- [+]

ALTER TABLE Lists
    ADD COLUMN Root_Content_ID int,                                             -- [+] null = none
    ADD CONSTRAINT FK_Lists_Root_Content_ID FOREIGN KEY (Root_Content_ID, ID)
        REFERENCES List_Contents (ID, List_ID) ON DELETE SET NULL (Root_Content_ID);   -- [+]
CREATE INDEX IX_Lists_Root_Content_ID ON Lists (Root_Content_ID);               -- [+]
