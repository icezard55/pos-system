import { redirect } from "next/navigation";
import { fetchAllRows } from "@/lib/fetchAll";
import { createClient } from "@/lib/supabase/server";
import TaxEvidenceClient from "./TaxEvidenceClient";

export default async function TaxEvidencePage({ searchParams }: { searchParams: Promise<{ year?: string }> }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data: profile } = await supabase.from("profiles").select("role, shop_id").eq("id", user!.id).single();
  if (profile?.role !== "admin") redirect("/dashboard");

  const sp = await searchParams;
  const nowYear = Number(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" }).slice(0, 4));
  const y = Number(sp?.year);
  const year = Number.isInteger(y) && y >= 2020 && y <= nowYear + 1 ? y : nowYear;
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;

  const expenses = await fetchAllRows((f, t) =>
    supabase
      .from("expenses")
      .select("id, category, amount, expense_date, note, source, po_id, document_path")
      .gte("expense_date", from)
      .lte("expense_date", to)
      .neq("source", "platform_fee")
      .order("expense_date")
      .order("id")
      .range(f, t)
  );
  const platformFees = await fetchAllRows((f, t) =>
    supabase
      .from("expenses")
      .select("id, expense_date, amount")
      .gte("expense_date", from)
      .lte("expense_date", to)
      .eq("source", "platform_fee")
      .order("id")
      .range(f, t)
  );
  const feeByMonth: number[] = Array(12).fill(0);
  for (const r of platformFees) feeByMonth[Number(String(r.expense_date).slice(5, 7)) - 1] += Number(r.amount);

  const { data: customCats } = await supabase.from("expense_categories").select("key, label");
  const { data: docs } = await supabase
    .from("platform_invoices")
    .select("id, doc_type, doc_no, doc_date, period_start, period_end, original_doc_no, total, file_path")
    .gte("doc_date", from)
    .lte("doc_date", to)
    .order("doc_date");
  const { data: incomeFiles } = await supabase
    .from("platform_income_files")
    .select("id, platform, period_start, period_end, file_name, file_path")
    .lte("period_start", to)
    .gte("period_end", from)
    .order("period_start");
  const { data: pos } = await supabase
    .from("purchase_orders")
    .select("id, supplier_invoice_no, received_at, po_total, bill_images, attachment_url, payment_status, suppliers(name)")
    .eq("status", "received")
    .gte("received_at", `${from}T00:00:00+07:00`)
    .lte("received_at", `${to}T23:59:59+07:00`)
    .order("received_at");

  return (
    <TaxEvidenceClient
      year={year}
      nowYear={nowYear}
      expenses={(expenses as any) ?? []}
      feeByMonth={feeByMonth}
      platformFeeCount={platformFees.length}
      customCats={Object.fromEntries((customCats ?? []).map((c: any) => [c.key, c.label]))}
      docs={(docs as any) ?? []}
      incomeFiles={(incomeFiles as any) ?? []}
      pos={(pos as any) ?? []}
    />
  );
}
