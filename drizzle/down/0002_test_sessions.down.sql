-- Reverses 0002_test_sessions.sql. The link between attempts and their test run is lost.
-- Run with: npx wrangler d1 execute DB --config wrangler.jsonc --remote --env <env> --file drizzle/down/0002_test_sessions.down.sql
-- Then remove the 0002_test_sessions.sql row from the d1_migrations table so the migration can be re-applied.
-- Indexes before columns: SQLite cannot drop an indexed column.
DROP INDEX IF EXISTS test_results_participant_test_session_idx;
ALTER TABLE test_results DROP COLUMN session_id;
DROP INDEX IF EXISTS attempts_session_idx;
ALTER TABLE attempts DROP COLUMN session_id;
