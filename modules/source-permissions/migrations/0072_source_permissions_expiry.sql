CREATE INDEX CONCURRENTLY IF NOT EXISTS source_permissions_expiry_idx ON source_permissions (expires_at) WHERE state = 'approved';
