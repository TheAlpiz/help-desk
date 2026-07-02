import { describe, it, expect } from "vitest";
import { EmailFormParser } from "./email-form-parser.service";
import type { FormParsingConfig } from "@help-desk/shared";

const enabled = (over: Partial<FormParsingConfig> = {}): FormParsingConfig => ({
  enabled: true,
  detectFrom: [],
  detectSubject: [],
  ...over,
});

describe("EmailFormParser.shouldAttempt", () => {
  it("never attempts when config missing or disabled", () => {
    expect(EmailFormParser.shouldAttempt(null, "a@b.com", "x")).toBe(false);
    expect(EmailFormParser.shouldAttempt(undefined, "a@b.com", "x")).toBe(false);
    expect(
      EmailFormParser.shouldAttempt({ enabled: false, detectFrom: [], detectSubject: [] }, "a@b.com", "x"),
    ).toBe(false);
  });

  it("matches exact gateway sender case-insensitively", () => {
    const cfg = enabled({ detectFrom: ["noreply@tulparai.com"] });
    expect(EmailFormParser.shouldAttempt(cfg, "NoReply@TulparAI.com", "anything")).toBe(true);
    expect(EmailFormParser.shouldAttempt(cfg, "human@firma.com", "anything")).toBe(false);
  });

  it("matches @domain entries against the whole domain", () => {
    const cfg = enabled({ detectFrom: ["@tulparai.com"] });
    expect(EmailFormParser.shouldAttempt(cfg, "forms@tulparai.com", "x")).toBe(true);
    expect(EmailFormParser.shouldAttempt(cfg, "forms@other.com", "x")).toBe(false);
  });

  it("matches subject substrings case-insensitively", () => {
    const cfg = enabled({ detectSubject: ["yeni destek mesajı"] });
    expect(EmailFormParser.shouldAttempt(cfg, "any@x.com", "FW: Yeni destek mesajı")).toBe(true);
    expect(EmailFormParser.shouldAttempt(cfg, "any@x.com", "Fatura hakkında")).toBe(false);
  });

  it("attempts everything when no triggers configured (structural guard applies later)", () => {
    expect(EmailFormParser.shouldAttempt(enabled(), "any@x.com", "whatever")).toBe(true);
  });
});

describe("EmailFormParser.extract — plain text", () => {
  it("parses the Turkish contact-form layout", () => {
    const text = [
      "Yeni destek mesajı",
      "Ad Soyad: Final Test",
      "E-posta: final@firma.com",
      "Konu: Genel",
      "Mesaj:",
      "Kurulum sonrasi dogrulama",
    ].join("\n");

    const result = EmailFormParser.extract({ text });
    expect(result).not.toBeNull();
    expect(result!.email).toBe("final@firma.com");
    expect(result!.name).toBe("Final Test");
    expect(result!.subject).toBe("Genel");
    expect(result!.message).toBe("Kurulum sonrasi dogrulama");
  });

  it("collects multi-line messages until the next labelled row", () => {
    const text = [
      "Ad Soyad: Ali Veli",
      "Mesaj:",
      "İlk satır",
      "İkinci satır",
      "E-posta: ali@ornek.com",
    ].join("\n");

    const result = EmailFormParser.extract({ text });
    expect(result!.message).toBe("İlk satır\nİkinci satır");
    expect(result!.email).toBe("ali@ornek.com");
  });

  it("normalizes diacritics and casing in labels", () => {
    const text = ["ADI SOYADI: Ayşe Yılmaz", "E-POSTA: ayse@ornek.com", "KONU: Fatura"].join("\n");
    const result = EmailFormParser.extract({ text });
    expect(result!.name).toBe("Ayşe Yılmaz");
    expect(result!.email).toBe("ayse@ornek.com");
    expect(result!.subject).toBe("Fatura");
  });

  it("parses English form labels out of the box", () => {
    const text = ["Name: John Doe", "Email: john@example.com", "Message: Need help"].join("\n");
    const result = EmailFormParser.extract({ text });
    expect(result!.name).toBe("John Doe");
    expect(result!.email).toBe("john@example.com");
    expect(result!.message).toBe("Need help");
  });

  it("supports custom field aliases from config", () => {
    const cfg = enabled({ fieldAliases: { email: ["gönderen adresi"], name: ["müşteri"] } });
    const text = ["Müşteri: Test Kişi", "Gönderen Adresi: musteri@firma.com"].join("\n");
    const result = EmailFormParser.extract({ text }, cfg);
    expect(result!.email).toBe("musteri@firma.com");
    expect(result!.name).toBe("Test Kişi");
  });

  it("rejects ordinary human email with only a signature email line", () => {
    const text = [
      "Merhaba,",
      "Fatura konusunda yardım rica ederim. Detayları ekte bulabilirsiniz.",
      "Email: human@company.com",
    ].join("\n");
    expect(EmailFormParser.extract({ text })).toBeNull();
  });

  it("rejects bodies with no email field at all", () => {
    const text = ["Ad Soyad: Test", "Konu: Genel", "Mesaj: içerik"].join("\n");
    expect(EmailFormParser.extract({ text })).toBeNull();
  });

  it("does not treat long prose containing a colon as a label", () => {
    const text = [
      "Ad Soyad: Test",
      "E-posta: t@x.com",
      "Mesaj:",
      "Hata mesajı şu şekilde görünüyor lütfen kontrol eder misiniz: connection refused",
    ].join("\n");
    const result = EmailFormParser.extract({ text });
    expect(result!.message).toContain("connection refused");
  });
});

describe("EmailFormParser.extract — HTML", () => {
  it("parses table-based form emails", () => {
    const html = `
      <table>
        <tr><td>Ad Soyad</td><td><strong>Final Test</strong></td></tr>
        <tr><td>E-posta</td><td><a href="mailto:final@firma.com">final@firma.com</a></td></tr>
        <tr><td>Konu</td><td>Genel</td></tr>
        <tr><td>Mesaj:</td><td>Kurulum sonrasi dogrulama</td></tr>
      </table>`;

    const result = EmailFormParser.extract({ html });
    expect(result!.email).toBe("final@firma.com");
    expect(result!.name).toBe("Final Test");
    expect(result!.subject).toBe("Genel");
    expect(result!.message).toBe("Kurulum sonrasi dogrulama");
  });

  it("parses div/br based form emails and decodes entities", () => {
    const html =
      "<div>Ad Soyad: G&uuml;l Test</div><div>E-posta: gul@firma.com</div>Mesaj:<br>Sat&#305;r bir<br>Sat&#305;r iki";
    const result = EmailFormParser.extract({ html });
    expect(result!.email).toBe("gul@firma.com");
    expect(result!.message).toBe("Satır bir\nSatır iki");
  });

  it("ignores style/script blocks", () => {
    const html = `<style>td:hover { color: red }</style><p>Ad Soyad: X Y</p><p>E-posta: x@y.com</p>`;
    const result = EmailFormParser.extract({ html });
    expect(result!.email).toBe("x@y.com");
  });
});
