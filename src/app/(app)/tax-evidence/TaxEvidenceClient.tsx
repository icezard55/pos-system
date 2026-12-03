"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import * as XLSX from "xlsx";
import { zipSync, strToU8 } from "fflate";
import { createClient } from "@/lib/supabase/client";
import { expenseCategoryLabel } from "@/lib/types";

interface Exp { id: string; category: string; amount: number; expense_date: string; note: string | null; source: string; po_id: string | null; document_path: string | null }
interface Doc { id: string; doc_type: "invoice" | "credit_note" | "logistics"; doc_no: string; doc_date: string | null; period_start: string | null; period_end: string | null; original_doc_no: string | null; total: number; file_path: string | null }
interface IncomeFile { id: string; platform: string; period_start: string | null; period_end: string | null; file_name: string; file_path: string }
interface PO { id: string; supplier_invoice_no: string | null; received_at: string; po_total: number | null; bill_images: string[] | null; attachment_url: string | null; payment_status: string; suppliers: { name: string } | { name: string }[] | null }

const MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const supName = (v: PO["suppliers"]) => (Array.isArray(v) ? v[0]?.name : v?.name) ?? "-";
const safe = (s: string) => s.replace(/[\\/:*?"<>|\n\r\t]/g, "_").trim().slice(0, 60) || "file";
const bkkDate = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
const monthOf = (isoDate: string) => Number(isoDate.slice(5, 7)) - 1;
const extOf = (p: string, fallback: string) => (p.split(".").pop() || fallback).toLowerCase();

export default function TaxEvidenceClient({
  year, nowYear, expenses, feeByMonth, platformFeeCount, customCats, docs, incomeFiles, pos,
}: {
  year: number; nowYear: number; expenses: Exp[]; feeByMonth: number[]; platformFeeCount: number;
  customCats: Record<string, string>; docs: Doc[]; incomeFiles: IncomeFile[]; pos: PO[];
}) {
  const supabase = createClient();
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const poHasBill = (p: PO) => (p.bill_images?.length ?? 0) > 0 || !!p.attachment_url;
  const poMap = useMemo(() => new Map(pos.map((p) => [p.id, p])), [pos]);
  const expHas = (e: Exp) => !!e.document_path || (!!e.po_id && !!poMap.get(e.po_id) && poHasBill(poMap.get(e.po_id)!));

  const monthly = useMemo(() => {
    return MONTHS.map((_, m) => {
      const ex = expenses.filter((e) => monthOf(e.expense_date) === m);
      const withEv = ex.filter(expHas).length;
      const inv = docs.filter((d) => d.doc_date && monthOf(d.doc_date) === m);
      const poM = pos.filter((p) => monthOf(bkkDate(p.received_at)) === m);
      const ym = `${year}-${String(m + 1).padStart(2, "0")}`;
      const inc = incomeFiles.filter((f) => (f.period_start ?? "") .slice(0, 7) <= ym && (f.period_end ?? "").slice(0, 7) >= ym);
      return {
        m, expTotal: ex.reduce((s, e) => s + Number(e.amount), 0), expCount: ex.length, withEv, missing: ex.length - withEv,
        invoices: inv.filter((d) => d.doc_type === "invoice").length, creditNotes: inv.filter((d) => d.doc_type === "credit_note").length,
        logistics: inv.filter((d) => d.doc_type === "logistics").length, income: inc.length,
        poCount: poM.length, poWith: poM.filter(poHasBill).length, fee: feeByMonth[m],
        feeNoDoc: feeByMonth[m] > 0 && inv.filter((d) => d.doc_type === "invoice").length === 0,
        feeNoIncome: feeByMonth[m] > 0 && inc.length === 0,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, docs, pos, incomeFiles, feeByMonth, year]);

  const missingExp = expenses.filter((e) => !expHas(e));
  const missingPO = pos.filter((p) => !poHasBill(p));
  const totalExp = expenses.reduce((s, e) => s + Number(e.amount), 0);
  const totalFee = feeByMonth.reduce((s, v) => s + v, 0);
  const warnMonths = monthly.filter((r) => r.feeNoDoc || r.feeNoIncome).length;

  async function fetchFile(bucket: string, path: string): Promise<Uint8Array | null> {
    const { data, error } = await supabase.storage.from(bucket).download(path);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  }

  async function downloadPack() {
    setBusy(true);
    setErr(null);
    try {
      type Job = { zipPath: string; bucket: string; path: string };
      const jobs: Job[] = [];
      const root = `หลักฐานภาษี-${year}`;
      docs.filter((d) => d.file_path).forEach((d) => {
        const folder = d.doc_type === "invoice" ? "01_ใบกำกับภาษี-TikTok" : d.doc_type === "credit_note" ? "02_ใบลดหนี้-TikTok" : "03_ใบเสร็จค่าขนส่ง";
        jobs.push({ zipPath: `${root}/${folder}/${d.doc_date ?? ""}_${d.doc_no}.pdf`, bucket: "documents", path: d.file_path! });
      });
      pos.forEach((p) => {
        (p.bill_images ?? []).forEach((img, i) =>
          jobs.push({ zipPath: `${root}/04_บิลซื้อสินค้า/${bkkDate(p.received_at)}_${safe(supName(p.suppliers))}_${p.supplier_invoice_no ? safe(p.supplier_invoice_no) + "_" : ""}${i + 1}.${extOf(img, "jpg")}`, bucket: "po-bills", path: img })
        );
      });
      expenses.filter((e) => e.document_path).forEach((e) =>
        jobs.push({ zipPath: `${root}/05_ใบเสร็จรายจ่าย/${e.expense_date}_${safe(expenseCategoryLabel(e.category, customCats))}_${e.id.slice(0, 6)}.${extOf(e.document_path!, "pdf")}`, bucket: "documents", path: e.document_path! })
      );
      incomeFiles.forEach((f) =>
        jobs.push({ zipPath: `${root}/06_ไฟล์รายได้แพลตฟอร์ม/${f.period_start ?? ""}_${f.period_end ?? ""}_${safe(f.file_name)}`, bucket: "tax-evidence", path: f.file_path })
      );

      const files: Record<string, Uint8Array> = {};
      const failed: string[] = [];
      let done = 0;
      const queue = [...jobs];
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          while (queue.length) {
            const j = queue.shift()!;
            const data = await fetchFile(j.bucket, j.path);
            if (data) {
              let name = j.zipPath;
              if (files[name]) name = name.replace(/(\.[^.]+)$/, `_${done}$1`);
              files[name] = data;
            } else failed.push(j.zipPath);
            done++;
            setProgress(`กำลังดึงไฟล์ ${done}/${jobs.length}`);
          }
        })
      );

      // Excel สรุป
      setProgress("กำลังสร้างไฟล์ Excel สรุป...");
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(monthly.map((r) => ({
        เดือน: `${MONTHS[r.m]} ${year + 543}`, รายจ่ายรวม: Number(r.expTotal.toFixed(2)), จำนวนรายการ: r.expCount, มีหลักฐาน: r.withEv, ขาดหลักฐาน: r.missing,
        "ค่าธรรมเนียมแพลตฟอร์ม(ตามบัญชี)": Number(r.fee.toFixed(2)), ใบกำกับTikTok: r.invoices, ใบลดหนี้: r.creditNotes, ใบเสร็จค่าขนส่ง: r.logistics,
        ไฟล์รายได้: r.income, บิลซื้อทั้งหมด: r.poCount, บิลซื้อที่มีหลักฐาน: r.poWith,
      }))), "สรุปรายเดือน");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(expenses.map((e) => ({
        วันที่: e.expense_date, หมวด: expenseCategoryLabel(e.category, customCats), จำนวนเงิน: Number(e.amount), หมายเหตุ: e.note ?? "",
        ที่มา: e.source, หลักฐาน: e.document_path ? "แนบไฟล์" : e.po_id && poMap.get(e.po_id) && poHasBill(poMap.get(e.po_id)!) ? "ตามบิลซื้อ" : "ยังไม่มี",
      }))), "รายจ่าย");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(docs.map((d) => ({
        ประเภท: d.doc_type === "invoice" ? "ใบกำกับภาษี" : d.doc_type === "credit_note" ? "ใบลดหนี้" : "ใบเสร็จค่าขนส่ง", เลขที่: d.doc_no, วันที่: d.doc_date ?? "",
        ช่วงเริ่ม: d.period_start ?? "", ช่วงสิ้นสุด: d.period_end ?? "", อ้างถึงใบกำกับ: d.original_doc_no ?? "", ยอดรวม: Number(d.total), มีไฟล์: d.file_path ? "ใช่" : "ไม่",
      }))), "เอกสารTikTok");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(pos.map((p) => ({
        วันที่รับของ: bkkDate(p.received_at), ผู้จัดจำหน่าย: supName(p.suppliers), เลขที่บิล: p.supplier_invoice_no ?? "", ยอดรวม: Number(p.po_total ?? 0),
        สถานะจ่าย: p.payment_status, รูปบิล: p.bill_images?.length ?? 0, ลิงก์บิล: p.attachment_url ?? "",
      }))), "บิลซื้อสินค้า");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(incomeFiles.map((f) => ({ แพลตฟอร์ม: f.platform, ช่วงเริ่ม: f.period_start ?? "", ช่วงสิ้นสุด: f.period_end ?? "", ชื่อไฟล์: f.file_name }))), "ไฟล์รายได้");
      files[`${root}/สรุปหลักฐาน-${year}.xlsx`] = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
      if (failed.length) files[`${root}/ไฟล์ที่ดึงไม่สำเร็จ.txt`] = strToU8(failed.join("\n"));

      setProgress("กำลังบีบอัดไฟล์...");
      const zip = zipSync(files, { level: 1 });
      const blob = new Blob([zip as BlobPart], { type: "application/zip" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `หลักฐานภาษี-${year}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      setProgress(`ดาวน์โหลดแล้ว — ${jobs.length - failed.length} ไฟล์` + (failed.length ? ` (ดึงไม่สำเร็จ ${failed.length} ไฟล์ — ดูรายชื่อในไฟล์ ZIP)` : ""));
    } catch (e: any) {
      setErr(e.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }

  const years = Array.from({ length: 4 }, (_, i) => nowYear - i);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">แฟ้มหลักฐานภาษี (หักค่าใช้จ่ายตามจริง)</h1>
          <p className="text-sm text-gray-500">รวบรวมหลักฐานรายจ่ายทั้งปีไว้ที่เดียว เช็กว่าเอกสารครบไหม แล้วดาวน์โหลดเป็น ZIP + Excel สรุปส่งนักบัญชีได้</p>
        </div>
        <div className="flex items-center gap-2">
          {years.map((y) => (
            <Link key={y} href={`/tax-evidence?year=${y}`} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${y === year ? "bg-brand text-white" : "border bg-white text-gray-700"}`}>
              {y + 543}
            </Link>
          ))}
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-gray-500">รายจ่ายที่บันทึก (ไม่รวมค่าธรรมเนียมแพลตฟอร์ม)</p><p className="mt-1 text-xl font-bold">฿{baht(totalExp)}</p><p className="text-[11px] text-gray-400">{expenses.length} รายการ</p></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-gray-500">ค่าธรรมเนียมแพลตฟอร์ม (ตามบัญชี)</p><p className="mt-1 text-xl font-bold">฿{baht(totalFee)}</p><p className="text-[11px] text-gray-400">{platformFeeCount} รายการอัตโนมัติ — หลักฐานคือใบกำกับ TikTok</p></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-gray-500">รายจ่ายที่ยังไม่มีหลักฐาน</p><p className={`mt-1 text-xl font-bold ${missingExp.length ? "text-red-600" : "text-emerald-600"}`}>{missingExp.length} รายการ</p><p className="text-[11px] text-gray-400">ต้องแนบไฟล์ที่หน้ารายจ่าย</p></div>
        <div className="rounded-2xl bg-white p-4 shadow-sm"><p className="text-xs text-gray-500">บิลซื้อสินค้าที่ไม่มีรูป/ลิงก์บิล</p><p className={`mt-1 text-xl font-bold ${missingPO.length ? "text-red-600" : "text-emerald-600"}`}>{missingPO.length} ใบ</p><p className="text-[11px] text-gray-400">จากทั้งหมด {pos.length} ใบที่รับของแล้ว</p></div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl bg-white p-4 shadow-sm">
        <button onClick={downloadPack} disabled={busy} className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-60">
          {busy ? "กำลังเตรียมไฟล์..." : `⬇️ ดาวน์โหลดหลักฐานทั้งปี ${year + 543} (ZIP + Excel)`}
        </button>
        <span className="text-xs text-gray-500">{progress || "รวมใบกำกับ/ใบลดหนี้ TikTok, รูปบิลซื้อ, ใบเสร็จรายจ่าย, ไฟล์รายได้ และ Excel สรุป (ปีที่เลือก)"}</span>
        {err && <span className="text-xs text-red-600">{err}</span>}
      </div>

      <div className="mb-4 overflow-x-auto rounded-2xl bg-white p-4 shadow-sm">
        <h2 className="mb-2 font-semibold text-gray-800">สรุปรายเดือน + เช็กลิสต์หลักฐาน</h2>
        <table className="w-full min-w-[860px] text-sm">
          <thead className="text-left text-xs text-gray-500">
            <tr>
              <th className="py-2">เดือน</th><th className="py-2 text-right">รายจ่าย</th><th className="py-2 text-right">มี/ทั้งหมด</th>
              <th className="py-2 text-right">ค่าธรรมเนียมแพลตฟอร์ม</th><th className="py-2 text-center">ใบกำกับ TikTok</th><th className="py-2 text-center">ไฟล์รายได้</th><th className="py-2 text-center">บิลซื้อ (มีหลักฐาน)</th>
            </tr>
          </thead>
          <tbody>
            {monthly.map((r) => (
              <tr key={r.m} className="border-t">
                <td className="py-2 font-medium">{MONTHS[r.m]}</td>
                <td className="py-2 text-right">฿{baht(r.expTotal)}</td>
                <td className="py-2 text-right">{r.expCount === 0 ? <span className="text-gray-300">-</span> : <span className={r.missing ? "text-red-600" : "text-emerald-600"}>{r.withEv}/{r.expCount}{r.missing ? " ⚠️" : " ✓"}</span>}</td>
                <td className="py-2 text-right">{r.fee > 0 ? `฿${baht(r.fee)}` : <span className="text-gray-300">-</span>}</td>
                <td className="py-2 text-center">{r.fee === 0 && r.invoices === 0 ? <span className="text-gray-300">-</span> : r.feeNoDoc ? <span className="text-red-600">ยังไม่มี ⚠️</span> : <span className="text-emerald-600">{r.invoices} ใบ{r.creditNotes ? ` +ลดหนี้ ${r.creditNotes}` : ""}{r.logistics ? ` +ขนส่ง ${r.logistics}` : ""}</span>}</td>
                <td className="py-2 text-center">{r.fee === 0 && r.income === 0 ? <span className="text-gray-300">-</span> : r.feeNoIncome ? <span className="text-red-600">ยังไม่เก็บ ⚠️</span> : <span className="text-emerald-600">{r.income} ไฟล์ ✓</span>}</td>
                <td className="py-2 text-center">{r.poCount === 0 ? <span className="text-gray-300">-</span> : <span className={r.poWith < r.poCount ? "text-red-600" : "text-emerald-600"}>{r.poWith}/{r.poCount}{r.poWith < r.poCount ? " ⚠️" : " ✓"}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {warnMonths > 0 && <p className="mt-2 text-xs text-amber-700">มี {warnMonths} เดือนที่มีค่าธรรมเนียมแพลตฟอร์มแต่ยังขาดใบกำกับหรือไฟล์รายได้ — อัปโหลดที่หน้า <Link href="/platform-invoices" className="underline">ใบกำกับ TikTok</Link> และหน้าประวัติการขาย</p>}
      </div>

      {(missingExp.length > 0 || missingPO.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {missingExp.length > 0 && (
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <h2 className="mb-2 font-semibold text-gray-800">รายจ่ายที่ยังไม่มีหลักฐาน ({missingExp.length})</h2>
              <ul className="max-h-80 divide-y overflow-y-auto text-sm">
                {missingExp.slice(0, 200).map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span>{e.expense_date} · {expenseCategoryLabel(e.category, customCats)}<span className="block text-[11px] text-gray-400">{e.note ?? ""}</span></span>
                    <b>฿{baht(Number(e.amount))}</b>
                  </li>
                ))}
              </ul>
              <Link href="/expenses" className="mt-2 inline-block text-xs text-brand hover:underline">ไปหน้ารายจ่ายเพื่อแนบไฟล์ →</Link>
            </div>
          )}
          {missingPO.length > 0 && (
            <div className="rounded-2xl bg-white p-4 shadow-sm">
              <h2 className="mb-2 font-semibold text-gray-800">บิลซื้อที่ไม่มีรูป/ลิงก์บิล ({missingPO.length})</h2>
              <ul className="max-h-80 divide-y overflow-y-auto text-sm">
                {missingPO.slice(0, 200).map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span>{bkkDate(p.received_at)} · {supName(p.suppliers)}<span className="block text-[11px] text-gray-400">{p.supplier_invoice_no ? `บิล ${p.supplier_invoice_no}` : ""}</span></span>
                    <b>฿{baht(Number(p.po_total ?? 0))}</b>
                  </li>
                ))}
              </ul>
              <Link href="/purchase-orders" className="mt-2 inline-block text-xs text-brand hover:underline">ไปหน้าใบสั่งซื้อเพื่อเพิ่มลิงก์บิล →</Link>
            </div>
          )}
        </div>
      )}
      <p className="mt-4 text-[11px] text-gray-400">ระบบช่วยรวบรวมและตรวจความครบของเอกสารเท่านั้น ไม่ได้ยืนยันสิทธิ์การหักค่าใช้จ่ายทางภาษี — ควรให้นักบัญชีหรือกรมสรรพากรตรวจสอบก่อนยื่นจริง</p>
    </div>
  );
}
