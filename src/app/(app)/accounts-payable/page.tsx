import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import AccountsPayableClient from "./AccountsPayableClient";

export default async function AccountsPayablePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from("profiles").select("role, shop_id").eq("id", user!.id).single();
  if (profile?.role !== "admin") redirect("/dashboard");

  const { data: payables } = await supabase
    .from("payables")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);

  const { data: receivedPOs } = await supabase
    .from("purchase_orders")
    .select("id, supplier_invoice_no, payment_status, paid_at, payment_note, payment_link, attachment_url, bill_images, po_total, freight_cost, received_at, note, suppliers(name, credit_days), purchase_order_items(id, qty, unit_cost, products(name, unit))")
    .eq("status", "received")
    .order("received_at", { ascending: false })
    .limit(300);

  const { data: payments } = await supabase
    .from("payable_payments")
    .select("id, kind, ref_id, amount, paid_date, method, note, attachment_url, created_at")
    .order("paid_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(2000);

  return (
    <AccountsPayableClient
      payments={(payments as any) ?? []}
      payables={payables ?? []}
      receivedPOs={(receivedPOs as any) ?? []}
      shopId={profile?.shop_id ?? ""}
    />
  );
}
