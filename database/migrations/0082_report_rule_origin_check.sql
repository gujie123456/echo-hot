ALTER TABLE reports ADD CONSTRAINT reports_origin_v2_check CHECK (origin IN ('model', 'imported', 'manual', 'rule')) NOT VALID;
