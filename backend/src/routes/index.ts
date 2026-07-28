import { Hono } from "hono";
import { OrganizationRouter } from "../modules/organization";
import { UserRouter } from "../modules/user";
import { RoleRouter } from "../modules/role";
import { PermissionRouter } from "../modules/permission";
import { DepartmentRouter } from "../modules/department";
import { MailboxRouter } from "../modules/mailbox";
import { TicketRouter } from "../modules/ticket";
import { TaskRouter } from "../modules/task";
import { SlaRouter, SlaEscalationRuleRouter } from "../modules/sla";
import { AuditLogRouter } from "../modules/audit-log";
import { AuthRouter } from "../modules/auth";
import { AnalyticsRouter } from "../modules/analytics";
import { NotificationRouter } from "../modules/notification";
import { AttachmentRouter } from "../modules/attachment";
import { MacroRouter } from "../modules/macro";
import { AutomationRouter } from "../modules/automation";
import { ExportRouter } from "../modules/export";
import { EmailRouter } from "../modules/email";
import { messagingRouter } from "../modules/messaging";
import { ContactRouter } from "../modules/contact";
import { NoteRouter } from "../modules/note";
import { TicketFilterRouter } from "../modules/ticket-filter";
import { GithubRouter } from "../modules/github";
import { ApiTokenRouter } from "../modules/api-token";

const router = new Hono({ strict: false })
  .route("/auths", AuthRouter)
  .route("/auditLogs", AuditLogRouter)
  .route("/slas", SlaRouter)
  .route("/sla-escalation-rules", SlaEscalationRuleRouter)
  .route("/tasks", TaskRouter)
  .route("/tickets", TicketRouter)
  .route("/mailboxes", MailboxRouter)
  .route("/departments", DepartmentRouter)
  .route("/permissions", PermissionRouter)
  .route("/roles", RoleRouter)
  .route("/users", UserRouter)
  .route("/organizations", OrganizationRouter)
  .route("/analytics", AnalyticsRouter)
  .route("/notifications", NotificationRouter)
  .route("/attachments", AttachmentRouter)
  .route("/macros", MacroRouter)
  .route("/automations", AutomationRouter)
  .route("/exports", ExportRouter)
  .route("/email", EmailRouter)
  .route("/contact", ContactRouter)
  .route("/conversations", messagingRouter)
  .route("/notes", NoteRouter)
  .route("/ticket-filters", TicketFilterRouter)
  .route("/github", GithubRouter)
  .route("/api-tokens", ApiTokenRouter);

export default router;
