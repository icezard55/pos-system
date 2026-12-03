import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import SettingsClient from "./SettingsClient";
import PlanPricing from "@/components/PlanPricing";
import { TRIAL_MONTHS } from "@/lib/pricing";

export default async function SettingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from("profiles").select("role, shop_id").eq("id", user!.id).single();
  if (profile?.role !== "admin") redirect("/dashboard");

  const { data: settings } = await supabase.from("shop_settings").select("*").maybeSingle();
  const { data: shop } = await supabase.from("shops").select("slug").eq("id", profile.shop_id).maybeSingle();

  const { data: accessRows } = await supabase.rpc("my_access_status");
  const access: any = Array.isArray(accessRows) ? accessRows[0] : accessRows;
  const fmt = (d: string) => new Date(d).toLocaleDateString("th-TH", { year: "numeric", month: "long", day: "numeric" });
  const now = Date.now();
  const paidOk = access?.paid_until && new Date(access.paid_until).getTime() > now;
  const trialOk = access?.trial_ends_at && new Date(access.trial_ends_at).getTime() > now;
  const internal = access && !access.trial_ends_at && !access.paid_until;

  return (
    <>
      {access && !internal && (
        <div className="mb-6 max-w-xl rounded-2xl bg-white p-5 shadow-sm">
          <h2 className="mb-1 font-semibold text-gray-800">แพ็กเกจและการต่ออายุ</h2>
          <p className="text-sm text-gray-600">
            {paidOk
              ? `ชำระแล้ว ใช้งานได้ถึง ${fmt(access.paid_until)}`
              : trialOk
              ? `ทดลองใช้ฟรี (${TRIAL_MONTHS} เดือน) ถึง ${fmt(access.trial_ends_at)}`
              : "หมดอายุการใช้งาน"}
          </p>
          <PlanPricing compact />
        </div>
      )}
      <SettingsClient userEmail={user!.email ?? ""} initialSettings={settings} shopSlug={shop?.slug ?? null} shopId={profile.shop_id ?? ""} />
    </>
  );
}
