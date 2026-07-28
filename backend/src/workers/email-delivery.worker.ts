import { Worker, Job, Queue } from "bullmq";
import nodemailer from "nodemailer";
import { withSuperAdminTransaction } from "../infra/db";
import { mailbox } from "../modules/mailbox/mailbox.schema";
import { emailSend } from "../modules/email/email.schema";
import { attachment } from "../modules/attachment/attachment.schema";
import { eq, inArray } from "drizzle-orm";
import { env } from "../infra/env";
import { decryptSecret } from "../infra/crypto";
import { buildVariableMap, interpolate } from "../modules/email/variable-renderer";
import { resolveSignature, wrapSignature } from "../modules/email/signature-resolver";
import { injectTracking } from "../modules/email/email-tracking";
import { minioClient, BUCKET_NAME } from "../infra/minio";

export interface EmailDeliveryJobData {
  mailboxId: string;
  to: string;
  subject: string;
  html: string;
  ticketId: string;
  templateType?: string;
  /** ID of the agent who triggered this send — used to resolve {{agent_*}} variables. */
  senderId?: string | null;
  inReplyTo?: string;
  references?: string;
  /** attachment.id rows (already validated to belong to this ticket) to attach to the outbound mail. */
  attachmentIds?: string[];
}

// Most SMTP relays cap total message size around 25MB; base64 inflates raw
// bytes by ~33%, so keep the raw attachment payload comfortably under that.
const MAX_TOTAL_ATTACHMENT_BYTES = 18 * 1024 * 1024;

async function bufferFromStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const redisConfig = {
  host: env.REDIS_HOST,
  port: parseInt(env.REDIS_PORT),
  password: env.REDIS_PASSWORD || undefined,
};

export const emailDeliveryQueue = new Queue<EmailDeliveryJobData>("email-delivery", {
  connection: redisConfig,
});

export class EmailDeliveryWorker {
  private worker: Worker;

  constructor(redisConfig: { host: string; port: number; password?: string }) {
    this.worker = new Worker(
      "email-delivery",
      async (job: Job<EmailDeliveryJobData>) => {
        await this.processJob(job);
      },
      { connection: redisConfig },
    );

    this.worker.on("completed", (job) => {
      console.log(`Email delivery job ${job.id} completed.`);
    });

    this.worker.on("failed", (job, err) => {
      console.error(`Email delivery job ${job?.id} failed:`, err);
    });
  }

  private async processJob(job: Job<EmailDeliveryJobData>) {
    const { mailboxId, to, subject, html, ticketId, senderId, templateType, inReplyTo, references, attachmentIds } =
      job.data;

    const { mbx, vars, signatureHtml, organizationId } = await withSuperAdminTransaction(async (tx) => {
      const [mbx] = await tx.select().from(mailbox).where(eq(mailbox.id, mailboxId)).limit(1);
      if (!mbx) return { mbx: null, vars: {}, signatureHtml: null, organizationId: "" };

      const [vars, signatureHtml] = await Promise.all([
        buildVariableMap(tx, ticketId, mailboxId, senderId),
        resolveSignature(tx, mbx.organizationId, senderId, { ticketId, mailboxId }),
      ]);
      return { mbx, vars, signatureHtml, organizationId: mbx.organizationId };
    });

    if (!mbx) throw new Error("Mailbox not found");
    if (!mbx.smtpHost) throw new Error("SMTP configuration missing for mailbox");

    const transporter = nodemailer.createTransport({
      host: mbx.smtpHost,
      port: mbx.smtpPort || 587,
      secure: mbx.smtpSecure || false,
      auth: {
        user: mbx.smtpUser || "",
        pass: decryptSecret(mbx.smtpPasswordEncrypted) || "",
      },
      tls: { rejectUnauthorized: false },
    });

    const baseSubject = subject.includes(`[TICKET-${ticketId}]`)
      ? subject
      : `[TICKET-${ticketId}] ${subject}`;

    const renderedSubject = interpolate(baseSubject, vars);

    let renderedHtml = interpolate(html, vars);
    if (signatureHtml) {
      renderedHtml += wrapSignature(interpolate(signatureHtml, vars));
    }

    // Insert send record and get trackingId, then inject tracking beacons
    const [sendRecord] = await withSuperAdminTransaction(async (tx) =>
      tx
        .insert(emailSend)
        .values({
          organizationId,
          ticketId,
          mailboxId,
          recipientEmail: to,
          templateType: templateType ?? null,
          subject: renderedSubject,
        })
        .returning({ id: emailSend.id, trackingId: emailSend.trackingId }),
    );

    const trackedHtml = injectTracking(renderedHtml, sendRecord.trackingId, env.APP_BASE_URL);

    const mailAttachments = attachmentIds?.length
      ? await this.loadAttachments(organizationId, attachmentIds)
      : undefined;

    await transporter.sendMail({
      from: `"${mbx.emailAddress}" <${mbx.emailAddress}>`,
      to,
      subject: renderedSubject,
      html: trackedHtml,
      inReplyTo,
      references,
      attachments: mailAttachments,
    });
  }

  // Best-effort: a broken/oversized attachment should never block the reply
  // itself from going out. Skips over the size cap entirely (all-or-nothing —
  // a partially-attached reply would be confusing) rather than partially send.
  private async loadAttachments(organizationId: string, attachmentIds: string[]) {
    try {
      const rows = await withSuperAdminTransaction(async (tx) =>
        tx
          .select({
            id: attachment.id,
            filename: attachment.filename,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            storageKey: attachment.storageKey,
          })
          .from(attachment)
          .where(inArray(attachment.id, attachmentIds)),
      );

      const totalBytes = rows.reduce((sum, r) => sum + r.sizeBytes, 0);
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        console.warn(
          `EmailDeliveryWorker: skipping attachments for org ${organizationId} — ${totalBytes} bytes exceeds cap`,
        );
        return undefined;
      }

      const files = await Promise.all(
        rows.map(async (r) => {
          const stream = await minioClient.getObject(BUCKET_NAME, r.storageKey);
          const content = await bufferFromStream(stream);
          return { filename: r.filename, content, contentType: r.mimeType };
        }),
      );
      return files;
    } catch (err) {
      console.error("EmailDeliveryWorker: failed to load attachments, sending without them:", err);
      return undefined;
    }
  }

  public async close() {
    await this.worker.close();
  }
}
