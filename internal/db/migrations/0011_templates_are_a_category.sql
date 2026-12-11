-- Packrat schema, version 11: templates are a list category.
--
-- Until now a list said whether it was a template (Lists.Is_Template, as
-- spec.md has it), and the flag did two things: the Lists page set the
-- templates apart, and a list made from a template kept its statuses. At
-- the owner's request the flag goes. The categories of 0008 group lists
-- already, so a category named "Template" says the same thing, and a list
-- made from other lists starts every entry at the default status, whatever
-- it was made from.
--
-- Every list that was a template goes into that category: one already
-- there whose name is "Template" in any case (the first made, if there are
-- several), or a new one. A template that was in another category leaves
-- it, since a list is in one category and being a template was the
-- stronger grouping. When no list is a template, no category is made.
--
-- Then the column goes. (List_Contents.Status_ID is as it was: on every list
-- it is the entry's status, and nothing reads it as a default any more.)

INSERT INTO List_Categories (Name)
SELECT 'Template'
WHERE EXISTS (SELECT 1 FROM Lists WHERE Is_Template)
  AND NOT EXISTS (SELECT 1 FROM List_Categories WHERE lower(Name) = 'template');

UPDATE Lists
SET List_Category_ID = (SELECT min(ID) FROM List_Categories WHERE lower(Name) = 'template')
WHERE Is_Template;

ALTER TABLE Lists
    DROP COLUMN Is_Template;                                                 -- [-]
