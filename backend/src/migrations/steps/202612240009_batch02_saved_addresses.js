/**
 * Migration 009: Batch 02 Saved Addresses Book.
 *
 * Non-destructive forward migration:
 * 1. Creates `"public"."saved_addresses"` linked to `"public"."users"("id")` with
 *    `ON UPDATE CASCADE ON DELETE CASCADE` so deleting a user cleans up their address book
 *    without affecting historical `orders.shippingAddress` snapshots.
 * 2. Adds PostgreSQL CHECK constraints enforcing canonical label types, optional custom
 *    labels strictly for `OTHER`, valid Indian mobile/PIN string formats, canonical
 *    Indian states/UTs, country `'India'`, non-empty delivery fields, and version >= 1.
 * 3. Adds `"saved_addresses_user_id_idx"`, `"saved_addresses_user_created_idx"` (for
 *    deterministic listing and default promotion tie-breaking), and partial unique index
 *    `"saved_addresses_user_default_uidx"` guaranteeing at most one default per owner.
 * 4. Leaves historical migrations and `orders` completely untouched.
 */

const { INDIAN_STATES_AND_UTS } = require('../../constants/commerceConstants');
const {
  ADDRESS_LABEL_TYPES,
  MAX_CUSTOM_LABEL_LENGTH,
} = require('../../constants/addressConstants');

function sqlStringList(values) {
  return values.map((v) => `'${String(v).replace(/'/g, "''")}'`).join(', ');
}

module.exports = {
  async up({ queryInterface, transaction }) {
    const seq = queryInterface.sequelize;
    const statesSql = sqlStringList(INDIAN_STATES_AND_UTS);
    const labelTypesSql = sqlStringList(ADDRESS_LABEL_TYPES);

    await seq.query(
      `CREATE TABLE IF NOT EXISTS "public"."saved_addresses" (
        "id" UUID PRIMARY KEY,
        "userId" UUID NOT NULL REFERENCES "public"."users"("id") ON UPDATE CASCADE ON DELETE CASCADE,
        "labelType" VARCHAR(16) NOT NULL,
        "customLabel" VARCHAR(${MAX_CUSTOM_LABEL_LENGTH}) NULL,
        "recipientName" VARCHAR(100) NOT NULL,
        "phone" VARCHAR(10) NOT NULL,
        "flat" VARCHAR(60) NOT NULL,
        "building" VARCHAR(150) NOT NULL,
        "line2" VARCHAR(150) NOT NULL DEFAULT '',
        "pin" VARCHAR(6) NOT NULL,
        "city" VARCHAR(80) NOT NULL,
        "state" VARCHAR(80) NOT NULL,
        "country" VARCHAR(40) NOT NULL DEFAULT 'India',
        "isDefault" BOOLEAN NOT NULL DEFAULT false,
        "version" INTEGER NOT NULL DEFAULT 1,
        "createdAt" TIMESTAMPTZ NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "saved_addresses_label_type_chk"
          CHECK ("labelType" IN (${labelTypesSql})),
        CONSTRAINT "saved_addresses_label_custom_chk"
          CHECK (
            ("labelType" = 'OTHER' AND ("customLabel" IS NULL OR char_length(btrim("customLabel")) BETWEEN 1 AND ${MAX_CUSTOM_LABEL_LENGTH}))
            OR ("labelType" IN ('HOME', 'WORK') AND "customLabel" IS NULL)
          ),
        CONSTRAINT "saved_addresses_recipient_name_chk"
          CHECK (char_length(btrim("recipientName")) BETWEEN 2 AND 100),
        CONSTRAINT "saved_addresses_phone_chk"
          CHECK ("phone" ~ '^[6-9][0-9]{9}$'),
        CONSTRAINT "saved_addresses_flat_chk"
          CHECK (char_length(btrim("flat")) BETWEEN 1 AND 60),
        CONSTRAINT "saved_addresses_building_chk"
          CHECK (char_length(btrim("building")) BETWEEN 2 AND 150),
        CONSTRAINT "saved_addresses_line2_chk"
          CHECK (char_length("line2") <= 150),
        CONSTRAINT "saved_addresses_pin_chk"
          CHECK ("pin" ~ '^[1-9][0-9]{5}$'),
        CONSTRAINT "saved_addresses_city_chk"
          CHECK (char_length(btrim("city")) BETWEEN 2 AND 80),
        CONSTRAINT "saved_addresses_state_chk"
          CHECK ("state" IN (${statesSql})),
        CONSTRAINT "saved_addresses_country_chk"
          CHECK ("country" = 'India'),
        CONSTRAINT "saved_addresses_version_chk"
          CHECK ("version" >= 1)
      );`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "saved_addresses_user_id_idx"
       ON "public"."saved_addresses" ("userId");`,
      { transaction }
    );

    await seq.query(
      `CREATE INDEX IF NOT EXISTS "saved_addresses_user_created_idx"
       ON "public"."saved_addresses" ("userId", "createdAt" DESC, "id" DESC);`,
      { transaction }
    );

    await seq.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "saved_addresses_user_default_uidx"
       ON "public"."saved_addresses" ("userId")
       WHERE "isDefault" = true;`,
      { transaction }
    );
  },
};
