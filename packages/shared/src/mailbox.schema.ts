import { z } from "zod";

// Extraction of ticket fields from form-notification emails (web form → email
// gateways). Field aliases extend the parser defaults; keys are canonical field
// names (name, email, subject, message, phone), values are label variants as
// they appear in the email body.
export const formParsingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  // Gateway sender addresses that trigger parsing. Exact address, or
  // "@domain.com" to match a whole domain.
  detectFrom: z.array(z.string()).default([]),
  // Subject substrings that trigger parsing (case-insensitive).
  detectSubject: z.array(z.string()).default([]),
  fieldAliases: z.record(z.string(), z.array(z.string())).optional(),
});

export type FormParsingConfig = z.infer<typeof formParsingConfigSchema>;

export const createMailboxSchema = z.object({
  organizationId: z.string().uuid(),
  emailAddress: z.string().email("validation.email"),
  imapHost: z.string().min(1, "validation.imapHostRequired").optional(),
  imapPort: z.number().int().min(1).max(65535).optional(),
  imapUser: z.string().optional(),
  imapPassword: z.string().optional(),
  imapSecure: z.boolean().default(true),
  smtpHost: z.string().min(1, "validation.smtpHostRequired").optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
  smtpUser: z.string().optional(),
  smtpPassword: z.string().optional(),
  smtpSecure: z.boolean().default(true),
  isActive: z.boolean().optional(),
  formParsingConfig: formParsingConfigSchema.nullable().optional(),
});

export const updateMailboxSchema = createMailboxSchema.partial().omit({ organizationId: true });

export type CreateMailboxInput = z.infer<typeof createMailboxSchema>;
export type UpdateMailboxInput = z.infer<typeof updateMailboxSchema>;
