-- Packrat schema, version 9: comments on items and lists, warnings on items.
--
--   Items.Comments   anything worth remembering about the item itself, whatever
--                    list it is on ("the blue one is the newer of the two").
--   Items.Warnings   something to be careful of wherever the item goes
--                    ("Prohibited in carry-on baggage"): a list draws an item
--                    that has one in red, with the text to hand.
--   Lists.Comments   notes about the list as a whole, read and written beside
--                    it ("booked for the 14th; the car needs its roof box").
--
-- All three are optional, and empty for every row there is: nothing else is
-- touched. (An entry's own Notes, on List_Contents, are as they were: they
-- are about that item on that list.)

ALTER TABLE Items
    ADD COLUMN Comments varchar(2000),                                       -- [+]
    ADD COLUMN Warnings varchar(255);                                        -- [+]
ALTER TABLE Lists
    ADD COLUMN Comments varchar(4000);                                       -- [+]
