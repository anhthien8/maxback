CREATE TABLE IF NOT EXISTS exchange_links (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rate INTEGER NOT NULL DEFAULT 0 CHECK (rate BETWEEN 0 AND 100),
  cpa INTEGER, -- fixed USD cashback per account; when set, shown instead of rate %
  pop INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL,
  home_url TEXT, -- homepage URL carrying the ref code; /reg prefers it over url
  ib_url TEXT, -- IB/partner signup link (Forex); served at /ib/:slug
  sub_url TEXT, -- sub-IB signup link; served at /sub/:slug
  note TEXT, -- admin-only notes on the exchange's policy
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  type TEXT NOT NULL DEFAULT 'Crypto',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS exchange_links_status_idx ON exchange_links(status);
CREATE TABLE IF NOT EXISTS clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL,
  country TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS clicks_slug_idx ON clicks(slug);
