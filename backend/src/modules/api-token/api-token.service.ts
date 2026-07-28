import crypto from "crypto";
import { eq, and, desc } from "drizzle-orm";
import { apiToken } from "./api-token.schema";
import { user } from "../user/user.schema";
import { userRole } from "../user/user-role.schema";
import { departmentMember } from "../department/department-member.schema";
import { auditLog } from "../audit-log/audit-log.schema";
import { withTenantTransaction, withSuperAdminTransaction } from "../../infra/db";
import { PERMISSIONS } from "../permission/permission.constants";

// Public token shape: "hd_pat_<64 hex chars>". The prefix lets auth middleware
// route to token-based auth without touching the JWT verify path.
const TOKEN_PREFIX = "hd_pat_";
const sha256 = (v: string) => crypto.createHash("sha256").update(v).digest("hex");

export type ApiTokenActor = { userId: string; permissions: string[] };

export type ApiTokenAuthPayload = {
  userId: string;
  organizationId: string;
  globalRole: string;
  roleIds: string[];
  departmentIds: string[];
  forcePasswordChange: boolean;
  apiTokenId: string;
  apiTokenScopes: string[];
};

const KNOWN_PERMISSIONS = new Set<string>(Object.values(PERMISSIONS));

// RBAC+ABAC guard: a token can never be scoped wider than the permissions its
// issuing user actually holds at mint time (no self-escalation via tokens), and
// every scope must be a real permission string from the catalog — even for
// admins, whose own "*" would otherwise let garbage scopes through unchecked.
function assertScopesWithinActor(scopes: string[], actorPermissions: string[]) {
  const unknown = scopes.filter((s) => s !== "*" && !KNOWN_PERMISSIONS.has(s));
  if (unknown.length > 0) {
    throw new Error(`Unknown scope(s): ${unknown.join(", ")}`);
  }
  if (actorPermissions.includes("*")) return;
  if (scopes.includes("*")) {
    throw new Error("Only an organization admin may issue a full-access (*) token");
  }
  const invalid = scopes.filter((s) => !actorPermissions.includes(s));
  if (invalid.length > 0) {
    throw new Error(`Cannot grant scopes you do not hold: ${invalid.join(", ")}`);
  }
}

function canManageAllTokens(actor: ApiTokenActor): boolean {
  return actor.permissions.includes("*") || actor.permissions.includes(PERMISSIONS.API_TOKEN_MANAGE);
}

const PUBLIC_COLUMNS = {
  id: apiToken.id,
  organizationId: apiToken.organizationId,
  userId: apiToken.userId,
  name: apiToken.name,
  tokenPrefix: apiToken.tokenPrefix,
  scopes: apiToken.scopes,
  lastUsedAt: apiToken.lastUsedAt,
  expiresAt: apiToken.expiresAt,
  revokedAt: apiToken.revokedAt,
  createdAt: apiToken.createdAt,
  updatedAt: apiToken.updatedAt,
};

export const ApiTokenService = {
  // ABAC: non-manage actors only ever see their own tokens.
  list: async (tenantId: string, actor: ApiTokenActor) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const where = canManageAllTokens(actor)
        ? eq(apiToken.organizationId, tenantId)
        : and(eq(apiToken.organizationId, tenantId), eq(apiToken.userId, actor.userId));
      return tx.select(PUBLIC_COLUMNS).from(apiToken).where(where).orderBy(desc(apiToken.createdAt));
    });
  },

  create: async (
    tenantId: string,
    actor: ApiTokenActor,
    data: { name: string; scopes: string[]; expiresAt?: string | Date | null },
  ) => {
    assertScopesWithinActor(data.scopes, actor.permissions);

    const secret = crypto.randomBytes(32).toString("hex");
    const tokenPrefix = secret.slice(0, 8);
    const tokenHash = sha256(secret);

    const row = await withTenantTransaction(tenantId, async (tx) => {
      const [inserted] = await tx
        .insert(apiToken)
        .values({
          organizationId: tenantId,
          userId: actor.userId,
          name: data.name,
          tokenPrefix,
          tokenHash,
          scopes: data.scopes,
          expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
        })
        .returning(PUBLIC_COLUMNS);

      await tx.insert(auditLog).values({
        organizationId: tenantId,
        entityType: "api_token",
        entityId: inserted.id,
        actorId: actor.userId,
        action: "api_token_created",
        newValues: { name: inserted.name, tokenPrefix, scopes: data.scopes },
      });

      return inserted;
    });

    // The plaintext secret is returned exactly once and never stored.
    return { ...row, token: `${TOKEN_PREFIX}${secret}` };
  },

  // ABAC: caller must own the token, or hold api-token.manage for org-wide revoke.
  revoke: async (tenantId: string, actor: ApiTokenActor, id: string) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(apiToken)
        .where(and(eq(apiToken.id, id), eq(apiToken.organizationId, tenantId)))
        .limit(1);
      if (!existing) return null;
      if (existing.userId !== actor.userId && !canManageAllTokens(actor)) {
        throw new Error("Forbidden: not your token");
      }
      if (existing.revokedAt) return existing;

      const [updated] = await tx
        .update(apiToken)
        .set({ revokedAt: new Date() })
        .where(eq(apiToken.id, id))
        .returning(PUBLIC_COLUMNS);

      await tx.insert(auditLog).values({
        organizationId: tenantId,
        entityType: "api_token",
        entityId: id,
        actorId: actor.userId,
        action: "api_token_revoked",
        oldValues: { revokedAt: null },
        newValues: { revokedAt: updated.revokedAt },
      });

      return updated;
    });
  },

  // Authenticates a raw "hd_pat_..." bearer value. Cross-tenant by nature (the
  // tenant isn't known until the token is looked up), so runs as super-admin.
  verify: async (rawToken: string): Promise<ApiTokenAuthPayload | null> => {
    if (!rawToken.startsWith(TOKEN_PREFIX)) return null;
    const secret = rawToken.slice(TOKEN_PREFIX.length);
    const tokenHash = sha256(secret);

    return withSuperAdminTransaction(async (tx) => {
      const [row] = await tx.select().from(apiToken).where(eq(apiToken.tokenHash, tokenHash)).limit(1);
      if (!row) return null;
      if (row.revokedAt) return null;
      if (row.expiresAt && row.expiresAt <= new Date()) return null;

      const [owner] = await tx.select().from(user).where(eq(user.id, row.userId)).limit(1);
      if (!owner || owner.status !== "active") return null;

      const roleRows = await tx.select({ roleId: userRole.roleId }).from(userRole).where(eq(userRole.userId, owner.id));
      const deptRows = await tx
        .select({ departmentId: departmentMember.departmentId })
        .from(departmentMember)
        .where(eq(departmentMember.userId, owner.id));

      await tx.update(apiToken).set({ lastUsedAt: new Date() }).where(eq(apiToken.id, row.id));

      return {
        userId: owner.id,
        organizationId: owner.organizationId,
        globalRole: owner.globalRole,
        roleIds: roleRows.map((r) => r.roleId),
        departmentIds: deptRows.map((d) => d.departmentId),
        forcePasswordChange: owner.forcePasswordChange,
        apiTokenId: row.id,
        apiTokenScopes: row.scopes,
      };
    });
  },
};

export { TOKEN_PREFIX };
