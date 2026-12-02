import { createClient } from "@/lib/supabase/server";
import DashboardClient, { type DashboardData } from "./DashboardClient";
import MfaBanner from "./MfaBanner";

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function daysUntil(dateStr: string) {
  const d = new Date(dateStr + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86400000);
}

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user!.id).single();
  const isAdmin = profile?.role === "admin";
  const [{ data: summary }, { data: settings }] = isAdmin
    ? await Promise.all([supabase.rpc("dashboard_summary"), supabase.from("shop_settings").select("shop_name").maybeSingle()])
    : [{ data: null }, { data: null }];

  const in30Days = new Date();
  in30Days.setDate(in30Days.getDate() + 30);
  const in30DaysStr = in30Days.toISOString().slice(0, 10);

  const [{ data: todaySales }, { data: products }, { data: lowStock }, { data: expiringSoon }] = await Promise.all([
    supabase.from("sales").select("total").gte("created_at", startOfToday()).eq("status", "completed"),
    supabase.from("products").select("id", { count: "exact", head: true }),
    supabase.from("products").select("id,name,stock_qty,low_stock_threshold").order("stock_qty", { ascending: true }).limit(8),
    supabase
      .from("products")
      .select("id,name,expiry_date,stock_qty")
      .not("expiry_date", "is", null)
      .lte("expiry_date", in30DaysStr)
      .order("expiry_date", { ascending: true })
      .limit(20),
  ]);

  // แจ้งเตือนเจ้าหนี้ใกล้/เลยกำหนด (เฉพาะแอดมิน)
  let apOverdue = 0, apSoon = 0;
  if (isAdmin) {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const t0 = new Date();
    const today = iso(t0);
    const t7 = new Date(); t7.setDate(t7.getDate() + 7);
    const in7 = iso(t7);
    const [{ data: apPOs }, { data: apManual }] = await Promise.all([
      supabase.from("purchase_orders").select("received_at, suppliers(credit_days)").eq("status", "received").neq("payment_status", "paid").limit(500),
      supabase.from("payables").select("due_date").neq("payment_status", "paid").not("due_date", "is", null).limit(500),
    ]);
    const dues: string[] = [];
    for (const po of (apPOs ?? []) as any[]) {
      const sup = Array.isArray(po.suppliers) ? po.suppliers[0] : po.suppliers;
      const cd = Number(sup?.credit_days ?? 0);
      if (cd > 0 && po.received_at) {
        const d = new Date(po.received_at);
        d.setDate(d.getDate() + cd);
        dues.push(iso(d));
      }
    }
    for (const p of (apManual ?? []) as any[]) dues.push(String(p.due_date));
    apOverdue = dues.filter((d) => d < today).length;
    apSoon = dues.filter((d) => d >= today && d <= in7).length;
  }

  const todayTotal = (todaySales ?? []).reduce((sum, s) => sum + Number(s.total), 0);
  const todayCount = (todaySales ?? []).length;
  const lowStockItems = (lowStock ?? []).filter((p) => Number(p.stock_qty) <= Number(p.low_stock_threshold));
  const expiringItems = expiringSoon ?? [];

  const cards = [
    { label: "ยอดขายวันนี้", value: `฿${todayTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}` },
    { label: "จำนวนบิลวันนี้", value: `${todayCount} บิล` },
    { label: "สินค้าใกล้หมด", value: `${lowStockItems.length} รายการ` },
    { label: "สินค้าใกล้/หมดอายุ", value: `${expiringItems.length} รายการ` },
  ];

  return (
    <div>
      {isAdmin && <MfaBanner />}
      {isAdmin && (apOverdue > 0 || apSoon > 0) && (
        <a
          href="/accounts-payable"
          className={`mb-4 block rounded-2xl border px-4 py-3 text-sm font-medium ${apOverdue > 0 ? "border-red-200 bg-red-50 text-red-700" : "border-amber-200 bg-amber-50 text-amber-700"}`}
        >
          🔔 บิลที่ต้องจ่าย: {apOverdue > 0 && `เลยกำหนด ${apOverdue} รายการ`}
          {apOverdue > 0 && apSoon > 0 && " · "}
          {apSoon > 0 && `ครบภายใน 7 วัน ${apSoon} รายการ`} — กดเพื่อดูรายละเอียด
        </a>
      )}
      {isAdmin && summary ? (
        <DashboardClient data={summary as DashboardData} shopName={settings?.shop_name || "ร้านของคุณ"} />
      ) : (
        <>
          <h1 className="mb-6 text-2xl font-bold">แดชบอร์ด</h1>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map((c) => (
              <div key={c.label} className="rounded-2xl bg-white p-6 shadow-sm">
                <p className="text-sm text-gray-500">{c.label}</p>
                <p className="mt-2 text-2xl font-bold text-gray-800">{c.value}</p>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="mt-8 rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-4 font-semibold text-gray-800">⚠️ สินค้าสต๊อกต่ำ / ใกล้หมด</h2>
        {lowStockItems.length === 0 ? (
          <p className="text-sm text-gray-500">ไม่มีสินค้าใกล้หมดสต๊อก</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-gray-500">
                <th className="py-2">สินค้า</th>
                <th className="py-2">คงเหลือ</th>
                <th className="py-2">แจ้งเตือนที่</th>
              </tr>
            </thead>
            <tbody>
              {lowStockItems.map((p) => (
                <tr key={p.id} className="border-b last:border-0">
                  <td className="py-2">{p.name}</td>
                  <td className="py-2 font-medium text-red-600">{p.stock_qty}</td>
                  <td className="py-2 text-gray-500">{p.low_stock_threshold}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="mt-8 rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-4 font-semibold text-gray-800">⏰ สินค้าใกล้หมดอายุ / หมดอายุแล้ว (30 วัน)</h2>
        {expiringItems.length === 0 ? (
          <p className="text-sm text-gray-500">ไม่มีสินค้าใกล้หมดอายุ</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-gray-500">
                <th className="py-2">สินค้า</th>
                <th className="py-2">คงเหลือ</th>
                <th className="py-2">วันหมดอายุ</th>
                <th className="py-2">สถานะ</th>
              </tr>
            </thead>
            <tbody>
              {expiringItems.map((p) => {
                const d = daysUntil(p.expiry_date!);
                const expired = d < 0;
                return (
                  <tr key={p.id} className="border-b last:border-0">
                    <td className="py-2">{p.name}</td>
                    <td className="py-2">{p.stock_qty}</td>
                    <td className="py-2 text-gray-500">{p.expiry_date}</td>
                    <td className={`py-2 font-medium ${expired ? "text-red-600" : "text-orange-600"}`}>
                      {expired ? `หมดอายุแล้ว ${Math.abs(d)} วัน` : `เหลืออีก ${d} วัน`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
