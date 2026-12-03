const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize');

const STEPS_DIR = path.join(__dirname, 'steps');
const MIGRATION_ADVISORY_LOCK_KEY = 63918274;

function getMigrationFiles() {
  if (!fs.existsSync(STEPS_DIR)) return [];
  return fs
    .readdirSync(STEPS_DIR)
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

async function getMigrationStatus(sequelize) {
  const allFiles = getMigrationFiles();
  const appliedList = await getAppliedMigrations(sequelize);
  const appliedSet = new Set(appliedList);

  const applied = allFiles.filter((file) => appliedSet.has(file));
  const pending = allFiles.filter((file) => !appliedSet.has(file));

  return { applied, pending };
}

async function withAdvisoryLock(sequelize, fn) {
  await sequelize.query('SELECT pg_advisory_lock(:lockKey);', {
    replacements: { lockKey: MIGRATION_ADVISORY_LOCK_KEY },
  });
  try {
    return await fn();
  } finally {
    await sequelize.query('SELECT pg_advisory_unlock(:lockKey);', {
      replacements: { lockKey: MIGRATION_ADVISORY_LOCK_KEY },
    });
  }
}

async function runMigrations(sequelize) {
  return withAdvisoryLock(sequelize, async () => {
    await ensureMetaTable(sequelize);
    const { applied, pending } = await getMigrationStatus(sequelize);
    const queryInterface = sequelize.getQueryInterface();
    const executed = [];

    for (const file of pending) {
      const migrationPath = path.join(STEPS_DIR, file);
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

async function assertNoPendingMigrations(sequelize) {
  const { pending } = await getMigrationStatus(sequelize);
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
