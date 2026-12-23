-- Made-up data for development and the end-to-end tests: a small library and
-- a few lists. Loaded by `make demo` (cmd/devtool) into a scratch database
-- whose name ends in _dev, _test or _e2e; never into the real one.
--
-- Rows are written by name and joined to their IDs, so the file reads like
-- the lists it describes. The check at the end fails the load if a name is
-- misspelt (a row that joins to nothing would otherwise vanish silently).

-- The users are the portal's (schema core, which the search path reaches;
-- in a scratch database one role owns both schemas, so they can be put there
-- from here). They are who is asking (make run and the end-to-end tests:
-- -dev-user Alex), whose an item is, and who has pinned a list (both below).
INSERT INTO Users (Name, Color, Is_Admin) VALUES ('Alex', '#4e79a7', true), ('Jordan', '#f28e2b', false);

INSERT INTO Item_Categories (Name) VALUES
    ('Bags'), ('Camp'), ('Clothing'), ('Documents'), ('Electronics'), ('Food & Kitchen'), ('Hygiene'),
    ('Storage Locations'), ('Vehicle');

-- Most categories carry an icon (Material Design Icons) and a colour; one has
-- an icon without a colour, and one neither, as a category starts out.
UPDATE Item_Categories c SET Icon = v.icon, Color = v.color
FROM (VALUES ('Bags', 'bag-personal', '8e5b3a'), ('Camp', 'tent', '2e7d32'), ('Clothing', 'tshirt-crew', '1e88e5'),
             ('Documents', 'passport', '6d4c41'), ('Electronics', 'power-plug', 'f9a825'), ('Food & Kitchen', 'silverware-fork-knife', 'e65100'),
             ('Hygiene', 'toothbrush', '00897b'), ('Storage Locations', 'archive', NULL)) v (name, icon, color)
WHERE c.Name = v.name;

