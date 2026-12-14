ALTER TABLE source_permissions ADD CONSTRAINT source_permissions_body_retention_positive CHECK (body_retention_days > 0) NOT VALID;
