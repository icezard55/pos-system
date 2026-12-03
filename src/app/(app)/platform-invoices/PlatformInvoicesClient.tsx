"use client";
import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { ParsedPlatformDoc } from "@/lib/platformInvoice";

interface Doc {
  id: string;
  doc_type: "invoice" | "credit_note" | "logistics";
  doc_no: string;
  doc_date: string | null;
  period_start: string | null;
  period_end: string | null;
  original_doc_no: string | null;
  subtotal_ex_vat: number | null;
  vat: number | null;
  total: number;
  file_path: string | null;
}
interface Daily {
  paid_on: string;
  service_fee: number;
  shipping_net: number;
  affiliate_fee: number;
  order_count: number;
}
interface Booked {
  paid_on: string;
  fee: number;
  orders: number;
}

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thDate = (iso: string | null) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" }) : "-");

function daysBetween(a: string, b: string): string[] {
  const out: string[] = [];
  const d = new Date(a + "T00:00:00");
  const end = new Date(b + "T00:00:00");
  while (d <= end && out.length < 400) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export default function PlatformInvoicesClient({ docs, daily, booked, shopId }: { docs: Doc[]; daily: Daily[]; booked: Booked[]; shopId: string }) {
  const supabase = createClient();
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const dailyMap = useMemo(() => new Map(daily.map((d) => [d.paid_on, d])), [daily]);
  const bookedMap = useMemo(() => new Map(booked.map((b) => [b.paid_on, b])), [booked]);
  const invoices = docs.filter((d) => d.doc_type === "invoice");
  const creditNotes = docs.filter((d) => d.doc_type === "credit_note");
  const logistics = docs.filter((d) => d.doc_type === "logistics");

  const rows = useMemo(
    () =>
      invoices.map((inv) => {
        const cns = creditNotes.filter((c) => c.original_doc_no === inv.doc_no);
        const cnTotal = cns.reduce((s, c) => s + Number(c.total), 0);
        const days = inv.period_start && inv.period_end ? daysBetween(inv.period_start, inv.period_end) : [];
        const have = days.filter((d) => dailyMap.has(d));
        const sys = have.reduce((s, d) => s + Number(dailyMap.get(d)!.service_fee), 0);
        const orders = have.reduce((s, d) => s + Number(dailyMap.get(d)!.order_count), 0);
        const ship = have.reduce((s, d) => s + Number(dailyMap.get(d)!.shipping_net), 0);
        const aff = have.reduce((s, d) => s + Number(dailyMap.get(d)!.affiliate_fee ?? 0), 0);
        const bookedSum = days.reduce((s, d) => s + Number(bookedMap.get(d)?.fee ?? 0), 0);
        const bookedOrders = days.reduce((s, d) => s + Number(bookedMap.get(d)?.orders ?? 0), 0);
        return { inv, cns, cnTotal, net: Number(inv.total) - cnTotal, days: days.length, covered: have.length, sys, orders, ship, aff, bookedSum, bookedOrders };
      }),
    [invoices, creditNotes, dailyMap, bookedMap]
  );
  const orphanCN = creditNotes.filter((c) => !invoices.some((i) => i.doc_no === c.original_doc_no));

  async function handleFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append("files", f));
      const res = await fetch("/api/platform-invoices/parse", { method: "POST", body: fd });
      const raw = await res.text();
      let json: any = null;
      try { json = JSON.parse(raw); } catch {}
      if (!json) throw new Error(`เซิร์ฟเวอร์ตอบกลับผิดปกติ (HTTP ${res.status})`);
      if (!res.ok) throw new Error(json.error ?? "อ่านไฟล์ไม่สำเร็จ");

      const byNo = new Map<string, { doc: ParsedPlatformDoc; file: File }>();
      const problems: string[] = [];
      (json.results as { name: string; doc?: ParsedPlatformDoc; error?: string }[]).forEach((r, i) => {
        if (r.doc) byNo.set(r.doc.doc_no, { doc: r.doc, file: files[i] });
        else problems.push(`${r.name}: ${r.error}`);
      });
      const existing = new Set(docs.map((d) => d.doc_no));
      let added = 0, updated = 0, warn = 0;
      for (const { doc, file } of byNo.values()) {
        const path = `${shopId}/platform-invoices/${doc.doc_no}.pdf`;
        const { error: upErr } = await supabase.storage.from("documents").upload(path, file, { contentType: "application/pdf", upsert: true });
        if (upErr) warn++;
        const { error: dbErr } = await supabase.from("platform_invoices").upsert(
          { shop_id: shopId, platform: "tiktok", ...doc, file_path: upErr ? null : path },
          { onConflict: "shop_id,doc_no" }
        );
        if (dbErr) throw new Error(`บันทึก ${doc.doc_no} ไม่สำเร็จ: ${dbErr.message}`);
        existing.has(doc.doc_no) ? updated++ : added++;
      }
      setMsg(
        `บันทึกเอกสารใหม่ ${added} ใบ · อัปเดตของเดิม ${updated} ใบ` +
          (warn ? ` · เก็บไฟล์ PDF ไม่สำเร็จ ${warn} ใบ` : "") +
          (problems.length ? ` | อ่านไม่ได้: ${problems.join(" ; ")}` : "")
      );
      router.refresh();
    } catch (e2: any) {
      setErr(e2.message ?? String(e2));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function openPdf(d: Doc) {
    if (!d.file_path) return;
    const { data, error } = await supabase.storage.from("documents").createSignedUrl(d.file_path, 600);
    if (error || !data) { setErr("เปิดไฟล์ไม่สำเร็จ: " + (error?.message ?? "")); return; }
    window.open(data.signedUrl, "_blank");
  }

  async function remove(d: Doc) {
    if (!confirm(`ลบเอกสาร ${d.doc_no} ใช่หรือไม่?`)) return;
    const { error } = await supabase.from("platform_invoices").delete().eq("id", d.id);
    if (error) { setErr(error.message); return; }
    if (d.file_path) await supabase.storage.from("documents").remove([d.file_path]);
    router.refresh();
  }

  const DocActions = ({ d }: { d: Doc }) => (
    <span className="flex items-center gap-3 text-xs">
      {d.file_path && <button onClick={() => openPdf(d)} className="text-brand hover:underline">เปิด PDF</button>}
      <button onClick={() => remove(d)} className="text-red-500 hover:underline">ลบ</button>
    </span>
  );

  return (
    <div>
      <h1 className="mb-1 text-2xl font-bold">ใบกำกับภาษี / เทียบยอดค่าธรรมเนียม TikTok</h1>
      <p className="mb-4 text-sm text-gray-500">
        อัปโหลด PDF ใบกำกับภาษี ใบลดหนี้ และใบเสร็จค่าขนส่งที่ TikTok ออกให้ ระบบอ่านยอดเก็บไว้ แล้วเทียบกับค่าธรรมเนียมจากไฟล์รายได้ที่คุณอัปโหลดไว้ (แสดงผลต่างให้ดู ไม่แก้ตัวเลขในบัญชีให้เอง)
      </p>

      <label className="mb-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed bg-white p-8 text-center text-sm text-gray-500 hover:bg-gray-50">
        <span className="text-3xl">📑</span>
        <span className="mt-2 font-medium">{busy ? "กำลังอ่านไฟล์..." : "เลือกไฟล์ PDF (เลือกได้หลายไฟล์พร้อมกัน)"}</span>
        <span className="mt-1 text-xs">TTSTH… (ใบกำกับภาษี) · TTSTHCN… (ใบลดหนี้) · THJV… (ใบเสร็จค่าขนส่ง)</span>
        <input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple onChange={handleFiles} disabled={busy} className="hidden" />
      </label>
      {msg && <p className="mb-3 rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{msg}</p>}
      {err && <p className="mb-3 rounded-lg bg-red-50 px-4 py-2 text-sm text-red-700">{err}</p>}

      <div className="mb-6 overflow-x-auto rounded-2xl bg-white p-4 shadow-sm">
        <h2 className="mb-1 font-semibold text-gray-800">เทียบยอดค่าบริการแพลตฟอร์ม (รวม VAT) รายสัปดาห์</h2>
        <p className="mb-3 text-xs text-gray-500">
          "ในไฟล์รายได้" = ค่าธรรมเนียมที่ TikTok หักตามวันที่ชำระเงินในช่วงนั้น ไม่รวมค่าส่งและค่าคอมมิชชั่นแอฟฟิลิเอต (ซึ่งไม่อยู่ในใบกำกับ) — ต้องอัปโหลดไฟล์รายได้ของช่วงนั้นไว้ก่อนที่หน้า "ประวัติการขาย"
        </p>
        <table className="w-full min-w-[900px] text-sm">
          <thead className="text-left text-xs text-gray-500">
            <tr>
              <th className="py-2">ช่วงวันที่ / เลขที่ใบกำกับ</th>
              <th className="py-2 text-right">ใบกำกับ</th>
              <th className="py-2 text-right">ใบลดหนี้</th>
              <th className="py-2 text-right">สุทธิ</th>
              <th className="py-2 text-right">ในไฟล์รายได้</th>
              <th className="py-2 text-right">ผลต่าง (สุทธิ − ไฟล์)</th>
              <th className="py-2 text-right">ที่ระบบบันทึกในบิลขาย</th>
              <th className="py-2"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ inv, cnTotal, net, days, covered, sys, orders, ship, aff, bookedSum, bookedOrders }) => {
              const none = covered === 0;
              const diff = net - sys;
              const ok = !none && covered === days && Math.abs(diff) <= 1;
              return (
                <tr key={inv.id} className="border-t align-top">
                  <td className="py-2">
                    <p className="font-medium">{thDate(inv.period_start)} – {thDate(inv.period_end)}</p>
                    <p className="font-mono text-[11px] text-gray-400">{inv.doc_no}</p>
                  </td>
                  <td className="py-2 text-right">฿{baht(Number(inv.total))}</td>
                  <td className="py-2 text-right text-gray-500">{cnTotal > 0 ? `-฿${baht(cnTotal)}` : "-"}</td>
                  <td className="py-2 text-right font-semibold">฿{baht(net)}</td>
                  <td className="py-2 text-right">
                    {none ? <span className="text-gray-400">ยังไม่มีข้อมูล</span> : <>฿{baht(sys)}<p className="text-[11px] text-gray-400">{orders} รายการ · {covered}/{days} วัน</p></>}
                  </td>
                  <td className="py-2 text-right">
                    {none ? (
                      <span className="text-xs text-gray-400">อัปโหลดไฟล์รายได้ช่วงนี้</span>
                    ) : ok ? (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">ตรงกัน ✓</span>
                    ) : (
                      <>
                        <b className={diff > 0 ? "text-red-600" : "text-amber-600"}>{diff > 0 ? "+" : "-"}฿{baht(Math.abs(diff))}</b>
                        {covered < days && <p className="text-[11px] text-amber-600">ข้อมูลไฟล์ไม่ครบทุกวัน</p>}
                        <p className="text-[11px] text-gray-400">เทียบกับยอดก่อนหักใบลดหนี้: {baht(Number(inv.total) - sys)}</p>
                      </>
                    )}
                  </td>
                  <td className="py-2 text-right text-xs">
                    {none ? (
                      <span className="text-gray-400">-</span>
                    ) : bookedOrders === 0 ? (
                      <span className="text-gray-400">ยังไม่มีวันที่ชำระในบิล<br />(อัปโหลดไฟล์รายได้ซ้ำ)</span>
                    ) : (
                      <>
                        <b className="text-sm">฿{baht(bookedSum)}</b>
                        <p className="text-gray-400">{bookedOrders}/{orders} ออเดอร์มีบิลในระบบ</p>
                        <p className="text-gray-400">
                          ไฟล์ทั้งหมด ฿{baht(sys + ship + aff)} (ค่าบริการ + ส่ง ฿{baht(ship)} + แอฟฟิลิเอต ฿{baht(aff)})
                        </p>
                        {sys + ship + aff - bookedSum > 1 && (
                          <p className="text-amber-600">ยังไม่อยู่ในบิลขาย ฿{baht(sys + ship + aff - bookedSum)}</p>
                        )}
                      </>
                    )}
                  </td>
                  <td className="py-2 text-right"><DocActions d={inv} /></td>
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={8} className="py-8 text-center text-gray-400">ยังไม่มีใบกำกับภาษี — อัปโหลดไฟล์ PDF ด้านบน</td></tr>}
          </tbody>
        </table>
        <p className="mt-3 text-[11px] text-gray-400">
          ผลต่างเป็น + หมายถึง TikTok เรียกเก็บตามใบกำกับมากกว่าที่เห็นในไฟล์รายได้ ผลต่างเล็กน้อยอาจมาจากการปัดเศษหรือรายการที่ TikTok ปรับย้อนหลัง
        </p>
      </div>

      {(creditNotes.length > 0 || logistics.length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <h2 className="mb-2 font-semibold text-gray-800">ใบลดหนี้ ({creditNotes.length})</h2>
            <ul className="divide-y text-sm">
              {creditNotes.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span>
                    <span className="font-mono text-[11px] text-gray-500">{c.doc_no}</span>
                    <span className="block text-[11px] text-gray-400">อ้างถึง {c.original_doc_no ?? "-"}{orphanCN.includes(c) && " (ยังไม่มีใบกำกับต้นฉบับในระบบ)"}</span>
                  </span>
                  <span className="flex items-center gap-3"><b>-฿{baht(Number(c.total))}</b><DocActions d={c} /></span>
                </li>
              ))}
            </ul>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <h2 className="mb-2 font-semibold text-gray-800">ใบเสร็จค่าขนส่ง Thai Happy Logistics ({logistics.length})</h2>
            <ul className="divide-y text-sm">
              {logistics.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span>
                    <span className="font-mono text-[11px] text-gray-500">{l.doc_no}</span>
                    <span className="block text-[11px] text-gray-400">{thDate(l.period_start)} – {thDate(l.period_end)}</span>
                  </span>
                  <span className="flex items-center gap-3"><b>฿{baht(Number(l.total))}</b><DocActions d={l} /></span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-right text-xs text-gray-500">รวม ฿{baht(logistics.reduce((s, l) => s + Number(l.total), 0))}</p>
          </div>
        </div>
      )}
    </div>
  );
}
