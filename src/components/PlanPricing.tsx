import { BILLING_CONTACT, PRICE_MONTHLY, PRICE_YEARLY, YEARLY_SAVING } from "@/lib/pricing";

export default function PlanPricing({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? "" : "mt-4"}>
      <div className="grid grid-cols-2 gap-3 text-left">
        <div className="rounded-xl border p-3">
          <p className="text-xs text-gray-500">รายเดือน</p>
          <p className="text-xl font-bold text-gray-800">฿{PRICE_MONTHLY.toLocaleString("th-TH")}</p>
          <p className="text-[11px] text-gray-400">ต่อเดือน</p>
        </div>
        <div className="rounded-xl border-2 border-emerald-500 bg-emerald-50 p-3">
          <p className="text-xs text-emerald-700">รายปี (คุ้มกว่า)</p>
          <p className="text-xl font-bold text-gray-800">฿{PRICE_YEARLY.toLocaleString("th-TH")}</p>
          <p className="text-[11px] text-emerald-700">ประหยัด ฿{YEARLY_SAVING.toLocaleString("th-TH")} เทียบรายเดือน 12 เดือน</p>
        </div>
      </div>
      <p className="mt-3 text-xs text-gray-500">
        {BILLING_CONTACT || "ชำระโดยโอนเงิน แล้วแจ้งสลิปให้ผู้ดูแลระบบเพื่อต่ออายุ"}
      </p>
    </div>
  );
}
