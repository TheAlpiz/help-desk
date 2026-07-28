import { ImapFlow } from "imapflow";
import { simpleParser, ParsedMail } from "mailparser";
import sanitizeHtml from "sanitize-html";
import { stripQuotedReplyHtml, stripQuotedReplyText } from "../lib/email-reply-parser";
import type { FormParsingConfig } from "@help-desk/shared";
import { EmailFormParser } from "../services/email-form-parser.service";
import { TicketService } from "../modules/ticket/ticket.service";
import { TicketFilterService } from "../modules/ticket-filter/ticket-filter.service";
import { AttachmentService } from "../modules/attachment/attachment.service";
import { withTenantTransaction, withSuperAdminTransaction } from "../infra/db";
import { contact } from "../modules/contact/contact.schema";
import { mailbox as mailboxTable } from "../modules/mailbox/mailbox.schema";
import { ticketMessage } from "../modules/ticket/ticket-message.schema";
import { eq, and } from "drizzle-orm";
import { env } from "../infra/env";

export class EmailIngestionWorker {
  private client: ImapFlow;
  private organizationId: string;
  private mailboxId: string;

  private disconnectHandler?: () => void;

  constructor(
    private imapConfig: { host: string; port: number; secure: boolean; auth: { user: string; pass: string }; tls?: { rejectUnauthorized: boolean } },
    organizationId: string,
    mailboxId: string,
    private formParsingConfig: FormParsingConfig | null = null
  ) {
    this.organizationId = organizationId;
    this.mailboxId = mailboxId;
    this.client = new ImapFlow({
      host: imapConfig.host,
      port: imapConfig.port,
      secure: imapConfig.secure,
      auth: imapConfig.auth,
      tls: imapConfig.tls,
      logger: false,
    });

    this.client.on("error", (err) => {
      console.error(`ImapFlow error for ${this.mailboxId}:`, err);
      if (this.disconnectHandler) this.disconnectHandler();
    });

    this.client.on("close", () => {
      console.warn(`ImapFlow connection closed for ${this.mailboxId}`);
      if (this.disconnectHandler) this.disconnectHandler();
    });
  }

  public onDisconnect(handler: () => void) {
    this.disconnectHandler = handler;
  }

  public async start() {
    await this.client.connect();
    await this.client.mailboxOpen("INBOX");

    this.client.on("exists", (data) => {
      console.log(`New email received in mailbox ${this.mailboxId}. Total: ${data.count}`);
      this.fetchNewEmails();
    });

    await this.fetchNewEmails();
  }

  private async fetchNewEmails() {
    let processed = 0;
    try {
      // Buffer all messages first — cannot issue other IMAP commands
      // (messageFlagsAdd) while the fetch iterator is still open.
      const buffered: { uid: number; source: Buffer }[] = [];
      for await (const message of this.client.fetch({ seen: false }, { source: true, uid: true })) {
        if (message.source) {
          buffered.push({ uid: message.uid, source: message.source });
        }
      }

      for (const message of buffered) {
        const parsed = await simpleParser(message.source);
        await this.processEmail(parsed);
        await this.client.messageFlagsAdd({ uid: message.uid }, ["\\Seen"], { uid: true });
        processed++;
      }
    } catch (err) {
      console.error(`Error fetching emails for mailbox ${this.mailboxId}:`, err);
    }

    if (processed > 0) {
      await withSuperAdminTransaction(async (tx) =>
        tx
          .update(mailboxTable)
          .set({ lastSyncAt: new Date() })
          .where(eq(mailboxTable.id, this.mailboxId))
      ).catch((err) =>
        console.error(`EmailIngestionWorker: Failed to update lastSyncAt for ${this.mailboxId}:`, err)
      );
      console.log(`EmailIngestionWorker: Processed ${processed} email(s) for mailbox ${this.mailboxId}`);
    }
  }

  /**
   * True when the sender address is the platform from-address or one of this
   * organization's own monitored mailboxes — i.e. mail the system itself sent.
   */
  private async isSelfSender(senderEmail: string): Promise<boolean> {
    const sender = senderEmail.toLowerCase();
    if (env.SMTP_FROM && sender === env.SMTP_FROM.toLowerCase()) return true;

    const blocklist = env.EMAIL_INGEST_BLOCKLIST.split(",")
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);
    if (blocklist.includes(sender)) return true;

    const own = await withSuperAdminTransaction(async (tx) =>
      tx
        .select({ emailAddress: mailboxTable.emailAddress })
        .from(mailboxTable)
        .where(eq(mailboxTable.organizationId, this.organizationId)),
    ).catch(() => [] as { emailAddress: string }[]);

