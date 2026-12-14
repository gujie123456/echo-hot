CREATE TABLE IF NOT EXISTS report_checks (
  kind text NOT NULL,
  key text NOT NULL,
  status text NOT NULL CHECK (status IN ('passed', 'failed')),
  failed_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  citation_ids text[] NOT NULL DEFAULT '{}',
  unchecked_impact_ids text[] NOT NULL DEFAULT '{}',
  checked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
