import type { FormParsingConfig } from "@help-desk/shared";

/**
 * Extracts structured ticket fields from form-notification emails — the mails
 * that web-form-to-email gateways send ("Yeni destek mesajı", contact-form
 * plugins, etc.). These arrive from the gateway's address with the real
 * requester buried in the body as label/value rows, so the ingestion worker
 * uses this to recover the actual requester, subject and message.
 *
 * The parser is structural, not template-specific: it walks the body line by
 * line (HTML tables and plain text alike), splits each row into label/value,
 * and matches labels against an alias dictionary. New form layouts work as
 * long as they are label/value shaped; new label spellings are added as
 * aliases in the mailbox's formParsingConfig — no code change.
 */

export interface ExtractedFormSubmission {
  email: string;
  name?: string;
  subject?: string;
  message?: string;
  /** Every label/value pair found, keyed by canonical field or raw label. */
  fields: Record<string, string>;
}

const DEFAULT_FIELD_ALIASES: Record<string, string[]> = {
  name: ["ad soyad", "adi soyadi", "ad-soyad", "isim", "name", "full name", "fullname", "your name"],
  email: ["e-posta", "eposta", "e posta", "e-mail", "email", "mail", "your email"],
  subject: ["konu", "baslik", "subject", "title"],
  message: ["mesaj", "mesajiniz", "message", "aciklama", "description", "icerik", "content", "yorum", "comment", "your message"],
  phone: ["telefon", "phone", "gsm", "tel", "cep", "cep telefonu"],
};

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

// Longest label we treat as a label; anything longer before a colon is prose.
const MAX_LABEL_LENGTH = 40;

/**
 * Case-fold + strip Turkish/latin diacritics so "Adı Soyadı", "ADI SOYADI"
 * and "adi soyadi" all normalize to the same key.
 */
const normalizeLabel = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[*:\u00a0]/g, " ")
    .replace(/[*: ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const decodeEntities = (s: string): string =>
  s
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/gi, "&");

/**
 * Flattens HTML into lines. Table cells become tab-separated so
 * <tr><td>Label</td><td>Value</td></tr> parses the same as "Label: Value".
 */
const htmlToLines = (html: string): string[] =>
  decodeEntities(
    html
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
      .replace(/<\/(td|th)>/gi, "\t")
      .replace(/<\/(tr|p|div|li|h[1-6]|table)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .split("\n")
    .map((l) => l.replace(/\t+/g, "\t").trim())
    .filter((l) => l.length > 0);

const splitPair = (line: string): { label: string; value: string } | null => {
  const tabIdx = line.indexOf("\t");
  if (tabIdx > 0) {
    return {
      label: line.slice(0, tabIdx),
      value: line.slice(tabIdx + 1).replace(/\t/g, " ").trim(),
    };
  }
  const colonIdx = line.indexOf(":");
  if (colonIdx > 0 && colonIdx <= MAX_LABEL_LENGTH) {
    return { label: line.slice(0, colonIdx), value: line.slice(colonIdx + 1).trim() };
  }
  return null;
};

const buildAliasLookup = (config?: FormParsingConfig | null): Map<string, string> => {
  const lookup = new Map<string, string>();
  const merged: Record<string, string[]> = { ...DEFAULT_FIELD_ALIASES };
  for (const [field, aliases] of Object.entries(config?.fieldAliases ?? {})) {
    merged[field] = [...(merged[field] ?? []), ...aliases];
  }
  for (const [field, aliases] of Object.entries(merged)) {
    for (const alias of aliases) lookup.set(normalizeLabel(alias), field);
  }
  return lookup;
};

export const EmailFormParser = {
  /**
   * Gate: only run extraction for mail that matches the configured gateway
   * sender or subject triggers. With no triggers configured, extraction is
   * attempted on everything and relies on extract()'s structural guard —
   * an email field plus at least one other core field — to avoid mangling
   * ordinary human mail.
   */
  shouldAttempt(
    config: FormParsingConfig | null | undefined,
    senderEmail: string,
    subject: string,
  ): boolean {
    if (!config?.enabled) return false;
    const from = (config.detectFrom ?? []).map((f) => f.trim().toLowerCase()).filter(Boolean);
    const subjects = (config.detectSubject ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (from.length === 0 && subjects.length === 0) return true;

    const sender = senderEmail.toLowerCase();
    const subj = subject.toLowerCase();
    const fromMatch = from.some((f) => (f.startsWith("@") ? sender.endsWith(f) : sender === f));
    const subjectMatch = subjects.some((s) => subj.includes(s));
    return fromMatch || subjectMatch;
  },

  extract(
    input: { text?: string; html?: string },
    config?: FormParsingConfig | null,
  ): ExtractedFormSubmission | null {
    const lookup = buildAliasLookup(config);
    const lines = input.html
      ? htmlToLines(input.html)
      : (input.text ?? "").split("\n").map((l) => l.trim()).filter((l) => l.length > 0);

    const fields: Record<string, string> = {};
    const messageBuf: string[] = [];
    // Message values often sit on the lines after the "Mesaj:" label rather
    // than inline, so once the message label is seen we collect every
    // following line until the next labelled row.
    let collectingMessage = false;

    for (const line of lines) {
      const pair = splitPair(line);
      const field = pair ? lookup.get(normalizeLabel(pair.label)) : undefined;

      if (field === "message") {
        collectingMessage = true;
        if (pair!.value) messageBuf.push(pair!.value);
      } else if (field) {
        collectingMessage = false;
        if (!(field in fields) && pair!.value) fields[field] = pair!.value;
      } else if (collectingMessage) {
        messageBuf.push(line);
      }
    }

    if (messageBuf.length > 0) fields.message = messageBuf.join("\n").trim();

    const emailMatch = fields.email?.match(EMAIL_RE);
    if (!emailMatch) return null;

    // Structural guard: a lone "email:" line (e.g. a human signature) is not
    // a form submission — require at least one more core field.
    const coreHits = ["name", "subject", "message"].filter((f) => fields[f]).length;
    if (coreHits === 0) return null;

    return {
      email: emailMatch[0].toLowerCase(),
      name: fields.name,
      subject: fields.subject,
      message: fields.message,
      fields,
    };
  },
};
