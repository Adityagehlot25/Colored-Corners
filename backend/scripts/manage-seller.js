require('dotenv').config();
const { sequelize, User } = require('../src/models');

function parseArgs(argv) {
  const command = argv[2];
  const opts = {};
  for (let i = 3; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--email' && argv[i + 1]) {
      opts.email = argv[i + 1].trim().toLowerCase();
      i += 1;
    } else if (arg === '--verify-email') {
      opts.verifyEmail = true;
    }
  }
  return { command, opts };
}

async function main() {
  const { command, opts } = parseArgs(process.argv);

  if (!['approve', 'revoke', 'list'].includes(command)) {
    console.error('Usage:');
    console.error('  node scripts/manage-seller.js approve --email <user@example.com> [--verify-email]');
    console.error('  node scripts/manage-seller.js revoke --email <user@example.com>');
    console.error('  node scripts/manage-seller.js list');
    process.exit(1);
  }

  try {
    await sequelize.authenticate();

    if (command === 'list') {
      const users = await User.findAll({
        attributes: ['id', 'email', 'role', 'emailStatus', 'isSuspended', 'isApprovedSeller', 'sellerApprovedAt'],
        order: [['createdAt', 'ASC']],
      });
      console.table(users.map((u) => u.get({ plain: true })));
      process.exit(0);
    }

    if (!opts.email) {
      console.error('Error: --email <user@example.com> is required.');
      process.exit(1);
    }

    const transaction = await sequelize.transaction();
    try {
      const user = await User.findOne({
        where: { email: opts.email },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!user) {
        await transaction.rollback();
        console.error(`Error: No user found with email "${opts.email}".`);
        process.exit(1);
      }

      if (command === 'approve') {
        if (user.isSuspended) {
          await transaction.rollback();
          console.error('Error: Cannot approve a suspended user account.');
          process.exit(1);
        }

        if (user.emailStatus !== 'VERIFIED') {
          if (opts.verifyEmail) {
            user.emailStatus = 'VERIFIED';
          } else {
            await transaction.rollback();
            console.error('Error: User email is UNVERIFIED. Verify email first or pass --verify-email explicitly.');
            process.exit(1);
          }
        }

        if (user.role !== 'ADMIN') {
          user.role = 'SELLER';
        }
        user.isApprovedSeller = true;
        user.sellerApprovedAt = new Date();
        user.sellerApprovedBy = null;
        await user.save({ transaction });
        await transaction.commit();

        console.log(`Approved internal seller access for ${user.email} (id=${user.id}, role=${user.role}).`);
        process.exit(0);
      }

      if (command === 'revoke') {
        user.isApprovedSeller = false;
        user.sellerApprovedAt = null;
        user.sellerApprovedBy = null;
        await user.save({ transaction });
        await transaction.commit();

        console.log(`Revoked internal seller access for ${user.email} (id=${user.id}, role=${user.role}).`);
        process.exit(0);
      }
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  } catch (err) {
    console.error('Seller management CLI error:', err.message);
    process.exit(1);
  } finally {
    await sequelize.close().catch(() => {});
  }
}

main();
