-- Packrat schema, version 5: storage locations become items.
--
-- Where an item is kept when it is not in use was a row of its own table,
-- Storage_Locations ("Hall Bathroom", "Garage Shelf A"), and every item had
-- exactly one (Items.Storage_Location_ID). From here on a place is simply an
-- item flagged Is_Container, and an item can be kept in any number of them,
-- or in none: Item_Storage lists, for each item, the container items it is
-- stored in. A bin kept on a shelf is stored there in the same way.
--
-- This file is also the one-off conversion of the data. It runs by itself
-- when the new version of the service starts (after the schema has been
-- dumped to the backup directory), in one transaction: if any statement
-- fails, nothing has changed. What it does to the rows that are there:
--
--   1. Each storage location becomes an item. If an item already has the
--      location's name (in any mix of upper and lower case), that item is
--      the place from now on, and is marked as a container. Otherwise a new
--      item is made with the location's name, marked as a container, in the
--      category "Storage Locations" (made for them, if no category of that
--      name exists yet). A location that no item used becomes an item all
--      the same.
--   2. Every item is stored in the item its location became (unless that
--      is the item itself: nothing is stored in itself), except where that
--      would make a circle: an item "Bin" kept in the location "Garage" and
--      an item "Garage" kept in "Bin" are then both stored nowhere (which can
--      only happen where items have the names of locations).
--   3. Items.Storage_Location_ID, its index and Storage_Locations go.
--
-- Nothing else changes: no list, entry, category or status is touched, and
-- an item's own name, category and container flag stay as they were (but for
-- the items that become places, which are marked as containers).
--
-- (An existing item that takes a location's place and was on one list more
-- than once is marked as a container all the same: nothing is inside it on
-- any list yet, so every list reads as before.)


-- ---------------------------------------------------------------------------
-- 1. Which item each storage location becomes
-- ---------------------------------------------------------------------------
-- A working column, gone with the table at the end.
ALTER TABLE Storage_Locations ADD COLUMN Item_ID int;

-- An item of the same name, if there is one. Names of items are unique as
-- written, so "Garage" and "garage" can both be items: the one written
-- exactly as the location is preferred, then the oldest.
UPDATE Storage_Locations s SET Item_ID = (
    SELECT i.ID FROM Items i
    WHERE lower(i.Name) = lower(s.Name)
    ORDER BY i.Name = s.Name DESC, i.ID
    LIMIT 1
);

-- The category for the places that are new items (only made when there are
-- some, and only when there is no category of that name yet).
INSERT INTO Item_Categories (Name)
SELECT 'Storage Locations'
WHERE EXISTS (SELECT 1 FROM Storage_Locations WHERE Item_ID IS NULL)
  AND NOT EXISTS (SELECT 1 FROM Item_Categories WHERE lower(Name) = 'storage locations');

-- Items.Storage_Location_ID is still there (step 2 reads it), and a new item
-- has no location: the column may be empty until it goes.
ALTER TABLE Items ALTER COLUMN Storage_Location_ID DROP NOT NULL;

-- The other locations become new items, in that category.
INSERT INTO Items (Item_Category_ID, Name, Is_Container)
SELECT (SELECT c.ID FROM Item_Categories c WHERE lower(c.Name) = 'storage locations' ORDER BY c.Name = 'Storage Locations' DESC, c.ID LIMIT 1),
       s.Name, true
FROM Storage_Locations s
WHERE s.Item_ID IS NULL
ORDER BY s.ID;

UPDATE Storage_Locations s SET Item_ID = i.ID
FROM Items i
WHERE s.Item_ID IS NULL AND i.Name = s.Name;

-- Every place is a container (the existing items that became places too).
UPDATE Items SET Is_Container = true
WHERE ID IN (SELECT Item_ID FROM Storage_Locations) AND NOT Is_Container;


-- ---------------------------------------------------------------------------
-- 2. Item_Storage: which containers each item is stored in
-- ---------------------------------------------------------------------------
-- What FK_Item_Storage_Container_ID points at: an item together with its
-- container flag.
ALTER TABLE Items ADD CONSTRAINT UN_Items_Container UNIQUE (ID, Is_Container);

CREATE TABLE Item_Storage (
    Item_ID      int  NOT NULL,                      -- the item that is stored
    Container_ID int  NOT NULL,                      -- the container item it is stored in: a place ("Hall Closet") or a bin
    -- Always true: together with Container_ID it must name a container in
    -- Items (FK_Item_Storage_Container_ID), so only a container can be a place
    -- to store things, and an item that things are stored in cannot stop
    -- being a container while they are.
    Is_Container bool NOT NULL DEFAULT true,
    CONSTRAINT PK_Item_Storage PRIMARY KEY (Item_ID, Container_ID),
    -- An item's places go when the item does.
    CONSTRAINT FK_Item_Storage_Item_ID FOREIGN KEY (Item_ID) REFERENCES Items (ID) ON DELETE CASCADE,
    -- A place cannot be deleted while things are stored in it (they are
    -- moved or taken out of it first).
    CONSTRAINT FK_Item_Storage_Container_ID FOREIGN KEY (Container_ID, Is_Container) REFERENCES Items (ID, Is_Container),
    CONSTRAINT CK_Item_Storage_Is_Container CHECK (Is_Container),
    CONSTRAINT CK_Item_Storage_Container CHECK (Container_ID <> Item_ID)   -- nothing is stored in itself
);
CREATE INDEX IX_Item_Storage_Container_ID ON Item_Storage (Container_ID);

-- Every item is stored where it was, now an item. (Not an item that took a
-- location's place in itself: an item "Garage" kept in the location "Garage".)
INSERT INTO Item_Storage (Item_ID, Container_ID)
SELECT i.ID, s.Item_ID
FROM Items i
JOIN Storage_Locations s ON s.ID = i.Storage_Location_ID
WHERE i.ID <> s.Item_ID;

-- No circles (the service refuses to make one, and so does not expect one).
-- Up lists every item with every place above it: where it is stored, where
-- that is stored, and so on. A row whose place has the item above it is on
-- a circle, and goes. (Each item has one place here, so this is short.)
WITH RECURSIVE Up (Item_ID, Above_ID) AS (
    SELECT Item_ID, Container_ID FROM Item_Storage
    UNION
    SELECT u.Item_ID, s.Container_ID FROM Up u JOIN Item_Storage s ON s.Item_ID = u.Above_ID
)
DELETE FROM Item_Storage s
WHERE EXISTS (SELECT 1 FROM Up u WHERE u.Item_ID = s.Container_ID AND u.Above_ID = s.Item_ID);


-- ---------------------------------------------------------------------------
-- 3. The old column and table go
-- ---------------------------------------------------------------------------
DROP INDEX IX_Items_Storage_Location_ID;
ALTER TABLE Items DROP COLUMN Storage_Location_ID;   -- and FK_Items_Storage_Location_ID with it
DROP TABLE Storage_Locations;
