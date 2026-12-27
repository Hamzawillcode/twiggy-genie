CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE,
  password_hash text,
  diet text NOT NULL CHECK (diet IN ('veg','eggetarian','nonveg','jain')),
  allergens text[] NOT NULL CHECK (allergens <@ ARRAY['peanut','tree_nut','egg','dairy','soy','gluten','shellfish']),
  city text NOT NULL CHECK (city IN ('Bengaluru','Chennai','Mumbai','Hyderabad','Pune','Delhi')),
  budget numeric(10,2) CHECK (budget > 0),
  address text NOT NULL,
  lat float8 NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng float8 NOT NULL CHECK (lng BETWEEN -180 AND 180),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((email IS NULL) = (password_hash IS NULL))
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_ttl ON sessions(expires_at);
CREATE TABLE restaurants (
  id text PRIMARY KEY CHECK (id ~ '^R[0-9]{3}$'),
  name text NOT NULL,
  city text NOT NULL,
  cuisine text NOT NULL,
  description text NOT NULL,
  lat float8 NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng float8 NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating float8 NOT NULL CHECK (rating BETWEEN 0 AND 5),
  open_hours text NOT NULL,
  is_open boolean NOT NULL,
  price_band int NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX restaurant_city ON restaurants(city,cuisine);
CREATE TABLE dishes (
  id text PRIMARY KEY CHECK (id ~ '^D[0-9]{4}$'),
  restaurant_id text NOT NULL REFERENCES restaurants,
  name text NOT NULL,
  veg_type text NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly boolean NOT NULL CHECK (NOT jain_friendly OR veg_type='veg'),
  spice_level int NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens text[] NOT NULL CHECK (allergens <@ ARRAY['peanut','tree_nut','egg','dairy','soy','gluten','shellfish']),
  price_paise int NOT NULL CHECK (price_paise > 0),
  prep_minutes int NOT NULL CHECK (prep_minutes > 0),
  rating float8 NOT NULL CHECK (rating BETWEEN 0 AND 5)
);
