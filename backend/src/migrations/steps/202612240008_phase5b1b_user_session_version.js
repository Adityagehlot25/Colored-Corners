/**
 * Migration 008: Phase 5B.1B User Session Version for Application-Session Revocation.
 *
 * Non-destructive additive migration:
 * 1. Adds non-null integer `"sessionVersion"` column to `"public"."users"` defaulting to `0`
 *    for both existing and newly created users.
 * 2. Adds a non-negative CHECK constraint `"users_session_version_non_negative_chk"`.
 */

async function constraintExists(seq, tableName, constraintName, transaction) {
  const [rows] = await seq.query(
    `SELECT 1
     FROM pg_constraint c
     JOIN pg_class tbl ON tbl.oid = c.conrelid
     JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
     WHERE ns.nspname = 'public'
       AND tbl.relname = :tableName
       AND c.conname = :constraintName;`,
    {
      replacements: { tableName, constraintName },
      transaction,
    }
  );
  return rows.length > 0;
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;

    await seq.query(
      `ALTER TABLE "public"."users"
       ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 0;`,
      { transaction }
    );

    if (
      !(await constraintExists(seq, 'users', 'users_session_version_non_negative_chk', transaction))
    ) {
      await seq.query(
        `ALTER TABLE "public"."users"
         ADD CONSTRAINT "users_session_version_non_negative_chk"
         CHECK ("sessionVersion" >= 0);`,
        { transaction }
      );
    }
  },
};
