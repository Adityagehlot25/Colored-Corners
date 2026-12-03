require('dotenv').config();
const sequelize = require('../src/config/database');
const { runMigrations, getMigrationStatus } = require('../src/migrations/migrator');

async function main() {
  const command = process.argv[2] || 'up';

  try {
    await sequelize.authenticate();

    if (command === 'status') {
      const { applied, pending } = await getMigrationStatus(sequelize);
      console.log('Applied migrations:', applied.length ? applied.join(', ') : '(none)');
      console.log('Pending migrations:', pending.length ? pending.join(', ') : '(none)');
      process.exit(0);
    }

    if (command === 'up') {
      const { executed, alreadyApplied } = await runMigrations(sequelize);
      console.log(`Already applied: ${alreadyApplied.length}`);
      if (executed.length === 0) {
        console.log('Database schema is already up to date.');
      } else {
        console.log('Executed migrations:', executed.join(', '));
      }
      process.exit(0);
    }

    console.error(`Unknown migration command "${command}". Supported commands: up, status`);
    process.exit(1);
  } catch (error) {
    console.error('Migration error:', error.message);
    process.exit(1);
  } finally {
    await sequelize.close().catch(() => {});
  }
}

main();
