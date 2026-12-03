import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import PlatformInvoicesClient from "./PlatformInvoicesClient";

export default async function PlatformInvoicesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from("profiles").select("role, shop_id").eq("id", user!.id).single();
  if (profile?.role !== "admin") redirect("/dashboard");

  const { data: docs } = await supabase
    .from("platform_invoices")
    .select("id, doc_type, doc_no, doc_date, period_start, period_end, original_doc_no, subtotal_ex_vat, vat, total, file_path")
    .order("period_start", { ascending: false })
    .order("doc_no", { ascending: false })
    .limit(500);
  const { data: daily } = await supabase
    .from("platform_fee_daily")
    .select("paid_on, service_fee, shipping_net, affiliate_fee, order_count")
    .eq("platform", "tiktok")
    .order("paid_on", { ascending: false })
    .limit(3000);

  const { data: booked } = await supabase.rpc("platform_fee_booked_daily", { p_platform: "tiktok" });

  return (
    <PlatformInvoicesClient
      docs={(docs as any) ?? []}
      daily={(daily as any) ?? []}
      booked={(booked as any) ?? []}
      shopId={profile?.shop_id ?? ""}
    />
  );
}
