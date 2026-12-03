require('dotenv').config();
const sequelize = require('../src/config/database');
require('../src/models');
const { runMediaCleanup } = require('../src/services/mediaService');
const { isCloudinaryConfigured, validateCloudinaryConfig } = require('../src/config/cloudinary');

function parseCliArgs(argv) {
  const args = {
    dryRun: false,
    limit: 50,
    ttlHours: undefined,
    uploadingTtlMinutes: undefined,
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
    } else if (token === '--ttl-hours' && argv[i + 1]) {
      args.ttlHours = Number(argv[i + 1]);
      i += 1;
    } else if (token.startsWith('--ttl-hours=')) {
      args.ttlHours = Number(token.split('=')[1]);
    } else if (token === '--uploading-ttl-minutes' && argv[i + 1]) {
      args.uploadingTtlMinutes = Number(argv[i + 1]);
      i += 1;
    } else if (token.startsWith('--uploading-ttl-minutes=')) {
      args.uploadingTtlMinutes = Number(token.split('=')[1]);
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    }
  }

  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.help) {
    console.log(
      'Usage: npm run media:cleanup -- [--dry-run] [--limit <1..200>] [--ttl-hours <hours>] [--uploading-ttl-minutes <minutes>]'
    );
    process.exit(0);
  }

  if (!args.dryRun && !isCloudinaryConfigured()) {
    const status = validateCloudinaryConfig();
    console.error('Media cleanup aborted:', status.reason || 'Cloudinary is not configured.');
    process.exit(1);
  }

  try {
    await sequelize.authenticate();
    const summary = await runMediaCleanup({
      dryRun: args.dryRun,
      limit: args.limit,
      ttlHours: args.ttlHours,
      uploadingTtlMinutes: args.uploadingTtlMinutes,
    });

    console.log(JSON.stringify(summary, null, 2));
    process.exit(summary.failed > 0 ? 1 : 0);
  } catch (err) {
    console.error('Media cleanup error:', err.message);
    process.exit(1);
  } finally {
    await sequelize.close().catch(() => {});
  }
}

main();
