CREATE TABLE IF NOT EXISTS source_permissions (
  source_id text PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1,
  state text NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'revoked')),
  capabilities text[] NOT NULL DEFAULT '{}',
  evidence text NOT NULL DEFAULT '',
  valid_from timestamptz,
  expires_at timestamptz,
  reviewed_by text,
  reviewed_at timestamptz,
  reason text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'approved' OR (length(trim(evidence)) > 0 AND expires_at IS NOT NULL AND valid_from IS NOT NULL AND expires_at > valid_from))
);
