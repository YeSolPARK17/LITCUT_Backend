# Local auth migration review — 2026-10-06 follow-up

AWS transfer scope has since changed: this full backup/restore procedure remains for **local recovery**. AWS starts with zero members and imports only service content data; see [DB_TRANSFER_POLICY.md](DB_TRANSFER_POLICY.md). Local auth E2E data stays local.

SAFE_TO_APPLY_LOCAL_AUTH_MIGRATION: YES (schema/data review; apply only after the backup and restore verification below).

This supersedes the earlier connection-blocked review in LOCAL_AUTH_INTEGRATION.md. No migration, backup, restore or other DB write was performed by Codex. Only SELECT and SHOW were executed on explicit loopback MySQL; no AWS access or .env changes.

## Actual database compared with migration

Confirmed MySQL 8.0.46, lower_case_table_names=1, InnoDB, exact table name `user`, one member, no NULL or duplicate nickname, no seven new auth tables. All five added columns (name, phone, phone_verified_at, birth_date, gender), both proposed unique indexes and their names are absent. user_id is bigint unsigned AUTO_INCREMENT PRIMARY KEY; existing incoming FKs target that column. email/password are varchar(255), utf8mb4_unicode_ci, NOT NULL without custom defaults. active_email is nullable STORED GENERATED from CASE WHEN deleted_at IS NULL THEN email ELSE NULL END, with uk_user_active_email. No user triggers or CHECK constraints were reported by the metadata queries. active_email mismatches: zero. Column lengths are within the unchanged limits. No actual personal values or password hashes were printed.

1. Phone signup: repository omits email in INSERT. After nullable DEFAULT NULL, email becomes NULL and active_email computes NULL. MySQL UNIQUE permits multiple NULLs, so multiple email-less users work.
2. Social signup: service passes null to createUser; repository binds it as password. Nullable password accepts this. Normal signup still stores bcrypt. Password login rejects absent/invalid hashes, so social-only users do not obtain password login implicitly.
3. Existing member: no UPDATE/DELETE or backfill; ID, email, password, nickname, timestamps, profile/status and record references remain. New profile/phone fields are NULL. The legacy member cannot phone-login without a separately reviewed phone-linking/password plan; migration does not enroll that member.
4. Existing constraints: email/password lengths/charset/collation remain unchanged. active_email expression/index stays intact. Existing email remains non-NULL; new email-less users do not collide with it. No FK references email/password. There is no visible additional CHECK/trigger enforcing non-NULL. The migration now explicitly specifies CHARACTER SET utf8mb4 and DEFAULT NULL for the modified columns; no generated column or unique-email constraint is removed.
5. New objects: no naming collision observed. user social/session FK columns match unsigned bigint; session precedes refresh and ASCII session IDs match. InnoDB supplies missing FK indexes. Phone UNIQUE accepts all legacy NULLs; nickname UNIQUE uses actual utf8mb4_unicode_ci (including deleted users). New tables explicitly use utf8mb4_unicode_ci although the database default is utf8mb4_0900_ai_ci; ASCII token/phone fields retain overrides. No current schema/data blocker found. CREATE/ALTER privileges and available disk/metadata lock conditions are operational prerequisites, not guaranteed by these reads.
6. Partial failure: one ALTER followed by seven CREATE statements is not a transaction. InnoDB atomic DDL protects each individual statement, not all eight. If ALTER fails, verify it left the original definition; if a later CREATE fails, earlier objects remain. Stop the application, preserve the error, rerun read-only inspection, identify the last successful statement. Do not rerun the whole file or use --force/IF NOT EXISTS. After correcting the cause, use a reviewed continuation containing only absent objects, or restore the complete pre-migration dump into a new empty local DB. Do not apply an automatic down migration; it would discard subsequent auth data. Reverting email/password to NOT NULL after new phone/social users exist will fail unless their NULL data is separately handled.
7. Case portability: Windows lower_case_table_names=1 matches the lowercase schema/repository. Linux with lower_case_table_names=0 distinguishes user and USER. Auth SQL, migration and existing FK definitions all use user, so retain lowercase names in logical exports/imports and new RDS schema. Home's USER fallback remains legacy compatibility code and does not make auth uppercase-compatible. Do not copy Windows MySQL data files to Linux or try to change an initialized server's lower_case_table_names. Actual RDS settings remain unverified; this YES applies only to the inspected local database.

