import { Context, Next } from "hono";
import { ResponseHandler } from "../lib/response";
import { JwtPayload } from "./auth.middleware";
import { PermissionService } from "../modules/permission/permission.service";

/**
 * RBAC gate. Allows the request when the authenticated user holds at least one of
 * the required permissions (or the wildcard "*").
 *
 * Fine-grained, row-level decisions (ownership / department / assignee) are ABAC
 * and live in the services — see abac.service.ts. This middleware only answers
 * "may this user perform this kind of action at all?".
 */
// Narrows a user's RBAC permission set down to an API token's granted scopes.
// A token can never exceed what its owning user actually holds (enforced at mint
// time in ApiTokenService.create), so this is a pure intersection — scope "*"
// means "whatever the user currently holds" (stays live as the user's roles change).
function applyTokenScopes(userPermissions: string[], scopes: string[]): string[] {
  if (scopes.includes("*")) return userPermissions;
  // Admin ("*") scoped down to a token: the limiting factor is purely the token's
  // granted scopes (already validated as real permission strings at mint time).
  if (userPermissions.includes("*")) return scopes;
  return userPermissions.filter((p) => scopes.includes(p));
}

export const requirePermission =
  (...requiredPermissions: string[]) =>
  async (c: Context, next: Next) => {
    const user = c.get("user") as JwtPayload | undefined;
    if (!user) return ResponseHandler.unauthorized(c, "Authentication required");

    let userPermissions = await PermissionService.getEffectivePermissions(
      user.organizationId,
      user.userId,
      user.globalRole,
    );

    if (user.apiTokenScopes) {
      userPermissions = applyTokenScopes(userPermissions, user.apiTokenScopes);
    }

    const allowed =
      userPermissions.includes("*") ||
      requiredPermissions.some((req) => userPermissions.includes(req));

    if (!allowed) {
      return ResponseHandler.forbidden(c, "Insufficient permissions");
    }

    // Expose resolved permissions so services can apply ABAC row scoping.
    c.set("permissions", userPermissions);

    await next();
  };
