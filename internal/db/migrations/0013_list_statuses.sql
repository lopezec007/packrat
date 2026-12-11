-- Packrat schema, version 13: statuses for lists.
--
-- A list can be given a status of the owner's own making ("In-Progress",
-- "Final"), which says how far along the list as a whole is. These are not
-- the statuses of the entries on a list (Statuses): a list has one status or
-- none, and it says nothing about what is on it.
--
-- List_Statuses is a table like List_Categories, with an icon and a colour as
-- Item_Categories has them (named as in Material Design Icons; six hex digits
-- without the "#"); either may be left out. Deleting a status does not delete
-- its lists: they go back to having none.
--
-- Every list there is starts with no status: nothing else is touched.

CREATE TABLE List_Statuses (                                                 -- [+]
    ID    smallserial  NOT NULL,
    Name  varchar(127) NOT NULL,                     -- e.g. "In-Progress", "Final"
    Icon  varchar(64),                               -- a Material Design Icons name, e.g. "progress-clock"; null = none
    Color char(6),                                   -- hex colour code without the "#" for the icon: "2e8540"; null = the text colour
    CONSTRAINT PK_List_Statuses PRIMARY KEY (ID),
    CONSTRAINT UN_List_Statuses UNIQUE (Name),
    CONSTRAINT CK_List_Statuses_Icon CHECK (Icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    CONSTRAINT CK_List_Statuses_Color CHECK (Color ~ '^[0-9a-f]{6}$')
);

ALTER TABLE Lists
    ADD COLUMN List_Status_ID smallint,                                      -- [+] null = no status
    ADD CONSTRAINT FK_Lists_List_Status_ID FOREIGN KEY (List_Status_ID) REFERENCES List_Statuses (ID) ON DELETE SET NULL;
CREATE INDEX IX_Lists_List_Status_ID ON Lists (List_Status_ID);              -- [+]
