const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize');

const STEPS_DIR = path.join(__dirname, 'steps');
const MIGRATION_ADVISORY_LOCK_KEY = 63918274;

function getMigrationFiles({ stepsDir = STEPS_DIR } = {}) {
  if (!fs.existsSync(stepsDir)) return [];
  return fs
    .readdirSync(stepsDir)
    .filter((file) => file.endsWith('.js'))
    .sort();
}

async function ensureMetaTable(sequelize) {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS "SequelizeMeta" (
      "name" VARCHAR(255) PRIMARY KEY
    );
  `);
}

async function getAppliedMigrations(sequelize) {
  const [tableCheck] = await sequelize.query(`SELECT to_regclass('public."SequelizeMeta"') AS reg;`);
  if (!tableCheck[0] || !tableCheck[0].reg) {
    return [];
  }
  const [rows] = await sequelize.query(`SELECT "name" FROM "SequelizeMeta" ORDER BY "name" ASC;`);
  return rows.map((row) => row.name);
}

async function getMigrationStatus(sequelize, { stepsDir = STEPS_DIR } = {}) {
  const allFiles = getMigrationFiles({ stepsDir });
  const appliedList = await getAppliedMigrations(sequelize);
  const appliedSet = new Set(appliedList);

  const applied = allFiles.filter((file) => appliedSet.has(file));
  const pending = allFiles.filter((file) => !appliedSet.has(file));

  return { applied, pending };
}

async function withAdvisoryLock(sequelize, fn) {
  if (sequelize.options?.pool?.max === 1) {
    throw new Error('Migration advisory locking requires Sequelize pool.max >= 2.');
  }

  const connection = await sequelize.connectionManager.getConnection({ type: 'write' });
  let lockAcquired = false;
  let fnThrew = false;

  try {
    await connection.query('SELECT pg_advisory_lock($1);', [MIGRATION_ADVISORY_LOCK_KEY]);
    lockAcquired = true;
    return await fn();
  } catch (err) {
    fnThrew = true;
    throw err;
  } finally {
    if (lockAcquired) {
      let unlockSucceeded = false;
      let unlockErr = null;
      try {
        const res = await connection.query('SELECT pg_advisory_unlock($1) AS unlocked;', [
          MIGRATION_ADVISORY_LOCK_KEY,
        ]);
        unlockSucceeded = Boolean(res?.rows?.[0]?.unlocked);
      } catch (err) {
        unlockErr = err;
      }

      if (unlockErr || !unlockSucceeded) {
        await sequelize.connectionManager.destroyConnection(connection).catch(() => {});
        if (unlockErr && !fnThrew) {
          throw unlockErr;
        }
      } else {
        await sequelize.connectionManager.releaseConnection(connection);
      }
    } else {
      await sequelize.connectionManager.releaseConnection(connection);
    }
  }
}

async function runMigrations(sequelize, { stepsDir = STEPS_DIR, onlyFiles = null } = {}) {
  return withAdvisoryLock(sequelize, async () => {
    await ensureMetaTable(sequelize);
    const { applied, pending } = await getMigrationStatus(sequelize, { stepsDir });
    const allowSet = Array.isArray(onlyFiles) ? new Set(onlyFiles) : null;
    const filesToRun = allowSet ? pending.filter((file) => allowSet.has(file)) : pending;
    const queryInterface = sequelize.getQueryInterface();
    const executed = [];

    for (const file of filesToRun) {
      const migrationPath = path.join(stepsDir, file);
      const migration = require(migrationPath);
      if (typeof migration.up !== 'function') {
        throw new Error(`Migration "${file}" does not export an up() function.`);
      }

      const transaction = await sequelize.transaction();
      try {
        await migration.up({ queryInterface, Sequelize, transaction });
        await sequelize.query(
          `INSERT INTO "SequelizeMeta" ("name") VALUES (:name);`,
          { replacements: { name: file }, transaction }
        );
        await transaction.commit();
        executed.push(file);
      } catch (err) {
        await transaction.rollback();
        throw err;
      }
    }

    return { executed, alreadyApplied: applied };
  });
}

async function assertNoPendingMigrations(sequelize, { stepsDir = STEPS_DIR } = {}) {
  const { pending } = await getMigrationStatus(sequelize, { stepsDir });
  if (pending.length > 0) {
    throw new Error(
      `Pending database migrations detected (${pending.join(', ')}). Run "npm run migrate" before starting the server in production.`
    );
  }
}

module.exports = {
  getMigrationFiles,
  getMigrationStatus,
  runMigrations,
  assertNoPendingMigrations,
};
