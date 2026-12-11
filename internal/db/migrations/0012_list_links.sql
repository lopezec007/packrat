-- Packrat schema, version 12: a list can link other lists.
--
-- Until now a list could take what other lists have only by copying it (a
-- list made from others, or an import), and from then on the copy went its
-- own way. At the owner's request a list can also link another list: what
-- the linked list has is shown on the linking list as it is on the linked
-- one, now and after every change there, and nothing of it is copied. Only
-- where each of those entries stands on the linking list is its own: a
-- status, and notes, that the linked list knows nothing about. (Packed for
-- this trip is not packed for every trip the toiletries go on.)
--
--   List_Links         the lists a list links directly. Links are followed
--                      further (a list shows what the lists it links link),
--                      so links may go round in a circle: the store follows
--                      each list once and never shows a list on itself.
--   List_Link_Entries  a linked entry's status and notes on a list that
--                      links it, through any number of links. No row, or a
--                      null status, is the default status (the first, as for
--                      a new entry); null notes show the entry's own notes.
--
-- Both go with either list (and an entry's row with the entry) when it is
-- deleted. Nothing that is there changes: no list links another yet.

CREATE TABLE List_Links (                                                    -- [+]
    List_ID        smallint NOT NULL,                -- the list that links
    Source_List_ID smallint NOT NULL,                -- the list it links
    CONSTRAINT PK_List_Links PRIMARY KEY (List_ID, Source_List_ID),
    CONSTRAINT FK_List_Links_List_ID FOREIGN KEY (List_ID) REFERENCES Lists (ID) ON DELETE CASCADE,
    CONSTRAINT FK_List_Links_Source_List_ID FOREIGN KEY (Source_List_ID) REFERENCES Lists (ID) ON DELETE CASCADE,
    CONSTRAINT CK_List_Links_Source CHECK (List_ID <> Source_List_ID)    -- a list does not link itself
);
CREATE INDEX IX_List_Links_Source_List_ID ON List_Links (Source_List_ID);   -- [+]

CREATE TABLE List_Link_Entries (                                             -- [+]
    List_ID    smallint     NOT NULL,                -- the list that links the entry's list
    Content_ID int          NOT NULL,                -- the entry, on the list linked
    Status_ID  smallint,                             -- null = the default status
    Notes      varchar(255),                         -- null = the entry's own notes
    CONSTRAINT PK_List_Link_Entries PRIMARY KEY (List_ID, Content_ID),
    CONSTRAINT FK_List_Link_Entries_List_ID FOREIGN KEY (List_ID) REFERENCES Lists (ID) ON DELETE CASCADE,
    CONSTRAINT FK_List_Link_Entries_Content_ID FOREIGN KEY (Content_ID) REFERENCES List_Contents (ID) ON DELETE CASCADE,
    CONSTRAINT FK_List_Link_Entries_Status_ID FOREIGN KEY (Status_ID) REFERENCES Statuses (ID)
);
CREATE INDEX IX_List_Link_Entries_Content_ID ON List_Link_Entries (Content_ID);   -- [+]
CREATE INDEX IX_List_Link_Entries_Status_ID ON List_Link_Entries (Status_ID);     -- [+]
