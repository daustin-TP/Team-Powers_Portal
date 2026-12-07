import { jsPDF } from "npm:jspdf@4.2.1";
import { visitDocument, type VisitRecord } from "./model.ts";

export type VisitPhoto = { label: string; bytes?: Uint8Array; format?: "JPEG" | "PNG" | "WEBP" };
const clean = (value: string) => value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—·]/g, "-");

export function visitAttachment(visit: VisitRecord, store: string, photos: VisitPhoto[]) {
  const doc = visitDocument(visit, store);
  const pdf = new jsPDF({ orientation: "portrait", unit: "pt", format: "letter", compress: true });
  const width = 612, height = 792, margin = 40, contentWidth = width - 2 * margin, bottom = height - 55;
  let y = 0;
  const startPage = (addPage = false) => {
    if (addPage) pdf.addPage();
    pdf.setFillColor("#0a1729").rect(0, 0, width, 52, "F");
    pdf.setFont("helvetica", "bolditalic").setFontSize(22);
    pdf.setTextColor("#ff5260").text("DA", margin, 34);
    pdf.setTextColor("#52afff").text("SH", margin + 31, 34);
    pdf.setTextColor("#ffffff").text("os", margin + 61, 34);
    pdf.setFont("helvetica", "bold").setFontSize(10).text("TEAM POWERS OPERATIONS SYSTEM", margin + 103, 32);
    y = 79;
  };
  const reserve = (space: number) => { if (y + space > bottom) startPage(true); };
  const write = (value: string, { size = 11, bold = false, trailing = 4 } = {}) => {
    const style = bold ? "bold" : "normal";
    const lineHeight = size + 4;
    pdf.setFont("helvetica", style).setFontSize(size);
    const lines = pdf.splitTextToSize(clean(value), contentWidth) as string[];
    for (const line of lines) {
      reserve(lineHeight);
      pdf.setTextColor("#132943").setFont("helvetica", style).setFontSize(size).text(line, margin, y);
      y += lineHeight;
    }
    y += trailing;
  };
  const heading = (title: string) => {
    reserve(52);
    pdf.setFillColor("#edf5fc").roundedRect(margin, y - 9, contentWidth, 22, 4, 4, "F");
    pdf.setTextColor("#0b4271").setFont("helvetica", "bold").setFontSize(11).text(clean(title), margin + 8, y + 5);
    y += 26;
  };
  pdf.setProperties({ title: `${doc.store} - ${doc.title}`, author: "Team Powers | DASH" });
  startPage();
  write(doc.title, { size: 20, bold: true });
  write(`${doc.store}  |  ${doc.when}`, { bold: true });
  write(`Area Supervisor: ${doc.supervisor}`);
  if (doc.manager) write(`${doc.managerLabel}: ${doc.manager}`);
  write(`Form completion: ${doc.complete}%`, { trailing: 15 });
  for (const section of doc.sections) {
    heading(section.title);
    for (const field of section.fields) {
      reserve(30);
      write(field.label, { size: 10, bold: true, trailing: 0 });
      write(field.value, { trailing: 4 });
    }
    y += 5;
  }
  if (!doc.sections.length) write("No answers or notes were recorded for this visit.");
  if (photos.length) {
    heading("Photo evidence");
    for (const photo of photos) {
      if (photo.bytes && photo.format) {
        try {
          const image = pdf.getImageProperties(photo.bytes);
          const scale = Math.min(contentWidth / image.width, 260 / image.height);
          const imageHeight = image.height * scale, imageWidth = image.width * scale;
          reserve(imageHeight + 38);
          pdf.addImage(photo.bytes, photo.format, margin, y - 7, imageWidth, imageHeight, undefined, "FAST");
          y += imageHeight + 8;
          write(photo.label, { size: 10, trailing: 11 });
          continue;
        } catch { /* Keep the caption in the report if the image cannot be embedded. */ }
      }
      write(`${photo.label} (image unavailable in this email attachment)`, { size: 10 });
    }
  }
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page).setFont("helvetica", "normal").setFontSize(9).setTextColor("#536981");
    pdf.setDrawColor("#dfe8f1").line(margin, height - 42, width - margin, height - 42);
    pdf.text("Team Powers  |  Area Supervisor Visit Logs", margin, height - 26);
    pdf.text(`Page ${page} of ${pages}`, width - margin, height - 26, { align: "right" });
  }
  return new Uint8Array(pdf.output("arraybuffer"));
}
