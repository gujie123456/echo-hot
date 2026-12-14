CREATE TABLE IF NOT EXISTS echo_infrastructure_expenses (
  id bigserial PRIMARY KEY,
  amount_micros bigint NOT NULL CHECK (amount_micros >= 0),
  incurred_at timestamptz NOT NULL,
  evidence text NOT NULL,
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
