import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { ApiTokenService } from "./api-token.service";
import { ResponseHandler } from "../../lib/response";
import { authMiddleware, JwtPayload } from "../../middleware/auth.middleware";
import { requirePermission } from "../../middleware/permission.middleware";
import { createApiTokenSchema } from "@help-desk/shared";
import { PERMISSIONS } from "../permission/permission.constants";

const router = new Hono<{ Variables: { tenantId: string; user: JwtPayload; permissions: string[] } }>()
  .use("*", authMiddleware())

  .get("/", requirePermission(PERMISSIONS.API_TOKEN_READ, PERMISSIONS.API_TOKEN_MANAGE), async (c) => {
    try {
      const tenantId = c.get("tenantId");
      const user = c.get("user");
      if (!tenantId) return ResponseHandler.unauthorized(c, "Tenant ID required");

      const actor = { userId: user.userId, permissions: c.get("permissions") ?? [] };
      const data = await ApiTokenService.list(tenantId, actor);
      return c.json({ success: true, data, message: "Fetched API tokens" });
    } catch (error) {
      return ResponseHandler.internalServerError(c, "Internal Server Error", error);
    }
  })

  // Scopes an actor is currently allowed to grant to a new token — their own
  // effective permissions (or the full catalog, if they hold "*"). Drives the
  // scope picker in the create-token UI; also re-checked server-side on create.
  .get("/scopes", requirePermission(PERMISSIONS.API_TOKEN_CREATE, PERMISSIONS.API_TOKEN_MANAGE), async (c) => {
    try {
      const permissions = c.get("permissions") ?? [];
      const isAdmin = permissions.includes("*");
      const scopes = isAdmin ? Object.values(PERMISSIONS) : permissions;
      return c.json({ success: true, data: { scopes, canGrantFullAccess: isAdmin }, message: "Grantable scopes" });
    } catch (error) {
      return ResponseHandler.internalServerError(c, "Internal Server Error", error);
    }
  })

  .post("/", requirePermission(PERMISSIONS.API_TOKEN_CREATE), zValidator("json", createApiTokenSchema), async (c) => {
    try {
      const tenantId = c.get("tenantId");
      const user = c.get("user");
      if (!tenantId) return ResponseHandler.unauthorized(c, "Tenant ID required");

      const actor = { userId: user.userId, permissions: c.get("permissions") ?? [] };
      const body = c.req.valid("json");
      const data = await ApiTokenService.create(tenantId, actor, body);
      return c.json({ success: true, data, message: "Created API token" }, 201);
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message.startsWith("Cannot grant scopes") ||
          error.message.startsWith("Unknown scope") ||
          error.message.startsWith("Only an organization admin"))
      ) {
        return ResponseHandler.badRequest(c, error.message);
      }
      return ResponseHandler.internalServerError(c, "Internal Server Error", error);
    }
  })

  .delete("/:id", requirePermission(PERMISSIONS.API_TOKEN_REVOKE, PERMISSIONS.API_TOKEN_MANAGE), async (c) => {
    try {
      const tenantId = c.get("tenantId");
      const user = c.get("user");
      if (!tenantId) return ResponseHandler.unauthorized(c, "Tenant ID required");

      const actor = { userId: user.userId, permissions: c.get("permissions") ?? [] };
      const data = await ApiTokenService.revoke(tenantId, actor, c.req.param("id")!);
      if (!data) return ResponseHandler.notFound(c, "Not found");
      return c.json({ success: true, data, message: "Revoked API token" });
    } catch (error) {
      if (error instanceof Error && error.message === "Forbidden: not your token") {
        return ResponseHandler.forbidden(c, error.message);
      }
      return ResponseHandler.internalServerError(c, "Internal Server Error", error);
    }
  });

export default router;
