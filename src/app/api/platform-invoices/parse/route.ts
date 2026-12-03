import { NextRequest, NextResponse } from "next/server";
import { extractText, getDocumentProxy } from "unpdf";
import { createClient } from "@/lib/supabase/server";
import { parsePlatformDoc } from "@/lib/platformInvoice";

export const runtime = "nodejs";
export const maxDuration = 60;

// อ่านข้อความจาก PDF ใบกำกับภาษี/ใบลดหนี้/ใบเสร็จของ TikTok (ไม่ใช้ AI — ดึงจากตัว PDF โดยตรง)
export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
    if (profile?.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบ" }, { status: 403 });

    const form = await req.formData();
    const files = form.getAll("files").filter((f): f is File => f instanceof File).slice(0, 30);
    if (files.length === 0) return NextResponse.json({ error: "ไม่พบไฟล์" }, { status: 400 });

    const results: { name: string; doc?: ReturnType<typeof parsePlatformDoc>; error?: string }[] = [];
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) {
        results.push({ name: f.name, error: "ไฟล์ใหญ่เกิน 8MB" });
        continue;
      }
      try {
        const pdf = await getDocumentProxy(new Uint8Array(await f.arrayBuffer()));
        const { text } = await extractText(pdf, { mergePages: true });
        const doc = parsePlatformDoc(text);
        results.push(doc ? { name: f.name, doc } : { name: f.name, error: "ไม่ใช่ใบกำกับ/ใบลดหนี้/ใบเสร็จของ TikTok ที่ระบบรู้จัก" });
      } catch {
        results.push({ name: f.name, error: "เปิดไฟล์ PDF ไม่ได้" });
      }
    }
    return NextResponse.json({ results });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "อ่านไฟล์ไม่สำเร็จ" }, { status: 500 });
  }
}
