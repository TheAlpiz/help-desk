import { pgTable, uuid, varchar, jsonb, timestamp, index } from "drizzle-orm/pg-core";
import { timestamps } from "../../infra/db/schema-utils";
import { organization } from "../organization/organization.schema";
import { user } from "../user/user.schema";

// Personal access tokens for programmatic API access (external integrations, CI,
// scripts). Only the SHA-256 hash of the token secret is stored, never the secret
// itself — mirrors auth/session.schema.ts.
export const apiToken = pgTable(
  "api_token",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    // First 8 chars of the secret — shown alongside the token in listings for
    // identification. Never enough on its own to authenticate.
    tokenPrefix: varchar("token_prefix", { length: 12 }).notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    // Allowlist of permission strings this token may exercise — always a subset of
    // the issuing user's own effective permissions at creation time. Enforced as an
    // ABAC narrowing pass on every authenticated request (see permission.middleware).
    scopes: jsonb("scopes").$type<string[]>().default([]).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("api_token_org_idx").on(t.organizationId),
    index("api_token_user_idx").on(t.userId),
    index("api_token_prefix_idx").on(t.tokenPrefix),
  ],
);

export type ApiToken = typeof apiToken.$inferSelect;
export type NewApiToken = typeof apiToken.$inferInsert;
