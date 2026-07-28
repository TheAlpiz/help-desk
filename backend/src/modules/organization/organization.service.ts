import { and, eq } from "drizzle-orm";
import { v4 as uuidv4 } from "uuid";
import { organization, NewOrganization } from "./organization.schema";
import { user } from "../user/user.schema";
import { withTenantTransaction, withSuperAdminTransaction } from "../../infra/db";
import { PermissionService } from "../permission/permission.service";
import { minioClient, PUBLIC_BUCKET_NAME, publicObjectUrl } from "../../infra/minio";

export const OrganizationService = {
  // Only Super Admins can fetch all orgs
  findAll: async () => {
    return withSuperAdminTransaction(async (tx) => {
      return tx.select().from(organization);
    });
  },

  // Resolve a tenant from its subdomain. Runs before any tenant context exists,
  // so it must use the super-admin (bypass) path. Returns id + status only.
  findBySubdomain: async (subdomain: string) => {
    return withSuperAdminTransaction(async (tx) => {
      const result = await tx
        .select({ id: organization.id, status: organization.status })
        .from(organization)
        .where(eq(organization.subdomain, subdomain))
        .limit(1);
      return result[0];
    });
  },

  findById: async (tenantId: string, id: string) => {
    return withTenantTransaction(tenantId, async (tx) => {
      // Organization members should only see their own organization
      if (id !== tenantId) return null;
      
      const result = await tx
        .select()
        .from(organization)
        .where(eq(organization.id, id))
        .limit(1);
      return result[0];
    });
  },

  // Only Super Admins can create organizations via API
  create: async (data: NewOrganization) => {
    return withSuperAdminTransaction(async (tx) => {
      const result = await tx.insert(organization).values(data).returning();
      // Every new tenant gets the standard system roles + permission matrix.
      await PermissionService.seedSystemRoles(tx, result[0].id);
      return result[0];
    });
  },

  update: async (tenantId: string, id: string, data: Partial<NewOrganization>) => {
    return withTenantTransaction(tenantId, async (tx) => {
      if (id !== tenantId) throw new Error("Unauthorized");

      const result = await tx
        .update(organization)
        .set(data)
        .where(eq(organization.id, id))
        .returning();
      return result[0];
    });
  },

  getBusinessHours: async (tenantId: string) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [row] = await tx
        .select({ businessHoursConfig: organization.businessHoursConfig })
        .from(organization)
        .where(eq(organization.id, tenantId))
        .limit(1);
      return row?.businessHoursConfig ?? null;
    });
  },

  updateBusinessHours: async (tenantId: string, config: unknown) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [row] = await tx
        .update(organization)
        .set({ businessHoursConfig: config as any })
        .where(eq(organization.id, tenantId))
        .returning({ businessHoursConfig: organization.businessHoursConfig });
      return row?.businessHoursConfig ?? null;
    });
  },

  getBranding: async (tenantId: string) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [row] = await tx
        .select({ branding: organization.branding })
        .from(organization)
        .where(eq(organization.id, tenantId))
        .limit(1);
      return row?.branding ?? null;
    });
  },

  updateBranding: async (tenantId: string, config: unknown) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [row] = await tx
        .update(organization)
        .set({ branding: config as any })
        .where(eq(organization.id, tenantId))
        .returning({ branding: organization.branding });
      return row?.branding ?? null;
    });
  },

  // Uploads the logo to MinIO's public bucket (a permanent, anonymously-readable
  // URL — required since outbound emails embed it via {{organization_logo_url}}
  // and mail clients fetch images unauthenticated) and merges the resulting URL
  // into the org's existing branding config. Never store the image bytes
  // themselves in Postgres (see CLAUDE.md: files belong in MinIO, not the DB).
  uploadLogo: async (tenantId: string, buffer: Buffer, mimeType: string) => {
    const ext = mimeType.split("/")[1]?.replace("+xml", "") || "png";
    const storageKey = `${tenantId}/branding/logo-${uuidv4()}.${ext}`;
    await minioClient.putObject(PUBLIC_BUCKET_NAME, storageKey, buffer, buffer.length, {
      "Content-Type": mimeType,
    });
    const logoUrl = publicObjectUrl(storageKey);

    return withTenantTransaction(tenantId, async (tx) => {
      const [existing] = await tx
        .select({ branding: organization.branding })
        .from(organization)
        .where(eq(organization.id, tenantId))
        .limit(1);
      const merged = { ...((existing?.branding as object) ?? {}), logoUrl };
      const [row] = await tx
        .update(organization)
        .set({ branding: merged as any })
        .where(eq(organization.id, tenantId))
        .returning({ branding: organization.branding });
      return row?.branding ?? null;
    });
  },

  getDataRetention: async (tenantId: string) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [row] = await tx
        .select({ dataRetentionConfig: organization.dataRetentionConfig })
        .from(organization)
        .where(eq(organization.id, tenantId))
        .limit(1);
      return row?.dataRetentionConfig ?? null;
    });
  },

  updateDataRetention: async (tenantId: string, config: unknown) => {
    return withTenantTransaction(tenantId, async (tx) => {
      const [row] = await tx
        .update(organization)
        .set({ dataRetentionConfig: config as any })
        .where(eq(organization.id, tenantId))
        .returning({ dataRetentionConfig: organization.dataRetentionConfig });
      return row?.dataRetentionConfig ?? null;
    });
  },

  findAllWithRetentionConfigs: async () => {
    return withSuperAdminTransaction(async (tx) => {
      return tx
        .select({
          id: organization.id,
          dataRetentionConfig: organization.dataRetentionConfig,
        })
        .from(organization)
        .where(eq(organization.status, "active"));
    });
  },

  // Only Super Admins can delete orgs
  remove: async (id: string) => {
    return withSuperAdminTransaction(async (tx) => {
      // The platform organization (the seeded org that owns the SUPER_ADMIN) is
      // the system root tenant — never deletable.
      const [root] = await tx
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.organizationId, id), eq(user.globalRole, "SUPER_ADMIN")))
        .limit(1);
      if (root) {
        throw new Error("The platform organization cannot be deleted");
      }
      await tx.delete(organization).where(eq(organization.id, id));
    });
  },
};
