// อ่านใบกำกับภาษี/ใบลดหนี้/ใบเสร็จค่าขนส่งที่ TikTok Shop ออกให้ร้านค้า จากข้อความที่ดึงจาก PDF
export type PlatformDocType = "invoice" | "credit_note" | "logistics";

export interface ParsedPlatformDoc {
  doc_type: PlatformDocType;
  doc_no: string;
  doc_date: string | null;
  period_start: string | null;
  period_end: string | null;
  original_doc_no: string | null;
  subtotal_ex_vat: number | null;
  vat: number | null;
  total: number;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function toIso(s: string | undefined): string | null {
  const m = s?.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})/);
  if (!m) return null;
  const mo = MONTHS[m[1].toLowerCase()];
  if (!mo) return null;
  return `${m[3]}-${String(mo).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
}
const money = (s: string | undefined): number | null => {
  if (!s) return null;
  const n = Number(s.replace(/[฿,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const AMT = "-?฿?\\s*([\\d,]+\\.\\d{2})";

export function parsePlatformDoc(text: string): ParsedPlatformDoc | null {
  const t = text.replace(/ /g, " ");
  let doc_type: PlatformDocType;
  let noRe: RegExp, dateRe: RegExp;
  if (/Credit note number:/i.test(t)) {
    doc_type = "credit_note";
    noRe = /Credit note number:\s*([A-Z0-9]+)/i;
    dateRe = /Credit note date:\s*([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})/i;
  } else if (/Invoice number:/i.test(t)) {
    doc_type = "invoice";
    noRe = /Invoice number:\s*([A-Z0-9]+)/i;
    dateRe = /Invoice date:\s*([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})/i;
  } else if (/Receipt number:/i.test(t)) {
    doc_type = "logistics";
    noRe = /Receipt number:\s*([A-Z0-9]+)/i;
    dateRe = /Receipt date:\s*([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})/i;
  } else return null;

  const doc_no = t.match(noRe)?.[1];
  if (!doc_no) return null;
  const per = t.match(/Period:\s*([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})\s*-\s*([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})/i);
  const original = t.match(/Original invoice number:\s*([A-Z0-9]+)/i)?.[1] ?? null;

  let subtotal: number | null = null;
  let vat: number | null = null;
  let total: number | null = null;
  if (doc_type === "logistics") {
    total = money(t.match(new RegExp("Total Amount\\s*" + AMT))?.[1]);
  } else {
    total = money(t.match(new RegExp("Total amount\\s*[（(]\\s*including VAT\\s*[）)]\\s*" + AMT, "i"))?.[1]);
    vat = money(t.match(new RegExp("Total VAT\\s*\\d+%\\s*" + AMT, "i"))?.[1]);
    subtotal =
      doc_type === "credit_note"
        ? money(t.match(new RegExp("Different amount\\s*\\(excluding VAT\\)\\s*" + AMT, "i"))?.[1])
        : money(t.match(new RegExp("Subtotal\\s*\\(excluding VAT\\)\\s*" + AMT, "i"))?.[1]);
  }
  if (total == null) return null;
  return {
    doc_type,
    doc_no,
    doc_date: toIso(t.match(dateRe)?.[1]),
    period_start: toIso(per?.[1]),
    period_end: toIso(per?.[2]),
    original_doc_no: original,
    subtotal_ex_vat: subtotal,
    vat,
    total,
  };
}