-- The places things are kept are items too (containers), and each item is
-- stored in any number of them (places: none, one, or several). A place can
-- be kept in another (the shelves are in the garage), and so can a bag or a
-- bin (the mess kit lives in the camp bin), and a place can be one
-- compartment of a container ("Suitcase, Large › Mesh Pocket").
CREATE TEMP TABLE demo_items (name text, cat text, places text[], cont bool);
INSERT INTO demo_items VALUES
    ('Garage',              'Storage Locations', '{}',                                      true),
    ('Garage Shelf A',      'Storage Locations', '{Garage}',                                true),
    ('Garage Shelf B',      'Storage Locations', '{Garage}',                                true),
    ('Bathroom Cabinet',    'Storage Locations', '{}',                                      true),
    ('Bedroom Dresser',     'Storage Locations', '{}',                                      true),
    ('Bottom Desk Drawer',  'Storage Locations', '{}',                                      true),
    ('Driveway',            'Storage Locations', '{}',                                      true),
    ('Hall Closet',         'Storage Locations', '{}',                                      true),
    ('Kitchen Pantry',      'Storage Locations', '{}',                                      true),
    ('Middle TV Cabinet',   'Storage Locations', '{}',                                      true),
    ('Car',                 'Vehicle',        '{Driveway}',                                 true),
    ('Blue Backpack',       'Bags',           '{Hall Closet}',                              true),
    ('Daypack',             'Bags',           '{Hall Closet}',                              true),
    ('Suitcase, Large',     'Bags',           '{Garage Shelf B}',                           true),
    ('Camp Bin',            'Bags',           '{Garage Shelf A}',                           true),
    ('Cooler',              'Food & Kitchen', '{Garage Shelf A}',                           true),
    ('Hygiene Kit',         'Hygiene',        '{Bathroom Cabinet}',                         true),
    ('First Aid Kit',       'Hygiene',        '{Hall Closet,Car}',                          false),
    ('Tent, 3-Person',      'Camp',           '{Garage Shelf A}',                           false),
    ('Sleeping Bag',        'Camp',           '{Garage Shelf A}',                           false),
    ('Sleeping Pad',        'Camp',           '{Garage Shelf A}',                           false),
    ('Lantern, Gas',        'Camp',           '{Camp Bin}',                                 false),
    ('Camp Stove',          'Camp',           '{Camp Bin}',                                 false),
    ('Fuel Canister',       'Camp',           '{Garage Shelf B}',                           false),
    ('Headlamp',            'Camp',           '{Bottom Desk Drawer,Camp Bin}',              false),
    ('Camp Chair',          'Camp',           '{Garage Shelf B}',                           false),
    ('Picnic Blanket',      'Camp',           '{Hall Closet}',                              false),
    ('Frisbee',             'Camp',           '{Hall Closet}',                              false),
    ('Water',               'Food & Kitchen', '{Kitchen Pantry}',                           false),
    ('Water Bottle',        'Food & Kitchen', '{Kitchen Pantry}',                           false),
    ('Snacks',              'Food & Kitchen', '{Kitchen Pantry}',                           false),
    ('Coffee, Ground',      'Food & Kitchen', '{Kitchen Pantry}',                           false),
    ('Mess Kit',            'Food & Kitchen', '{Camp Bin}',                                 false),
    ('Socks',               'Clothing',       '{Bedroom Dresser}',                          false),
    ('T-Shirt',             'Clothing',       '{Bedroom Dresser}',                          false),
    ('Trousers',            'Clothing',       '{Bedroom Dresser}',                          false),
    ('Rain Jacket',         'Clothing',       '{Hall Closet}',                              false),
    ('Down Jacket',         'Clothing',       '{Hall Closet}',                              false),
    ('Wool Hat',            'Clothing',       '{Hall Closet}',                              false),
    ('Gloves',              'Clothing',       '{Hall Closet}',                              false),
    ('Thermal Base Layer',  'Clothing',       '{Bedroom Dresser}',                          false),
    ('Sun Hat',             'Clothing',       '{Hall Closet}',                              false),
    ('Hand Warmers',        'Camp',           '{Garage Shelf B}',                           false),
    ('Toothbrush',          'Hygiene',        '{Bathroom Cabinet}',                         false),
    ('Toothpaste',          'Hygiene',        '{Bathroom Cabinet}',                         false),
    ('Comb',                'Hygiene',        '{Bathroom Cabinet}',                         false),
    ('Sunscreen',           'Hygiene',        '{Bathroom Cabinet,Hygiene Kit}',             false),
    ('Passport',            'Documents',      '{Bottom Desk Drawer}',                       false),
    ('Train Tickets',       'Documents',      '{Bottom Desk Drawer}',                       false),
    ('Phone Charger',       'Electronics',    '{Middle TV Cabinet,Car}',                    false),
    ('Power Adapter, EU',   'Electronics',    '{Middle TV Cabinet,"Suitcase, Large › Mesh Pocket"}', false),
    ('Camera',              'Electronics',    '{Middle TV Cabinet}',                        false),
    ('Power Bank',          'Electronics',    '{Middle TV Cabinet}',                        false);

INSERT INTO Items (Name, Item_Category_ID, Is_Container)
SELECT d.name, c.ID, d.cont
FROM demo_items d
JOIN Item_Categories c ON c.Name = d.cat;

-- Whose some of the things are; the rest are nobody's in particular, as an
-- item starts out.
CREATE TEMP TABLE demo_owners (item text, owner text);
INSERT INTO demo_owners VALUES
    ('Daypack',            'Alex'),
    ('Camera',             'Alex'),
    ('Down Jacket',        'Alex'),
    ('Blue Backpack',      'Jordan'),
    ('Headlamp',           'Jordan'),
    ('Thermal Base Layer', 'Jordan');
UPDATE Items i SET Owner_ID = u.ID
FROM demo_owners d
JOIN Users u ON u.Name = d.owner
WHERE i.Name = d.item;

-- Compartments of some of the containers (the two bags of the Paris list;
-- the others have none, which is the usual case).
CREATE TEMP TABLE demo_compartments (item text, name text);
INSERT INTO demo_compartments VALUES
    ('Daypack',         'Main'),
    ('Daypack',         'Front Pocket'),
    ('Daypack',         'Side Pocket'),
    ('Suitcase, Large', 'Main'),
    ('Suitcase, Large', 'Mesh Pocket');

