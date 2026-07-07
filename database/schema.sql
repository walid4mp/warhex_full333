-- Warhex Arena Plus schema

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(32) UNIQUE NOT NULL,
  public_id VARCHAR(32) UNIQUE,
  email VARCHAR(120) UNIQUE,
  phone VARCHAR(40) UNIQUE,
  password_hash TEXT NOT NULL,
  avatar VARCHAR(16) DEFAULT '🛡️',
  avatar_url TEXT DEFAULT '',
  gender VARCHAR(16) DEFAULT 'male',
  bio TEXT DEFAULT '',
  country VARCHAR(8) DEFAULT 'DZ',
  locale VARCHAR(8) DEFAULT 'ar',
  coins INTEGER DEFAULT 5000,
  gems INTEGER DEFAULT 250,
  level INTEGER DEFAULT 1,
  xp INTEGER DEFAULT 0,
  wins INTEGER DEFAULT 0,
  losses INTEGER DEFAULT 0,
  draws INTEGER DEFAULT 0,
  title VARCHAR(32) DEFAULT 'Rookie',
  tier VARCHAR(32) DEFAULT 'Bronze',
  rank_points INTEGER DEFAULT 0,
  season_points INTEGER DEFAULT 0,
  vip_until TIMESTAMPTZ,
  social_links JSONB DEFAULT '{}'::jsonb,
  friends JSONB DEFAULT '[]'::jsonb,
  friend_requests JSONB DEFAULT '[]'::jsonb,
  inventory JSONB DEFAULT '[]'::jsonb,
  settings JSONB DEFAULT '{}'::jsonb,
  stats JSONB DEFAULT '{}'::jsonb,
  redeemed_codes JSONB DEFAULT '[]'::jsonb,
  last_daily_claim VARCHAR(32),
  last_season_key VARCHAR(32) DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  last_login TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS matches (
  id SERIAL PRIMARY KEY,
  game_type VARCHAR(16) NOT NULL,
  room_code VARCHAR(8),
  players JSONB NOT NULL,
  winner VARCHAR(32),
  state_snapshot JSONB,
  duration_sec INTEGER DEFAULT 0,
  mode VARCHAR(16) DEFAULT 'online',
  stake JSONB DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  finished_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_public_id ON users(public_id);
CREATE INDEX IF NOT EXISTS idx_matches_game_type ON matches(game_type);
CREATE INDEX IF NOT EXISTS idx_matches_finished_at ON matches(finished_at DESC);

CREATE OR REPLACE VIEW leaderboard AS
SELECT
  username,
  public_id,
  wins,
  losses,
  draws,
  level,
  xp,
  title,
  tier,
  rank_points,
  season_points,
  coins,
  gems,
  country
FROM users
ORDER BY season_points DESC, rank_points DESC, wins DESC, level DESC;