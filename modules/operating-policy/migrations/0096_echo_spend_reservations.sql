CREATE TABLE IF NOT EXISTS echo_spend_reservations (
  attempt_id bigint PRIMARY KEY REFERENCES receipt_attempts(id),
  reserved_micros bigint NOT NULL CHECK (reserved_micros >= 0),
  charged_micros bigint CHECK (charged_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  settled_by text,
  evidence text
);