INSERT INTO Compartments (Item_ID, Name)
SELECT i.ID, d.name
FROM demo_compartments d
JOIN Items i ON i.Name = d.item
ORDER BY d.ctid;   -- keep the order written above

-- Where things are stored ("container › compartment" for a compartment).
INSERT INTO Item_Storage (Item_ID, Container_ID, Compartment_ID)
SELECT i.ID, p.ID, k.ID
FROM demo_items d
CROSS JOIN unnest(d.places) AS place (name)
JOIN Items i ON i.Name = d.name
JOIN Items p ON p.Name = split_part(place.name, ' › ', 1)
LEFT JOIN Compartments k ON k.Item_ID = p.ID AND k.Name = split_part(place.name, ' › ', 2);

INSERT INTO Lists (Name) VALUES
    ('Camping Weekend'),
    ('Cold Weather Add-on'),
    ('Park Day'),
    ('Paris 2027');

-- The categories the Lists page groups them by. The two lists meant to be
-- combined into others are in "Template".
INSERT INTO List_Categories (Name) VALUES ('Outings'), ('Template'), ('Trips');
UPDATE Lists l SET List_Category_ID = c.ID
FROM (VALUES ('Camping Weekend', 'Template'), ('Cold Weather Add-on', 'Template'), ('Park Day', 'Outings'), ('Paris 2027', 'Trips')) AS v(list, category)
JOIN List_Categories c ON c.Name = v.category
WHERE l.Name = v.list;

-- How far along a list is, each status with an icon (Material Design Icons)
-- and a colour. The trip is being worked on and the camping list is done;
-- the other two have no status, as a list starts out.
INSERT INTO List_Statuses (Name, Icon, Color) VALUES
    ('In-Progress', 'progress-pencil', 'f57c00'),
    ('Final', 'check-decagram', '2e7d32');
UPDATE Lists l SET List_Status_ID = s.ID
FROM (VALUES ('Paris 2027', 'In-Progress'), ('Camping Weekend', 'Final')) AS v(list, status)
JOIN List_Statuses s ON s.Name = v.status
WHERE l.Name = v.list;

-- Alex keeps the trip at the top of the Lists page; Jordan has pinned nothing.
INSERT INTO List_Pins (User_ID, List_ID)
SELECT u.ID, l.ID FROM Users u CROSS JOIN Lists l WHERE u.Name = 'Alex' AND l.Name = 'Paris 2027';

