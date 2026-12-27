CREATE TABLE IF NOT EXISTS genie_conversations (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state jsonb NOT NULL DEFAULT '{}',
  lease uuid,
  leased_until timestamptz
);
