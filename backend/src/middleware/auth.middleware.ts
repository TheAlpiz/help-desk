import { Context, Next } from "hono";
import { verify } from "jsonwebtoken";
import { env } from "../infra/env";
import { ResponseHandler } from "../lib/response";
import { ApiTokenService, TOKEN_PREFIX } from "../modules/api-token/api-token.service";

export type JwtPayload = {
  userId: string;
  organizationId: string;
  roleIds: string[];
  globalRole: string;
  departmentIds: string[];
  forcePasswordChange: boolean;
  // Present only for API-token-authenticated requests. Narrows RBAC/ABAC to the
  // permissions the token was scoped to — see permission.middleware.
  apiTokenId?: string;
  apiTokenScopes?: string[];
};

export const authMiddleware = () => async (c: Context, next: Next) => {
  const authHeader = c.req.header("Authorization");

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return ResponseHandler.unauthorized(c, "Missing or invalid Authorization header");
  }

  const token = authHeader.substring(7);

  // Personal access tokens (external API integrations) take a separate verification
  // path from user JWTs — distinguishable by their "hd_pat_" prefix.
  if (token.startsWith(TOKEN_PREFIX)) {
    const tokenPayload = await ApiTokenService.verify(token);
    if (!tokenPayload) {
      return ResponseHandler.unauthorized(c, "API token expired, revoked, or invalid");
    }

    const contextTenantId = c.get("tenantId");
    if (contextTenantId && tokenPayload.organizationId !== contextTenantId) {
      return ResponseHandler.forbidden(c, "Token does not belong to this tenant");
    }
    if (!contextTenantId) {
      c.set("tenantId", tokenPayload.organizationId);
    }

    const payload: JwtPayload = {
      userId: tokenPayload.userId,
      organizationId: tokenPayload.organizationId,
      roleIds: tokenPayload.roleIds,
      globalRole: tokenPayload.globalRole,
      departmentIds: tokenPayload.departmentIds,
      forcePasswordChange: tokenPayload.forcePasswordChange,
      apiTokenId: tokenPayload.apiTokenId,
      apiTokenScopes: tokenPayload.apiTokenScopes,
    };
    c.set("user", payload);

    await next();
    return;
  }

  try {
    const payload = verify(token, env.JWT_SECRET) as JwtPayload;

    // Cross-tenant Token Validation Check
    // Compare the token's organizationId to the context's tenantId extracted by tenantMiddleware
    const contextTenantId = c.get("tenantId");
    if (contextTenantId && payload.organizationId !== contextTenantId) {
       return ResponseHandler.forbidden(c, "Token does not belong to this tenant");
    }

    // Guarantee tenantId is always set — fall back to JWT's organizationId if tenant middleware didn't set it
    if (!contextTenantId) {
      c.set("tenantId", payload.organizationId);
    }

    // Pass the user payload into context
    c.set("user", payload);

    await next();
  } catch (err) {
    return ResponseHandler.unauthorized(c, "Token expired or invalid");
  }
};