-- (n numbers the entries in the order written here; id is the entry's own, given below.)
CREATE TEMP TABLE demo_contents (list text, container text, item text, qty int, unit text, status text, notes text, compartment text, n serial, id int);
INSERT INTO demo_contents VALUES
    -- Camping Weekend (in Template): everything rides in the car.
    ('Camping Weekend', NULL,            'Car',                1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Car',           'Camp Bin',           1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Tent, 3-Person',     1, NULL,    'In Storage Location', 'Check the pole bag is inside'),
    ('Camping Weekend', 'Camp Bin',      'Sleeping Bag',       2, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Sleeping Pad',       2, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Lantern, Gas',       1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Camp Stove',         1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Fuel Canister',      2, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Headlamp',           2, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Camp Bin',      'Mess Kit',           1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Car',           'Cooler',             1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Cooler',        'Water',              8, 'L',     'In Storage Location', NULL),
    ('Camping Weekend', 'Cooler',        'Snacks',             1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Cooler',        'Coffee, Ground',     250, 'g',   'In Storage Location', NULL),
    ('Camping Weekend', 'Car',           'Blue Backpack',      1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Blue Backpack', 'Rain Jacket',        1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Blue Backpack', 'Socks',              3, 'pairs', 'In Storage Location', NULL),
    ('Camping Weekend', 'Blue Backpack', 'T-Shirt',            2, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Blue Backpack', 'Hygiene Kit',        1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Hygiene Kit',   'Toothbrush',         1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Hygiene Kit',   'Toothpaste',         1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Hygiene Kit',   'Comb',               1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Hygiene Kit',   'Sunscreen',          1, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Car',           'Camp Chair',         2, NULL,    'In Storage Location', NULL),
    ('Camping Weekend', 'Car',           'First Aid Kit',      1, NULL,    'In Storage Location', NULL),

    -- Cold Weather Add-on (in Template): loose items to combine with another list.
    ('Cold Weather Add-on', NULL, 'Down Jacket',        1, NULL,    'In Storage Location', NULL),
    ('Cold Weather Add-on', NULL, 'Wool Hat',           1, NULL,    'In Storage Location', NULL),
    ('Cold Weather Add-on', NULL, 'Gloves',             1, 'pairs', 'In Storage Location', NULL),
    ('Cold Weather Add-on', NULL, 'Thermal Base Layer', 2, NULL,    'In Storage Location', NULL),
    ('Cold Weather Add-on', NULL, 'Hand Warmers',       6, NULL,    'In Storage Location', NULL),
    ('Cold Weather Add-on', NULL, 'Socks',              2, 'pairs', 'In Storage Location', 'The thick ones'),

    -- Park Day: one bag, partly packed.
    ('Park Day', NULL,            'Blue Backpack',  1, NULL, 'Packed',              NULL),
    ('Park Day', 'Blue Backpack', 'Water Bottle',   2, NULL, 'Packed',              NULL),
    ('Park Day', 'Blue Backpack', 'Sunscreen',      1, NULL, 'Packed',              NULL),
    ('Park Day', 'Blue Backpack', 'Snacks',         1, NULL, 'In Storage Location', NULL),
    ('Park Day', 'Blue Backpack', 'Frisbee',        1, NULL, 'Missing',             'Last seen in the car boot'),
    ('Park Day', NULL,            'Picnic Blanket', 1, NULL, 'In Storage Location', NULL),
    ('Park Day', NULL,            'Sun Hat',        2, NULL, 'Packed',              NULL),

    -- Paris 2027: a suitcase and a day bag.
    ('Paris 2027', NULL,              'Suitcase, Large',   1, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Suitcase, Large', 'T-Shirt',           5, NULL,    'Packed',              NULL),
    ('Paris 2027', 'Suitcase, Large', 'Trousers',          2, NULL,    'Packed',              NULL),
    ('Paris 2027', 'Suitcase, Large', 'Socks',             6, 'pairs', 'Packed',              NULL),
    ('Paris 2027', 'Suitcase, Large', 'Rain Jacket',       1, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Suitcase, Large', 'Hygiene Kit',       1, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Hygiene Kit',     'Toothbrush',        1, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Hygiene Kit',     'Toothpaste',        1, NULL,    'In Storage Location', 'Travel size'),
    ('Paris 2027', 'Hygiene Kit',     'Comb',              1, NULL,    'Packed',              NULL),
    ('Paris 2027', NULL,              'Daypack',           1, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Daypack',         'Passport',          1, NULL,    'Missing',             'Renewal sent off in March'),
    ('Paris 2027', 'Daypack',         'Train Tickets',     2, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Daypack',         'Phone Charger',     1, NULL,    'Packed',              NULL),
    ('Paris 2027', 'Daypack',         'Power Adapter, EU', 2, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Daypack',         'Camera',            1, NULL,    'In Storage Location', NULL),
    ('Paris 2027', 'Daypack',         'Power Bank',        1, NULL,    'Packed',              NULL),
    ('Paris 2027', 'Daypack',         'Socks',             1, 'pairs', 'Packed',              'Spare pair for the flight');

-- Which compartment of its container an entry is in (most are in none).
CREATE TEMP TABLE demo_placed (list text, container text, item text, compartment text);
INSERT INTO demo_placed VALUES
    ('Paris 2027',      'Suitcase, Large', 'T-Shirt',           'Main'),
    ('Paris 2027',      'Suitcase, Large', 'Trousers',          'Main'),
    ('Paris 2027',      'Suitcase, Large', 'Hygiene Kit',       'Mesh Pocket'),
    ('Paris 2027',      'Daypack',         'Passport',          'Front Pocket'),
    ('Paris 2027',      'Daypack',         'Train Tickets',     'Front Pocket'),
    ('Paris 2027',      'Daypack',         'Camera',            'Main'),
    ('Paris 2027',      'Daypack',         'Power Bank',        'Main');
UPDATE demo_contents d SET compartment = p.compartment
FROM demo_placed p WHERE p.list = d.list AND p.container = d.container AND p.item = d.item;

-- An entry inside a container is inside that container's own entry on the
-- list (Parent_ID), so each entry gets its id first. (Every container here is
-- on a list once, which is what lets its name say which entry.)
UPDATE demo_contents d SET id = v.id
FROM (SELECT o.n, nextval(pg_get_serial_sequence('list_contents', 'id')) AS id
      FROM (SELECT n FROM demo_contents ORDER BY n) o) v
WHERE v.n = d.n;

INSERT INTO List_Contents (ID, List_ID, Parent_ID, Container_ID, Compartment_ID, Item_ID, Quantity, Unit, Status_ID, Notes)
SELECT d.id, l.ID, p.id, c.ID, k.ID, i.ID, d.qty, d.unit, s.ID, d.notes
FROM demo_contents d
JOIN Lists l ON l.Name = d.list
JOIN Items i ON i.Name = d.item
JOIN Statuses s ON s.Name = d.status
LEFT JOIN Items c ON c.Name = d.container
LEFT JOIN demo_contents p ON p.list = d.list AND p.item = d.container
LEFT JOIN Compartments k ON k.Item_ID = c.ID AND k.Name = d.compartment
ORDER BY d.n;

DO $$
BEGIN
    IF (SELECT count(*) FROM Items) <> (SELECT count(*) FROM demo_items) THEN
        RAISE EXCEPTION 'demo-data.sql: an item names a category that does not exist';
    END IF;
    IF (SELECT count(*) FROM Items WHERE Owner_ID IS NOT NULL) <> (SELECT count(*) FROM demo_owners) THEN
        RAISE EXCEPTION 'demo-data.sql: an item given an owner, or the owner, does not exist';
    END IF;
    IF (SELECT count(*) FROM List_Pins) <> 1 THEN
        RAISE EXCEPTION 'demo-data.sql: the list that is pinned, or who pinned it, does not exist';
    END IF;
    IF (SELECT count(*) FROM Item_Storage) <> (SELECT sum(cardinality(places)) FROM demo_items) THEN
        RAISE EXCEPTION 'demo-data.sql: an item is stored in a place that is not an item';
    END IF;
    IF (SELECT count(*) FROM Item_Storage WHERE Compartment_ID IS NOT NULL)
       <> (SELECT count(*) FROM demo_items CROSS JOIN unnest(places) AS place (name) WHERE place.name LIKE '% › %') THEN
        RAISE EXCEPTION 'demo-data.sql: an item is stored in a compartment that does not exist';
    END IF;
    IF (SELECT count(*) FROM Item_Categories WHERE Icon IS NOT NULL) <> 8 THEN
        RAISE EXCEPTION 'demo-data.sql: a category given an icon does not exist';
    END IF;
    IF (SELECT count(*) FROM Lists WHERE List_Status_ID IS NOT NULL) <> 2 THEN
        RAISE EXCEPTION 'demo-data.sql: a list given a status, or the status, does not exist';
    END IF;
    IF (SELECT count(*) FROM List_Contents) <> (SELECT count(*) FROM demo_contents) THEN
        RAISE EXCEPTION 'demo-data.sql: a list entry names a list, item or status that does not exist';
    END IF;
    IF (SELECT count(*) FROM Compartments) <> (SELECT count(*) FROM demo_compartments) THEN
        RAISE EXCEPTION 'demo-data.sql: a compartment names an item that does not exist';
    END IF;
    IF (SELECT count(*) FROM List_Contents WHERE Compartment_ID IS NOT NULL) <> (SELECT count(*) FROM demo_placed) THEN
        RAISE EXCEPTION 'demo-data.sql: an entry is placed in a compartment that does not exist (or names an entry that does not)';
    END IF;
    IF EXISTS (SELECT 1 FROM demo_contents d WHERE d.container IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM Items i WHERE i.Name = d.container AND i.Is_Container)) THEN
        RAISE EXCEPTION 'demo-data.sql: a list entry names a container that is not a container item';
    END IF;
END $$;

DROP TABLE demo_items;
DROP TABLE demo_owners;
DROP TABLE demo_compartments;
DROP TABLE demo_contents;
DROP TABLE demo_placed;