    return own.some((m) => m.emailAddress.toLowerCase() === sender);
  }

  private async resolveOrCreateContact(senderEmail: string, senderName: string): Promise<string> {
    const existing = await withTenantTransaction(this.organizationId, async (tx) =>
      tx
        .select({ id: contact.id })
        .from(contact)
        .where(and(eq(contact.email, senderEmail), eq(contact.organizationId, this.organizationId)))
        .limit(1)
    );

    if (existing.length > 0) {
      return existing[0].id;
    }

    const nameParts = senderName.trim().split(" ");
    const firstName = nameParts[0] || "Unknown";
    const lastName = nameParts.slice(1).join(" ") || "";

    const created = await withTenantTransaction(this.organizationId, async (tx) =>
      tx
        .insert(contact)
        .values({ organizationId: this.organizationId, email: senderEmail, firstName, lastName })
        .returning({ id: contact.id })
    );

    console.log(`EmailIngestionWorker: Created contact ${senderEmail} (${created[0].id})`);
    return created[0].id;
  }

  private async processEmail(parsed: ParsedMail) {
    // Auto-responder loop protection
    const autoSubmitted = parsed.headers.get("auto-submitted") as string | undefined;
    const xAutoreply = parsed.headers.get("x-autoreply") as string | undefined;
    const xAutoSuppress = parsed.headers.get("x-auto-response-suppress") as string | undefined;
    if ((autoSubmitted && autoSubmitted !== "no") || xAutoreply || xAutoSuppress) {
      console.log("EmailIngestionWorker: Ignored auto-responder email.");
      return;
    }

    let senderEmail = parsed.from?.value[0]?.address || "unknown@unknown.com";
    let senderName = parsed.from?.value[0]?.name || senderEmail;
    let subject = parsed.subject || "No Subject";

    // Form-notification emails (web form → email gateway): the real requester
    // is in the body, not the From header. Extract before the self-sender and
    // filter checks so the effective sender is the actual person — otherwise
    // a blocklisted gateway address would drop the mail entirely.
    let formMessage: string | null = null;
    if (EmailFormParser.shouldAttempt(this.formParsingConfig, senderEmail, subject)) {
      const extracted = EmailFormParser.extract(
        { text: parsed.text ?? undefined, html: typeof parsed.html === "string" ? parsed.html : undefined },
        this.formParsingConfig,
      );
      if (extracted) {
        console.log(
          `EmailIngestionWorker: Form submission detected — requester ${extracted.email} (was ${senderEmail}).`,
        );
        senderEmail = extracted.email;
        if (extracted.name) senderName = extracted.name;
        if (extracted.subject) subject = extracted.subject;
        if (extracted.message) formMessage = extracted.message;
      }
    }

    // Self-sender loop protection: if the sender is one of our own monitored
    // mailboxes (or the platform from-address), this is mail the system sent —
    // ingesting it would create a ticket, fire a notification, and loop forever.
    if (await this.isSelfSender(senderEmail)) {
      console.log(`EmailIngestionWorker: Ignored mail from own/blocked address ${senderEmail}.`);
      return;
    }

    const safeHtml = parsed.html
      ? sanitizeHtml(stripQuotedReplyHtml(parsed.html), {
          allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img"]),
          allowedAttributes: { ...sanitizeHtml.defaults.allowedAttributes, img: ["src", "alt"] },
        })
      : "";
    const strippedText = parsed.text ? stripQuotedReplyText(parsed.text) : parsed.text;
    const content = formMessage || safeHtml || strippedText || "No Content";

    // Inbound filter rules (admin-configured): drop blocked senders/subjects
    // before any ticket, contact, or attachment work happens.
    try {
      const hit = await TicketFilterService.evaluate(this.organizationId, { email: senderEmail, subject });
      if (hit) {
        console.log(`EmailIngestionWorker: Dropped mail from ${senderEmail} — filter rule "${hit.name}".`);
        return;
      }
    } catch (err) {
      console.error("EmailIngestionWorker: filter evaluation failed, proceeding:", err);
    }

    let contactId: string;
    try {
      contactId = await this.resolveOrCreateContact(senderEmail, senderName);
    } catch (err) {
      console.error(`EmailIngestionWorker: Failed to resolve contact ${senderEmail}:`, err);
      return;
    }

    // Threading: RFC headers first, subject fallback second
    const inReplyTo = parsed.inReplyTo;
    let targetTicketId: string | null = null;

    if (inReplyTo) {
      const existing = await withTenantTransaction(this.organizationId, async (tx) =>
        tx
          .select({ ticketId: ticketMessage.ticketId })
          .from(ticketMessage)
          .where(eq((ticketMessage as any).emailMessageId, inReplyTo))
          .limit(1)
      ).catch(() => []);
      if (existing.length > 0) targetTicketId = existing[0].ticketId;
    }

    if (!targetTicketId) {
      const match = subject.match(/\[TICKET-([a-f0-9-]+)\]/i);
      if (match?.[1]) targetTicketId = match[1];
    }

    const emailMessageId = parsed.messageId ?? undefined;
    let resolvedTicketId: string | null = null;

    if (targetTicketId) {
      try {
        const replyInput = { content, type: "PUBLIC_REPLY" as const, emailMessageId, contactId };
        await TicketService.addMessage(this.organizationId, targetTicketId, null, replyInput);
        resolvedTicketId = targetTicketId;
        console.log(`EmailIngestionWorker: Added reply to ticket ${targetTicketId}`);
      } catch (err) {
        console.error(`EmailIngestionWorker: Failed to add message to ticket ${targetTicketId}:`, err);
      }
    } else {
      try {
        const ticketInput = {
          subject,
          initialMessage: content,
          priority: "medium" as const,
          mailboxId: this.mailboxId,
          emailMessageId,
        };
        const created = await TicketService.createTicketFromEmail(this.organizationId, contactId, ticketInput);
        resolvedTicketId = created.id;
        console.log(`EmailIngestionWorker: Created ticket ${created.id} from email "${subject}"`);
      } catch (err) {
        console.error("EmailIngestionWorker: Failed to create ticket from email:", err);
      }
    }

    // Attachments are linked to the real ticket once it's known — not appended
    // as text — so they show up in the ticket's actual attachments panel
    // (entityType "TICKET") instead of as a raw path string in the message body.
    if (resolvedTicketId) {
      for (const att of parsed.attachments) {
        try {
          await AttachmentService.ingestServerSide(this.organizationId, {
            entityType: "TICKET",
            entityId: resolvedTicketId,
            filename: att.filename || "attachment",
            mimeType: att.contentType || "application/octet-stream",
            buffer: att.content,
          });
        } catch (err) {
          console.error(`EmailIngestionWorker: Failed to ingest attachment for ticket ${resolvedTicketId}:`, err);
        }
      }
    }
  }

  public async stop() {
    await this.client.logout();
  }
}
