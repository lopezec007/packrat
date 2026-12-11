-- Packrat schema, version 8: categories for lists.
--
-- A list can be put in a category of the owner's own making ("Trips",
-- "Camping", "Work"), which is how the Lists page groups them. A list is in
-- one category or in none; the category says nothing about what is on it.
--
-- List_Categories is a table like Item_Categories: a name, unique. Deleting a
-- category does not delete its lists: they go back to being in none.
--
-- Every list there is starts in no category: nothing else is touched.

CREATE TABLE List_Categories (                                               -- [+]
    ID   smallserial  NOT NULL,
    Name varchar(127) NOT NULL,                      -- e.g. "Trips", "Camping"
    CONSTRAINT PK_List_Categories PRIMARY KEY (ID),
    CONSTRAINT UN_List_Categories UNIQUE (Name)
);

ALTER TABLE Lists
    ADD COLUMN List_Category_ID smallint,                                    -- [+] null = in no category
    ADD CONSTRAINT FK_Lists_List_Category_ID FOREIGN KEY (List_Category_ID) REFERENCES List_Categories (ID) ON DELETE SET NULL;
CREATE INDEX IX_Lists_List_Category_ID ON Lists (List_Category_ID);          -- [+]
