-- Packrat schema, version 15: items have owners, and what is one user's own.
--
-- At the owner's request ("allow users to pin lists to the top; should be
-- per-user ... add owners to items (can be left blank) ... stick container
-- and compartment headings to the top of the page ... toggleable per-user"):
--
--   Items.Owner_ID   whose the item is; null = nobody's in particular.
--   List_Pins        the lists each user keeps at the top of the Lists page.
--   User_Prefs       one user's settings, a column each. A user without a row
--                    has the defaults.
--
-- Users are not here. Packrat's sessions run with the search path
-- "packrat, core", so `Users` is the portal's table in its Core schema (an app
-- may read its ID, Name, Color, Is_Virtual and Is_Admin, and point foreign
-- keys at its ID). These are the first of Packrat's that do.
--
-- None of them keeps the portal from deleting a user: their items stay, with
-- no owner, and their pins and preferences go with them. A list that is
-- deleted takes its pins along.
--
-- Every item there is starts with no owner, nothing is pinned, and everyone
-- has the default preferences: nothing else is touched.

ALTER TABLE Items
    ADD COLUMN Owner_ID smallint,                                            -- [+] null = no owner
    ADD CONSTRAINT FK_Items_Owner_ID FOREIGN KEY (Owner_ID) REFERENCES Users (ID) ON DELETE SET NULL;
CREATE INDEX IX_Items_Owner_ID ON Items (Owner_ID);                          -- [+]

CREATE TABLE List_Pins (                                                     -- [+]
    User_ID smallint NOT NULL,
    List_ID smallint NOT NULL,
    CONSTRAINT PK_List_Pins PRIMARY KEY (User_ID, List_ID),
    CONSTRAINT FK_List_Pins_User_ID FOREIGN KEY (User_ID) REFERENCES Users (ID) ON DELETE CASCADE,
    CONSTRAINT FK_List_Pins_List_ID FOREIGN KEY (List_ID) REFERENCES Lists (ID) ON DELETE CASCADE
);
CREATE INDEX IX_List_Pins_List_ID ON List_Pins (List_ID);                    -- [+]

CREATE TABLE User_Prefs (                                                    -- [+]
    User_ID         smallint NOT NULL,
    Sticky_Headings bool     NOT NULL DEFAULT true,  -- a list's container and compartment headings stay at the top of the page
    CONSTRAINT PK_User_Prefs PRIMARY KEY (User_ID),
    CONSTRAINT FK_User_Prefs_User_ID FOREIGN KEY (User_ID) REFERENCES Users (ID) ON DELETE CASCADE
);