## User-run backup and restore verification before applying

Commands below are instructions, not executed actions. Run from Backend PowerShell with MySQL 8 client binaries on PATH (otherwise invoke their full paths). Stop Backend and every other writer; do not run DDL during dump. Use the genuine local server, not a remote tunnel. Choose an existing secured local backup directory and a new filename; the dump contains email/password data and must not enter Git or be pasted into chat.

```powershell
$localDbName=Read-Host 'Existing LOCAL DB name'
$localDbUser=Read-Host 'Local MySQL account'
$localDbPort=Read-Host 'Verified local MySQL TCP port'
$localBackupPath=Read-Host 'Absolute NEW .sql file path in secured existing backup directory'
if (Test-Path -LiteralPath $localBackupPath) { throw 'Choose a new backup filename' }
mysqldump.exe --host=127.0.0.1 --protocol=TCP --port=$localDbPort --user=$localDbUser --password --single-transaction --quick --skip-lock-tables --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 --hex-blob --routines --events --triggers --result-file=$localBackupPath $localDbName
if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $localBackupPath).Length -eq 0) { throw 'Backup failed; do not migrate' }
Get-FileHash -LiteralPath $localBackupPath -Algorithm SHA256
```

This dumps the whole schema and related records, not only user, without database selection/creation statements (`--databases` intentionally absent). Password is prompted by the client. Do not use PowerShell `>` for dump text; --result-file avoids encoding changes. If privilege errors occur, obtain the appropriate local backup account; do not silently drop objects from the backup. Record counts per table and SHOW CREATE TABLE user privately before applying.

For restore verification, manually create a separately named EMPTY local database through your MySQL client, with the source default utf8mb4/utf8mb4_0900_ai_ci. This is a future user-executed DB write. Check the destination name carefully: restoration must not target the source database. Connect explicitly to that new DB and import using the client (substitute the actual backup path):

```text
mysql.exe --host=127.0.0.1 --protocol=TCP --port=<LOCAL_PORT> --user=<LOCAL_ACCOUNT> --password --database=<NEW_EMPTY_RESTORE_DB>
mysql> SELECT DATABASE();
mysql> SOURCE C:/secured-backups/your-pre-auth-backup.sql;
```

Verify import errors are absent, all table counts match, user_count=1, SHOW CREATE TABLE user matches the pre-migration DDL, existing IDs/FKs are preserved. Privately compare original/restored non-generated user columns byte-for-byte, including password and timestamps; do not output them. Generated active_email must match its expression. A hash/file size alone does not validate restoration. In case of migration failure, keep the partially migrated DB intact, restore into another empty local database and explicitly plan any switch of application configuration outside this task. Never overlay the dump blindly on the partially migrated source: default dump DROP TABLE statements plus cross-table FKs can make that destructive and fail.

## User-only application after verified backup

Use the local parameters set above, keep all writers stopped, rerun preflight immediately before applying and ensure the schema is still untouched. From Backend root, the one-line command is:

```powershell
mysql.exe --host=127.0.0.1 --protocol=TCP --port=$localDbPort --user=$localDbUser --password --database=$localDbName --default-character-set=utf8mb4 --execute="SOURCE scripts/migrations/20261004-auth.sql"
```

Check errors and actual metadata after execution; do not assume a command exit code alone proves every sourced statement succeeded. Check all seven new tables, nullable email/password, five new user columns, both unique indexes and new FKs; existing member still has the same values and total remains 1 until signup. Then use LOCAL_AUTH_INTEGRATION.md for Mock SMS E2E. Codex has not executed this command.

References: [MySQL atomic DDL](https://dev.mysql.com/doc/refman/8.0/en/atomic-ddl.html), [mysqldump backup options](https://dev.mysql.com/doc/refman/8.0/en/mysqldump.html), [identifier case sensitivity](https://dev.mysql.com/doc/refman/8.0/en/identifier-case-sensitivity.html).
