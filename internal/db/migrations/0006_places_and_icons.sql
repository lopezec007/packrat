-- Packrat schema, version 6: storing things in a compartment; categories
-- with an icon and a colour.
--
-- 1. An item can be stored in a particular compartment of a container
--    ("Suitcase › Mesh Pocket"), not only in the container as a whole. It is
--    still one row of Item_Storage per container: an item is stored in a
--    container at most once, in at most one of its compartments (the place
--    of a thing inside a bag is one pocket). Item_Storage.Compartment_ID is
--    null for "in the container, in no compartment in particular", which is
--    what every row that is already there says: they are left as they are.
--
--    A compartment that is deleted leaves what was stored in it stored in its
--    container, in no compartment (as a deleted compartment leaves the list
--    entries in it in the container). One that is renamed is simply shown by
--    its new name: rows point at it, not at its name.
--
-- 2. A category can carry an icon (named as in Material Design Icons, the set
--    built into the service: "bag-personal") and a colour to draw it in, shown
--    beside the names of its items. Either may be left out (null, as every
--    category that is already there has them): then nothing is shown.

ALTER TABLE Item_Storage
    ADD COLUMN Compartment_ID int,                   -- null = in the container, in no particular compartment
    -- The compartment must be one of the container's: the pair
    -- (Compartment_ID, Container_ID) has to exist in Compartments
    -- (UN_Compartments_Item). Deleting the compartment empties this column
    -- alone, leaving the item stored in the container.
    ADD CONSTRAINT FK_Item_Storage_Compartment_ID FOREIGN KEY (Compartment_ID, Container_ID)
        REFERENCES Compartments (ID, Item_ID) ON DELETE SET NULL (Compartment_ID);

CREATE INDEX IX_Item_Storage_Compartment_ID ON Item_Storage (Compartment_ID);

ALTER TABLE Item_Categories
    ADD COLUMN Icon  varchar(64),                    -- a Material Design Icons name, e.g. "tshirt-crew"; null = none
    ADD COLUMN Color char(6),                        -- hex colour code without the "#" for the icon: "2e8540"; null = the text colour
    ADD CONSTRAINT CK_Item_Categories_Icon CHECK (Icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    ADD CONSTRAINT CK_Item_Categories_Color CHECK (Color ~ '^[0-9a-f]{6}$');
