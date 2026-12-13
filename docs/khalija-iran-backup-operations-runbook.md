# Khalija Iran Hosting — backup operations runbook

Status: preparation only. This document does not enable a scheduler, create a backup, contact a hosting provider, or authorize a purchase or deployment.

## Current safety boundary

- Keep the production Denta Worker, Supabase project, records, credentials, and RLS unchanged.
- Keep Cloudflare D1 database `khalija-db` empty and unused for customer data.
- Do not put real customer, manager, booking, or identity data into the prototype.
- Do not expose the Node.js prototype to the public internet.
- Do not schedule or rotate production backups until the Iranian host, database path, storage path, retention period, and restore procedure have been approved.
- No hosting, storage, or other paid service may be purchased without separate approval.

## What is implemented

The isolated branch contains a one-shot backup helper in `iran-hosting/src/backup.js`:

1. It requires a persistent SQLite database.
2. It creates a timestamped SQLite online backup in the selected backup directory.
3. It opens the backup separately and runs SQLite integrity verification.
4. Only after verification does optional retention pruning run.
5. Pruning is restricted to matching Khalija backup files; unrelated files, symlinks, and protected paths are not intentionally removed.

The helper is not connected to the HTTP server, a cron job, a systemd timer, or a hosting control panel. A successful unit test is not proof of a real provider backup or disaster-recovery process.

## Decisions required before scheduling

Record and approve each item after a host is selected:

- Provider and written confirmation of the physical location of the primary database, backups, logs, and uploaded files.
- Absolute path of the live database and a separate backup directory on a different storage location or volume where available.
- Backup frequency based on expected booking activity and acceptable data-loss window.
- Retention period and number of copies, taking account of available disk space and provider limits.
- Whether a second encrypted off-server copy is required and whether its storage location also satisfies the Iran data-residency requirement.
- Who can access backup files and how access is revoked.
- Restore operator, restore window, and the procedure for temporarily stopping writes during recovery.

Do not assume a seven-copy retention policy is approved for production; the test default is not an operational decision.

## Safe deployment sequence after approval

1. Provision the approved Iranian host; do not point the public domain at it yet.
2. Create a dedicated service account and restricted directories. Keep the live database outside the public web root.
3. Configure the application with an absolute Khalija-only database path and explicit migration opt-in during the controlled initial migration only.
4. Confirm file permissions, disk capacity, clock/timezone handling, and that the service binds privately behind a reviewed TLS reverse proxy.
5. Run the application and backup/restore tests using synthetic data only.
6. Configure the approved scheduler only after a manual backup and a restore into a separate test database both succeed.
7. Monitor backup exit status, integrity-check result, disk space, and last-success timestamp. Alert on failure; never silently treat a missing backup as success.
8. Perform a documented restore drill before any real customer data is accepted.
9. Keep the public maintenance page active until a separate launch review and explicit release approval.

## Restore principles

- Never restore over the live database as the first test.
- Restore into a new, separate path and verify SQLite integrity and expected schema version.
- Confirm foreign keys and critical application invariants after restore.
- Preserve the original live database until the restored copy is validated and a controlled cutover is approved.
- Record the restore time, source backup, operator, validation results, and any data-loss window.

## Not yet validated

The current automated suite validates the helper and simulated file-backed restore in CI. It does not validate a real host, scheduler reliability, off-server copies, encryption/key recovery, provider disaster recovery, multi-process production behavior, or a production restore drill.

## Release gate

No real data, public routing, automatic backup schedule, or public launch until all provider-location evidence, security checks, backup/restore drills, and owner approvals are complete.
