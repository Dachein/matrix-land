CREATE TABLE portal_release_receipts (
  deployment_id TEXT PRIMARY KEY,
  marker_id TEXT NOT NULL UNIQUE,
  installation_id TEXT NOT NULL,
  version TEXT NOT NULL CHECK(length(version) BETWEEN 1 AND 128),
  source_sha256 TEXT NOT NULL CHECK(length(source_sha256)=64 AND source_sha256 NOT GLOB '*[^0-9a-f]*'),
  artifact_sha256 TEXT NOT NULL CHECK(length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^0-9a-f]*'),
  deployed_at TEXT NOT NULL
);

CREATE TRIGGER portal_release_receipts_no_update BEFORE UPDATE ON portal_release_receipts
BEGIN SELECT RAISE(ABORT, 'portal_release_receipt_immutable'); END;

CREATE TRIGGER portal_release_receipts_no_delete BEFORE DELETE ON portal_release_receipts
BEGIN SELECT RAISE(ABORT, 'portal_release_receipt_immutable'); END;
