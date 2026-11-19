-- Reverses 0003_portal_started_at.sql. The portal's Active tab then only sees runs with attempts.
-- Run with: npx wrangler d1 execute DB --config wrangler.jsonc --remote --env <env> --file drizzle/down/0003_portal_started_at.down.sql
-- Then remove the 0003_portal_started_at.sql row from the d1_migrations table so the migration can be re-applied.
ALTER TABLE test_results DROP COLUMN started_at;
