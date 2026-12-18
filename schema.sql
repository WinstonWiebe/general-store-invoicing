-- Tall Timbers General Store – charges app schema (Cloudflare D1)

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,         -- pbkdf2$<iterations>$<salt b64>$<hash b64>
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,          -- SHA-256 of the cookie token
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS managers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  company    TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS charges (
  id          TEXT PRIMARY KEY,
  number      TEXT NOT NULL UNIQUE,
  manager_id  TEXT,
  amount      REAL NOT NULL,
  guest       TEXT NOT NULL,
  house       TEXT NOT NULL,
  items       TEXT NOT NULL,
  receipt_key TEXT,                     -- R2 object key, or NULL
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  sent_at     TEXT,
  paid_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_charges_created ON charges(created_at);
CREATE INDEX IF NOT EXISTS idx_charges_manager ON charges(manager_id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  email TEXT NOT NULL,
  at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(email, at);
