"use client";
import { useRef, useState } from "react";
import * as XLSX from "xlsx";
import { createClient } from "@/lib/supabase/client";

interface IncomeRow {
  order_no: string;
  fee: number; // ค่าธรรมเนียมทั้งหมดที่ TikTok หักจริง (บวก)
  net: number; // ยอดที่ TikTok โอนให้ร้านจริง
  gross: number;
  refunded: boolean;
  paid_on: string | null; // วันที่ TikTok ชำระเงินออเดอร์นี้ (YYYY-MM-DD)
}

function parseDay(v: any): string | null {
  const dm = String(v ?? "").match(/(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  return dm ? `${dm[1]}-${dm[2].padStart(2, "0")}-${dm[3].padStart(2, "0")}` : null;
}

interface SaleLite {
  id: string;
  customer_name: string | null;
  channel: string;
  status: string;
  total: number;
  platform_fee_amount: number;
  platform_fee_actual?: number | null;
}

const COL = {
  order: "หมายเลขคำสั่งซื้อ/การปรับ",
  net: "ยอดการชำระเงินทั้งหมด",
  gross: "รายได้ทั้งหมด",
  fee: "ค่าธรรมเนียมทั้งหมด",
  refund: "ยอดรวมเงินคืนหลังหักส่วนลดจากผู้ขาย",
  paidAt: "เวลาที่ชำระคำสั่งซื้อ",
  shipping: "ยอดรวมค่าจัดส่งที่ร้านค้าจ่ายจริง",
  affiliate: "ค่าคอมมิชชั่นแอฟฟิลิเอต",
};

interface DailyFee {
  paid_on: string;
  service_fee: number;
  shipping_net: number;
  affiliate_fee: number;
  order_count: number;
}

// สรุปค่าธรรมเนียมรายวัน (ตามวันที่ชำระเงิน) ไว้เทียบกับใบกำกับภาษีของ TikTok
// ค่าบริการแพลตฟอร์ม = ค่าธรรมเนียมทั้งหมด − ค่าจัดส่งสุทธิ − ค่าคอมมิชชั่นแอฟฟิลิเอต (ใบกำกับไม่รวมสองอย่างหลัง)
function buildDaily(raw: Record<string, any>[]): DailyFee[] {
  const m = new Map<string, DailyFee>();
  for (const r of raw) {
    const day = parseDay(r[COL.paidAt]);
    if (!day) continue;
    const total = num(r[COL.fee]);
    const ship = num(r[COL.shipping]);
    const aff = num(r[COL.affiliate]);
    const cur = m.get(day) ?? { paid_on: day, service_fee: 0, shipping_net: 0, affiliate_fee: 0, order_count: 0 };
    cur.service_fee += -(total - ship - aff);
    cur.shipping_net += -ship;
    cur.affiliate_fee += -aff;
    cur.order_count += 1;
    m.set(day, cur);
  }
  return [...m.values()].map((d) => ({
    ...d,
    service_fee: Math.round(d.service_fee * 100) / 100,
    shipping_net: Math.round(d.shipping_net * 100) / 100,
    affiliate_fee: Math.round(d.affiliate_fee * 100) / 100,
  }));
}

// ไฟล์ที่ TikTok ส่งออกมีค่า dimension ผิด (เช่น A1:X2) ทำให้ XLSX อ่านได้แค่ 1-2 แถว — คำนวณช่วงข้อมูลจริงจากเซลล์ที่มีอยู่
function fixRef(ws: XLSX.WorkSheet) {
  let maxR = 0, maxC = 0;
  for (const key of Object.keys(ws)) {
    if (key[0] === "!") continue;
    const c = XLSX.utils.decode_cell(key);
    if (c.r > maxR) maxR = c.r;
    if (c.c > maxC) maxC = c.c;
  }
  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
}

const num = (v: any) => {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};
const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function TiktokIncomeImport({
  sales,
  onClose,
  onDone,
}: {
  sales: SaleLite[];
  onClose: () => void;
  onDone: () => void;
}) {
  const supabase = createClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<IncomeRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [markReceived, setMarkReceived] = useState(true);
  const [done, setDone] = useState<string | null>(null);
  const [dbOrders, setDbOrders] = useState<Map<string, SaleLite> | null>(null);
  const [daily, setDaily] = useState<DailyFee[]>([]);
  const [srcFile, setSrcFile] = useState<File | null>(null);
  const [keepFile, setKeepFile] = useState(true);

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setMsg(null);
    setRows(null);
    setSrcFile(file);
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const sheetName = wb.SheetNames.find((n) => n.includes("รายละเอียดคำสั่งซื้อ") || /order details/i.test(n)) ?? wb.SheetNames[0];
      fixRef(wb.Sheets[sheetName]);
      const raw: Record<string, any>[] = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: "", raw: false });
      if (raw.length === 0 || !(COL.order in raw[0]) || !(COL.net in raw[0])) {
        throw new Error('ไม่ใช่ไฟล์รายได้ของ TikTok Shop (ไม่พบคอลัมน์ "หมายเลขคำสั่งซื้อ" / "ยอดการชำระเงินทั้งหมด") — ต้องเป็นไฟล์ที่ส่งออกจากเมนู การเงิน → รายได้');
      }
      setDaily(buildDaily(raw));
      const out: IncomeRow[] = [];
      const seen = new Set<string>();
      for (const r of raw) {
        const order_no = String(r[COL.order] ?? "").replace(/[\t\s]/g, "");
        if (!/^\d{10,}$/.test(order_no) || seen.has(order_no)) continue;
        seen.add(order_no);
        out.push({
          order_no,
          net: num(r[COL.net]),
          gross: num(r[COL.gross]),
          fee: Math.abs(num(r[COL.fee])),
          refunded: num(r[COL.refund]) !== 0,
          paid_on: parseDay(r[COL.paidAt]),
        });
      }
      if (out.length === 0) throw new Error("ไม่พบรายการคำสั่งซื้อในไฟล์");

      // ดึงบิล TikTok ทั้งหมดของร้านเพื่อจับคู่ด้วยเลขออเดอร์ (เก็บไว้ในชื่อลูกค้าตอนนำเข้า)
      const data: any[] = [];
      const nos = out.map((o) => o.order_no);
      for (let i = 0; i < nos.length; i += 150) {
        const { data: part, error } = await supabase
          .from("sales")
        .select("id, customer_name, channel, status, total, platform_fee_amount, platform_fee_actual")
        .eq("channel", "tiktok")
        .eq("status", "completed")
        .in("customer_name", nos.slice(i, i + 150));
        if (error) throw error;
        data.push(...(part ?? []));
      }
      setDbOrders(new Map((data ?? []).map((s: any) => [String(s.customer_name).trim(), s])));
      setRows(out);
    } catch (err: any) {
      setMsg(err.message ?? String(err));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const settled = rows?.filter((r) => r.net > 0 && !r.refunded) ?? [];
  const zero = rows?.filter((r) => !(r.net > 0)) ?? [];
  const matched = settled.filter((r) => dbOrders?.has(r.order_no));
  const unmatched = settled.filter((r) => !dbOrders?.has(r.order_no));
  const already = matched.filter((r) => dbOrders?.get(r.order_no)?.platform_fee_actual != null);

  async function apply() {
    setBusy(true);
    setMsg(null);
    try {
      // เก็บสรุปค่าธรรมเนียมรายวัน (ไว้เทียบกับใบกำกับภาษี TikTok)
      let dailyNote = "";
      if (daily.length > 0) {
        const { error: dErr } = await supabase
          .from("platform_fee_daily")
          .upsert(daily.map((d) => ({ ...d, platform: "tiktok", updated_at: new Date().toISOString() })), { onConflict: "shop_id,platform,paid_on" });
        dailyNote = dErr ? ` · เก็บยอดรายวันไม่สำเร็จ (${dErr.message})` : ` · เก็บยอดค่าธรรมเนียมรายวัน ${daily.length} วันไว้เทียบใบกำกับ`;
        // เก็บไฟล์รายได้ต้นฉบับเป็นหลักฐานภาษี
        if (keepFile && srcFile && !dErr) {
          try {
            const { data: u } = await supabase.auth.getUser();
            const { data: prof } = await supabase.from("profiles").select("shop_id").eq("id", u.user!.id).single();
            const ext = (srcFile.name.split(".").pop() ?? "xlsx").toLowerCase().replace(/[^a-z0-9]/g, "") || "xlsx";
            const path = `${prof!.shop_id}/income/tiktok/${Date.now()}.${ext}`;
            const ct = ext === "xls" ? "application/vnd.ms-excel" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            const { error: upErr } = await supabase.storage.from("tax-evidence").upload(path, srcFile, { contentType: ct, upsert: false });
            if (upErr) throw upErr;
            const days = daily.map((d) => d.paid_on).sort();
            const { error: insErr } = await supabase.from("platform_income_files").insert({
              platform: "tiktok", period_start: days[0], period_end: days[days.length - 1],
              file_name: srcFile.name, file_path: path, size_bytes: srcFile.size,
            });
            if (insErr) throw insErr;
            dailyNote += " · เก็บไฟล์รายได้เป็นหลักฐานแล้ว";
          } catch (fe: any) {
            dailyNote += ` · เก็บไฟล์ต้นฉบับไม่สำเร็จ (${fe.message ?? fe})`;
          }
        }
      }
      let head = "ไม่มีบิลที่จับคู่ได้";
      if (matched.length > 0) {
        const payload = matched.map((r) => ({ order_no: r.order_no, fee: r.fee, net: r.net, paid_on: r.paid_on }));
        const { data, error } = await supabase.rpc("apply_platform_settlement", { p_rows: payload, p_mark_received: markReceived });
        if (error) throw error;
        head =
          `บันทึกค่าธรรมเนียมจริง ${data.updated} บิล` +
          (markReceived ? ` · ทำเครื่องหมายรับเงินแล้ว ${data.received} บิล` : "") +
          (data.not_found?.length ? ` · หาบิลไม่เจอ ${data.not_found.length}` : "");
      }
      setDone(head + dailyNote);
    } catch (err: any) {
      setMsg(err.message ?? String(err));
    } finally {
      setBusy(false);
    }
  }

  const sumFee = matched.reduce((t, r) => t + r.fee, 0);
  const sumNet = matched.reduce((t, r) => t + r.net, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-xl">
        <div className="flex items-start justify-between border-b p-4">
          <div>
            <h2 className="text-lg font-bold">อัปโหลดไฟล์รายได้ TikTok — ค่าธรรมเนียมจริง</h2>
            <p className="text-xs text-gray-500">
              อ่านค่าธรรมเนียมและยอดเงินที่โอนเข้าจริงต่อออเดอร์ แล้วบันทึกลงบิลที่ตรงกัน (จับคู่ด้วยเลขออเดอร์) แทนค่าประมาณจาก %
            </p>
          </div>
          <button onClick={onClose} className="text-2xl leading-none text-gray-400 hover:text-gray-600">×</button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {!rows && !done && (
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 text-center text-sm text-gray-500 hover:bg-gray-50">
              <span className="text-3xl">📊</span>
              <span className="mt-2 font-medium">{busy ? "กำลังอ่านไฟล์..." : "เลือกไฟล์ income_….xlsx จาก TikTok Seller Center"}</span>
              <span className="mt-1 text-xs">การเงิน → รายได้ → ส่งออก (ไม่ใช่ไฟล์จากหน้าจัดการคำสั่งซื้อ)</span>
              <input ref={fileRef} type="file" accept=".xlsx,.xls" onChange={handleFile} disabled={busy} className="hidden" />
            </label>
          )}
          {msg && <p className="mt-3 text-sm text-red-600">{msg}</p>}
          {done && (
            <div className="rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">
              {done}
              <div className="mt-3">
                <button onClick={onDone} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white">ปิดและรีเฟรช</button>
              </div>
            </div>
          )}

          {rows && !done && (
            <>
              <div className="mb-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                <div className="rounded-xl bg-gray-50 p-3"><p className="text-gray-500">ในไฟล์</p><p className="text-lg font-bold">{rows.length}</p></div>
                <div className="rounded-xl bg-emerald-50 p-3"><p className="text-gray-500">จับคู่บิลได้ (โอนแล้ว)</p><p className="text-lg font-bold text-emerald-700">{matched.length}</p></div>
                <div className="rounded-xl bg-amber-50 p-3"><p className="text-gray-500">ไม่มีบิลในระบบ</p><p className="text-lg font-bold text-amber-700">{unmatched.length}</p></div>
                <div className="rounded-xl bg-gray-50 p-3"><p className="text-gray-500">ยังไม่โอน / คืนเงิน</p><p className="text-lg font-bold text-gray-600">{zero.length}</p></div>
              </div>

              <div className="mb-3 rounded-xl border p-3 text-sm">
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <span>ค่าธรรมเนียมจริงรวม <b className="text-red-600">-฿{baht(sumFee)}</b></span>
                  <span>เงินเข้าจริงรวม <b className="text-emerald-700">฿{baht(sumNet)}</b></span>
                  {already.length > 0 && <span className="text-gray-500">({already.length} บิลเคยบันทึกแล้ว — จะอัปเดตทับ)</span>}
                </div>
              </div>

              <div className="max-h-72 overflow-y-auto rounded-xl border">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-gray-50 text-left text-gray-500">
                    <tr>
                      <th className="px-3 py-2">เลขออเดอร์</th>
                      <th className="px-3 py-2 text-right">ยอดบิลในระบบ</th>
                      <th className="px-3 py-2 text-right">ค่าธรรมเนียมที่ประมาณ</th>
                      <th className="px-3 py-2 text-right">ค่าธรรมเนียมจริง</th>
                      <th className="px-3 py-2 text-right">เงินเข้าจริง</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matched.map((r) => {
                      const s = dbOrders!.get(r.order_no)!;
                      return (
                        <tr key={r.order_no} className="border-t">
                          <td className="px-3 py-1.5 font-mono">{r.order_no}</td>
                          <td className="px-3 py-1.5 text-right">฿{baht(Number(s.total))}</td>
                          <td className="px-3 py-1.5 text-right text-gray-400">{Number(s.platform_fee_amount) > 0 ? `฿${baht(Number(s.platform_fee_amount))}` : "-"}</td>
                          <td className="px-3 py-1.5 text-right text-red-600">-฿{baht(r.fee)}</td>
                          <td className="px-3 py-1.5 text-right font-semibold text-emerald-700">฿{baht(r.net)}</td>
                        </tr>
                      );
                    })}
                    {matched.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-400">ไม่มีบิลที่จับคู่ได้ — ต้องนำเข้าไฟล์ออเดอร์ของ TikTok ก่อน</td></tr>}
                  </tbody>
                </table>
              </div>
              {unmatched.length > 0 && (
                <p className="mt-2 text-xs text-amber-700">
                  ไม่มีบิลในระบบ {unmatched.length} ออเดอร์ (เช่น {unmatched.slice(0, 3).map((r) => r.order_no).join(", ")}) — น่าจะยังไม่ได้นำเข้าไฟล์ออเดอร์ของวันนั้น
                </p>
              )}
              {zero.length > 0 && (
                <p className="mt-1 text-xs text-gray-500">ออเดอร์ที่ยอดโอนเป็น 0 (ยกเลิก/คืนเงิน/ยังไม่โอน) {zero.length} รายการ จะไม่ถูกแก้ไข</p>
              )}
            </>
          )}
        </div>

        {rows && !done && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t p-4">
            <div className="space-y-1">
              <label className="flex items-center gap-1.5 text-xs text-gray-600">
                <input type="checkbox" checked={markReceived} onChange={(e) => setMarkReceived(e.target.checked)} />
                ทำเครื่องหมาย "รับเงินแล้ว" ให้บิลที่ TikTok โอนแล้ว
              </label>
              <label className="flex items-center gap-1.5 text-xs text-gray-600">
                <input type="checkbox" checked={keepFile} onChange={(e) => setKeepFile(e.target.checked)} />
                เก็บไฟล์รายได้นี้เป็นหลักฐานภาษี (ดาวน์โหลดได้ที่หน้าแฟ้มหลักฐานภาษี)
              </label>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setRows(null)} className="rounded-lg border px-4 py-2 text-sm">เลือกไฟล์ใหม่</button>
              <button onClick={apply} disabled={busy || (matched.length === 0 && daily.length === 0)} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-50">
                {busy ? "กำลังบันทึก..." : matched.length === 0 ? "เก็บยอดรายวันไว้เทียบใบกำกับ" : `บันทึก (${matched.length} บิล)`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
