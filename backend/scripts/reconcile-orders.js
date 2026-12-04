require('dotenv').config();
const sequelize = require('../src/config/database');
require('../src/models');
const { reconcileExpiredAndPendingCheckouts } = require('../src/services/reconciliationService');

function parseCliArgs(argv) {
  const args = {
    dryRun: false,
    limit: 25,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run' || token === '-n') {
      args.dryRun = true;
    } else if (token === '--limit' && argv[i + 1]) {
      args.limit = Number(argv[i + 1]);
      i += 1;
    } else if (token.startsWith('--limit=')) {
      args.limit = Number(token.split('=')[1]);
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    }
  }

  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: npm run orders:reconcile -- [--dry-run] [--limit <1..100>]');
    process.exit(0);
  }

  try {
    await sequelize.authenticate();
    const summary = await reconcileExpiredAndPendingCheckouts({
      dryRun: args.dryRun,
      limit: args.limit,
    });
    console.log(JSON.stringify(summary, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Order reconciliation error:', err.message);
    process.exit(1);
  } finally {
    await sequelize.close().catch(() => {});
  }
}

main();
