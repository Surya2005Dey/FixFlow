// Invoice and service report PDFs.
// The standard PDF fonts only encode WinAnsi, so every string is sanitised before it is drawn.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import { formatDate, invoiceRef, jobRef } from "./constants";
import { db } from "./db";
import { appUrl } from "./notify";

const WIDTH = 595.28; // A4
const HEIGHT = 841.89;
const MARGIN = 48;
const BOTTOM = MARGIN + 20; // leaves room for the footer
const CONTENT = WIDTH - MARGIN * 2;
const INK = rgb(0.06, 0.14, 0.12);
const GREY = rgb(0.42, 0.42, 0.42);
const BRAND = rgb(0.03, 0.5, 0.41);
const LINE = rgb(0.85, 0.85, 0.83);

const rs = (paise: number) =>
  "Rs. " + (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const dateTime = (d: Date) =>
  d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

type Column = { label: string; width: number; right?: boolean };
type TextStyle = { size?: number; bold?: boolean; grey?: boolean; width?: number };

/** A small top-to-bottom layout helper that wraps text and adds pages as needed. */
class Writer {
  pdf: PDFDocument;
  regular: PDFFont;
  strong: PDFFont;
  page: PDFPage;
  y = HEIGHT - MARGIN;
  private supported: Set<number>;

  private constructor(pdf: PDFDocument, regular: PDFFont, strong: PDFFont) {
    this.pdf = pdf;
    this.regular = regular;
    this.strong = strong;
    this.supported = new Set(regular.getCharacterSet());
    this.page = pdf.addPage([WIDTH, HEIGHT]);
  }

  static async create(title: string) {
    const pdf = await PDFDocument.create();
    pdf.setTitle(title);
    return new Writer(
      pdf,
      await pdf.embedFont(StandardFonts.Helvetica),
      await pdf.embedFont(StandardFonts.HelveticaBold),
    );
  }

  /** Replaces anything the font cannot encode, so user input can never break the document. */
  clean(value: string) {
    const text = value
      .normalize("NFC")
      .replace(/\r\n?|[\u2028\u2029]/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[\t\u00a0\u2009\u202f]/g, " ")
      .replace(/₹\s?/g, "Rs. ")
      .replace(/\u2212/g, "-");
    return Array.from(text, (ch) => (ch === "\n" || this.supported.has(ch.codePointAt(0)!) ? ch : "?")).join("");
  }

  private wrap(value: string, font: PDFFont, size: number, width: number) {
    const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;
    const lines: string[] = [];
    for (const paragraph of this.clean(value).split("\n")) {
      let line = "";
      for (const word of paragraph.split(" ")) {
        const joined = line ? `${line} ${word}` : word;
        if (fits(joined)) {
          line = joined;
          continue;
        }
        if (line) lines.push(line);
        line = word;
        if (fits(line)) continue;
        // A single word wider than the column: break it by characters.
        line = "";
        for (const ch of word) {
          if (line && !fits(line + ch)) {
            lines.push(line);
            line = "";
          }
          line += ch;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  ensure(height: number) {
    if (this.y - height >= BOTTOM) return;
    this.page = this.pdf.addPage([WIDTH, HEIGHT]);
    this.y = HEIGHT - MARGIN;
  }

  gap(height: number) {
    this.y -= height;
  }

  /** Draws cells side by side, line by line, so a long cell can continue on the next page. */
  private cells(cells: { text: string; x: number; width: number; right?: boolean; font?: PDFFont; grey?: boolean }[], size = 10) {
    const wrapped = cells.map((c) => this.wrap(c.text, c.font ?? this.regular, size, c.width));
    const height = size * 1.4;
    for (let i = 0; i < Math.max(...wrapped.map((w) => w.length)); i++) {
      this.ensure(height);
      cells.forEach((c, n) => {
        const line = wrapped[n][i];
        if (!line) return;
        const font = c.font ?? this.regular;
        const x = c.right ? c.x + c.width - font.widthOfTextAtSize(line, size) : c.x;
        this.page.drawText(line, { x, y: this.y - size, size, font, color: c.grey ? GREY : INK });
      });
      this.y -= height;
    }
  }

  text(value: string, { size = 10, bold = false, grey = false, width = CONTENT }: TextStyle = {}) {
    this.cells([{ text: value, x: MARGIN, width, font: bold ? this.strong : this.regular, grey }], size);
  }

  rule() {
    this.ensure(6);
    this.page.drawLine({
      start: { x: MARGIN, y: this.y - 3 },
      end: { x: WIDTH - MARGIN, y: this.y - 3 },
      thickness: 0.7,
      color: LINE,
    });
    this.y -= 6;
  }

  heading(label: string) {
    this.gap(10);
    this.ensure(72); // keep a heading together with its first line or table header
    this.page.drawText(this.clean(label.toUpperCase()), {
      x: MARGIN,
      y: this.y - 10,
      size: 10,
      font: this.strong,
      color: BRAND,
    });
    this.y -= 14;
    this.rule();
  }

  field(label: string, value: string) {
    this.cells([
      { text: label, x: MARGIN, width: 110, grey: true },
      { text: value || "-", x: MARGIN + 120, width: CONTENT - 120 },
    ]);
  }

  table(columns: Column[], rows: string[][]) {
    const row = (values: string[], header: boolean) => {
      let x = MARGIN;
      this.cells(
        columns.map((c, i) => {
          const cell = { text: values[i] ?? "", x, width: c.width - 8, right: c.right, grey: header, font: header ? this.strong : this.regular };
          x += c.width;
          return cell;
        }),
        header ? 9 : 10,
      );
      this.rule();
    };
    this.ensure(44);
    row(columns.map((c) => c.label), true);
    rows.forEach((values) => row(values, false));
  }

  async save(footer: string) {
    const pages = this.pdf.getPages();
    const left = this.wrap(footer, this.regular, 8, CONTENT - 80)[0];
    pages.forEach((page, i) => {
      const number = `Page ${i + 1} of ${pages.length}`;
      page.drawText(left, { x: MARGIN, y: MARGIN - 16, size: 8, font: this.regular, color: GREY });
      page.drawText(number, {
        x: WIDTH - MARGIN - this.regular.widthOfTextAtSize(number, 8),
        y: MARGIN - 16,
        size: 8,
        font: this.regular,
        color: GREY,
      });
    });
    return this.pdf.save();
  }
}

const shop = () => ({
  name: process.env.SHOP_NAME || "FixFlow Services",
  phone: process.env.SHOP_PHONE || "",
  address: process.env.SHOP_ADDRESS || "",
});

function letterhead(w: Writer, title: string, width = CONTENT) {
  const s = shop();
  w.text(s.name, { size: 18, bold: true, width });
  if (s.address) w.text(s.address, { grey: true, width });
  if (s.phone) w.text(`Phone: ${s.phone}`, { grey: true, width });
  w.gap(10);
  w.text(title, { size: 15, bold: true, width });
}

/** null when the job has no invoice yet. */
export async function invoicePdf(jobId: string, maskContact = false) {
  // Explicit select: the verification codes are never loaded.
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: {
      number: true,
      title: true,
      category: true,
      address: true,
      area: true,
      isWarrantyClaim: true,
      completedAt: true,
      customer: { select: { name: true, phone: true, email: true } },
      device: { select: { code: true, brand: true, model: true, serialNo: true } },
      invoice: {
        select: { number: true, quoteId: true, total: true, status: true, method: true, paidAt: true, createdAt: true },
      },
    },
  });
  const invoice = job?.invoice;
  if (!job || !invoice) return null;

  const warranty = job.isWarrantyClaim || invoice.method === "WARRANTY";
  const quote =
    !warranty && invoice.quoteId
      ? await db.quote.findUnique({
          where: { id: invoice.quoteId },
          select: {
            subtotal: true,
            discount: true,
            taxPercent: true,
            tax: true,
            items: { select: { kind: true, description: true, qty: true, unitPrice: true } },
          },
        })
      : null;

  const ref = invoiceRef(invoice.number);
  const w = await Writer.create(`Invoice ${ref}`);
  letterhead(w, `INVOICE ${ref}`);
  w.gap(4);
  w.field("Invoice date", formatDate(invoice.createdAt));
  w.field("Job", `${jobRef(job.number)} - ${job.title}`);
  if (job.completedAt) w.field("Work completed", formatDate(job.completedAt));

  w.heading("Bill to");
  w.field("Name", job.customer.name);
  w.field("Phone", maskContact ? `xxxxxx${job.customer.phone.slice(-4)}` : job.customer.phone);
  w.field("Email", maskContact ? "Verify your phone to show" : job.customer.email || "-");
  w.field("Address", [job.address, job.area].filter(Boolean).join(", "));

  w.heading("Appliance");
  w.field("Appliance", [job.category, job.device.brand, job.device.model].filter(Boolean).join(" "));
  if (job.device.serialNo) w.field("Serial number", job.device.serialNo);
  w.field("Passport code", job.device.code);

  w.gap(16);
  const rows = quote
    ? quote.items.map((i) => [
        i.description,
        i.kind === "PART" ? "Part" : "Labour",
        String(i.qty),
        rs(i.unitPrice),
        rs(i.qty * i.unitPrice),
      ])
    : [[warranty ? "Warranty repair (parts and labour)" : "Service charges", "", "1", rs(invoice.total), rs(invoice.total)]];
  w.table(
    [
      { label: "Item", width: 221 },
      { label: "Type", width: 55 },
      { label: "Qty", width: 40, right: true },
      { label: "Unit price", width: 90, right: true },
      { label: "Amount", width: CONTENT - 406, right: true },
    ],
    rows,
  );

  const total = (label: string, value: string, bold = false) => {
    w.ensure(18);
    const size = bold ? 13 : 10;
    const font = bold ? w.strong : w.regular;
    const right = (text: string, edge: number) =>
      w.page.drawText(w.clean(text), { x: edge - font.widthOfTextAtSize(w.clean(text), size), y: w.y - size, size, font, color: INK });
    right(label, WIDTH - MARGIN - 130);
    right(value, WIDTH - MARGIN - 8);
    w.gap(size * 1.6);
  };
  if (quote) {
    total("Subtotal", rs(quote.subtotal));
    if (quote.discount) total("Discount", `- ${rs(quote.discount)}`);
    if (quote.tax) total(`Tax ${quote.taxPercent}%`, rs(quote.tax));
  }
  total("Total", rs(invoice.total), true);

  w.gap(14);
  if (warranty) {
    w.text("Covered under warranty. Nothing to pay.", { bold: true });
  } else if (invoice.status === "PAID") {
    const how = invoice.total ? ` by ${invoice.method}` : " - nothing to pay";
    w.text(`PAID${how}${invoice.paidAt ? ` on ${formatDate(invoice.paidAt)}` : ""}`, { bold: true });
  } else {
    w.text(`UNPAID - amount due ${rs(invoice.total)}`, { bold: true });
  }

  return { fileName: `${ref}.pdf`, bytes: await w.save(`${shop().name} - ${ref}`) };
}

/** null unless the job is completed. */
export async function reportPdf(jobId: string, maskContact = false) {
  // Explicit select: the verification codes and tracking token are never loaded.
  const job = await db.job.findUnique({
    where: { id: jobId },
    select: {
      number: true,
      title: true,
      description: true,
      category: true,
      address: true,
      area: true,
      status: true,
      isWarrantyClaim: true,
      parentJobId: true,
      workPerformed: true,
      technicianNotes: true,
      warrantyDays: true,
      warrantyUntil: true,
      createdAt: true,
      completedAt: true,
      customer: { select: { name: true, phone: true, email: true } },
      device: { select: { code: true, brand: true, model: true, serialNo: true } },
      technician: { select: { name: true } },
      parts: { select: { name: true, qty: true, serialNo: true } },
      events: { orderBy: { createdAt: "asc" }, select: { actor: true, message: true, createdAt: true } },
      feedback: { select: { rating: true, comment: true } },
    },
  });
  if (!job || job.status !== "COMPLETED") return null;
  const parent =
    job.isWarrantyClaim && job.parentJobId
      ? await db.job.findUnique({ where: { id: job.parentJobId }, select: { number: true } })
      : null;

  const ref = jobRef(job.number);
  const passportUrl = `${appUrl()}/d/${job.device.code}`;
  const w = await Writer.create(`Service report ${ref}`);

  // QR code in the top right corner of the first page.
  const png: Buffer = await QRCode.toBuffer(passportUrl, { type: "png", margin: 1, width: 300 });
  const qr = await w.pdf.embedPng(png);
  const size = 92;
  const qrBottom = HEIGHT - MARGIN - size;
  w.page.drawImage(qr, { x: WIDTH - MARGIN - size, y: qrBottom, width: size, height: size });
  w.page.drawText("Appliance passport", {
    x: WIDTH - MARGIN - size + 5,
    y: qrBottom - 9,
    size: 8,
    font: w.regular,
    color: GREY,
  });

  letterhead(w, `SERVICE REPORT ${ref}`, CONTENT - size - 16);
  w.text(`Completed ${job.completedAt ? dateTime(job.completedAt) : "-"}`, { grey: true, width: CONTENT - size - 16 });
  w.y = Math.min(w.y, qrBottom - 12);

  w.heading("Customer");
  w.field("Name", job.customer.name);
  w.field("Phone", maskContact ? `xxxxxx${job.customer.phone.slice(-4)}` : job.customer.phone);
  w.field("Email", maskContact ? "Verify your phone to show" : job.customer.email || "-");
  w.field("Address", [job.address, job.area].filter(Boolean).join(", "));

  w.heading("Appliance");
  w.field("Type", job.category);
  w.field("Brand / model", [job.device.brand, job.device.model].filter(Boolean).join(" "));
  w.field("Serial number", job.device.serialNo);
  w.field("Passport code", job.device.code);
  w.field("Passport link", passportUrl);

  w.heading("Problem reported");
  w.field("Reported on", dateTime(job.createdAt));
  w.field("Problem", job.title);
  w.field("Details", job.description);

  w.heading("Work performed");
  w.text(job.workPerformed || "-");

  w.heading("Parts used");
  if (job.parts.length) {
    w.table(
      [
        { label: "Part", width: 270 },
        { label: "Qty", width: 50, right: true },
        { label: "Serial number", width: CONTENT - 320, right: true },
      ],
      job.parts.map((p) => [p.name, String(p.qty), p.serialNo || "-"]),
    );
  } else {
    w.text("No parts were used.", { grey: true });
  }

  w.heading("Technician");
  w.field("Name", job.technician?.name ?? "");
  w.field("Notes", job.technicianNotes);

  w.heading("Warranty");
  if (job.isWarrantyClaim) {
    w.field("Type", `Warranty repair${parent ? ` of ${jobRef(parent.number)}` : ""}, free of charge`);
    w.field("Valid until", job.warrantyUntil ? `${formatDate(job.warrantyUntil)} (original warranty, not extended)` : "");
  } else if (job.warrantyUntil) {
    w.field("Period", `${job.warrantyDays} days from completion`);
    w.field("Valid until", formatDate(job.warrantyUntil));
    w.field("Status today", job.warrantyUntil > new Date() ? "Active" : "Expired");
  } else {
    w.text("No warranty was given for this work.", { grey: true });
  }

  w.heading("Timeline");
  for (const event of job.events) {
    w.field(dateTime(event.createdAt), `${event.message} (${event.actor})`);
  }

  w.heading("Customer rating");
  if (job.feedback) {
    w.field("Rating", `${job.feedback.rating} out of 5`);
    if (job.feedback.comment) w.field("Comment", job.feedback.comment);
  } else {
    w.text("Not rated yet.", { grey: true });
  }

  return { fileName: `${ref}-service-report.pdf`, bytes: await w.save(`${shop().name} - ${ref}`) };
}
