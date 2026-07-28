import { z } from "zod";

export const apiTokenResponseSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  userId: z.string().uuid(),
  name: z.string(),
  tokenPrefix: z.string(),
  scopes: z.array(z.string()),
  lastUsedAt: z.union([z.string(), z.date()]).nullable(),
  expiresAt: z.union([z.string(), z.date()]).nullable(),
  revokedAt: z.union([z.string(), z.date()]).nullable(),
  createdAt: z.union([z.string(), z.date()]).nullable(),
  updatedAt: z.union([z.string(), z.date()]).nullable(),
});

export const apiTokenListResponseSchema = z.array(apiTokenResponseSchema);

export type ApiTokenResponse = z.infer<typeof apiTokenResponseSchema>;

// Returned exactly once, at creation — the plaintext secret is never retrievable again.
export const apiTokenCreatedResponseSchema = apiTokenResponseSchema.extend({
  token: z.string(),
});

export type ApiTokenCreatedResponse = z.infer<typeof apiTokenCreatedResponseSchema>;

export const createApiTokenSchema = z.object({
  name: z.string().min(1, "validation.nameRequired").max(255),
  scopes: z.array(z.string()).min(1, "validation.scopesRequired"),
  expiresAt: z.union([z.string(), z.date()]).nullable().optional(),
});

export type CreateApiTokenInput = z.infer<typeof createApiTokenSchema>;
