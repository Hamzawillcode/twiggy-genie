CREATE TABLE carts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text REFERENCES restaurants(id),
  version integer NOT NULL CHECK (version >= 0),
  UNIQUE (user_id, restaurant_id)
);

CREATE UNIQUE INDEX dishes_restaurant_dish ON dishes (restaurant_id, id);

CREATE TABLE cart_items (
  user_id uuid NOT NULL,
  restaurant_id text NOT NULL,
  dish_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (user_id, dish_id),
  UNIQUE (user_id, position),
  FOREIGN KEY (user_id, restaurant_id) REFERENCES carts(user_id, restaurant_id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, dish_id) REFERENCES dishes(restaurant_id, id)
);

CREATE TABLE order_confirmations (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  snapshot jsonb NOT NULL,
  phase text NOT NULL CHECK (phase IN ('awaiting_step_up', 'ready')),
  prior_confirmation_id text,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '5 minutes'),
  invalidated_at timestamptz,
  consumed_at timestamptz,
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, prior_confirmation_id) REFERENCES order_confirmations(user_id, id),
  CHECK (consumed_at IS NULL OR (invalidated_at IS NULL AND phase = 'ready')),
  CHECK ((snapshot->'cart'->>'total_paise')::bigint <= 200000
         OR phase = 'awaiting_step_up' OR prior_confirmation_id IS NOT NULL)
);

CREATE UNIQUE INDEX one_active_confirmation_per_user ON order_confirmations (user_id)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

CREATE TABLE orders (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmation_id text NOT NULL UNIQUE,
  idempotency_key text,
  placed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  UNIQUE (user_id, idempotency_key),
  FOREIGN KEY (user_id, confirmation_id) REFERENCES order_confirmations(user_id, id)
);

CREATE INDEX orders_recent ON orders (user_id, placed_at DESC);
