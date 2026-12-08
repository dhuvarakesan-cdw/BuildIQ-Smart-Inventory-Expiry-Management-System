CREATE TABLE category (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    name_key TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE supplier (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    contact TEXT NOT NULL,
    address TEXT NOT NULL
) STRICT;

CREATE TABLE product (
    id INTEGER PRIMARY KEY,
    sku TEXT NOT NULL CHECK (length(trim(sku)) > 0),
    sku_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    name_key TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES category(id),
    description TEXT NOT NULL,
    unit TEXT NOT NULL CHECK (length(trim(unit)) > 0),
    min_stock TEXT NOT NULL CHECK (
        min_stock GLOB '[0-9]*' AND min_stock NOT GLOB '*[^0-9.]*'
        AND min_stock NOT GLOB '*.*.*' AND min_stock NOT GLOB '*.'
    ),
    purchase_price TEXT NOT NULL CHECK (
        purchase_price GLOB '[0-9]*' AND purchase_price NOT GLOB '*[^0-9.]*'
        AND purchase_price NOT GLOB '*.*.*' AND purchase_price NOT GLOB '*.'
    ),
    selling_price TEXT NOT NULL CHECK (
        selling_price GLOB '[0-9]*' AND selling_price NOT GLOB '*[^0-9.]*'
        AND selling_price NOT GLOB '*.*.*' AND selling_price NOT GLOB '*.'
    ),
    expiry_tracked INTEGER NOT NULL CHECK (expiry_tracked IN (0, 1)),
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    preferred_supplier_id INTEGER REFERENCES supplier(id)
) STRICT;

CREATE INDEX product_category_active ON product (category_id, active);
CREATE INDEX product_preferred_supplier ON product (preferred_supplier_id);

CREATE TABLE product_history_lock (
    product_id INTEGER PRIMARY KEY REFERENCES product(id)
) STRICT;
