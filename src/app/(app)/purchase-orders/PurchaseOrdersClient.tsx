"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import { createClient } from "@/lib/supabase/client";
import DocumentScanButton from "@/components/DocumentScanButton";

const PO_HEADER_MAP: Record<string, string> = {
  sku: "sku", "รหัสสินค้า": "sku", "รหัส": "sku",
  name: "name", "ชื่อสินค้า": "name", "ชื่อ": "name",
  unit_cost: "unit_cost", "ราคาทุนล่าสุด": "unit_cost", "ราคาทุน": "unit_cost", "ราคาทุนต่อหน่วย": "unit_cost",
  qty: "qty", "จำนวน": "qty", "จำนวนรับของ": "qty", "จำนวนสั่งซื้อ": "qty", "จำนวนที่สั่ง": "qty",
};

const PO_EDIT_HEADER_MAP: Record<string, string> = {
  po_id: "po_id", "รหัสใบสั่งซื้อ": "po_id",
  item_id: "item_id", "รหัสรายการ": "item_id",
  invoice_no: "invoice_no", "เลขที่บิลผู้จัดจำหน่าย": "invoice_no",
  freight: "freight", "ค่าขนส่ง": "freight",
  note: "note", "หมายเหตุ": "note",
  sku: "sku", "รหัสสินค้า": "sku",
  product_name: "product_name", "สินค้า": "product_name", "ชื่อสินค้า": "product_name",
  qty: "qty", "จำนวน": "qty", "จำนวนรับของ": "qty", "จำนวนสั่งซื้อ": "qty", "จำนวนที่สั่ง": "qty",
  unit_cost: "unit_cost", "ราคาทุนต่อหน่วย": "unit_cost", "ราคาทุน": "unit_cost",
};

interface SupplierOption {
  id: string;
  name: string;
}

interface ProductOption {
  id: string;
  sku: string | null;
  name: string;
  unit: string;
  cost_price: number;
  alt_unit?: string | null;
  alt_unit_qty?: number | null;
}

interface POItem {
  id: string;
  product_id: string;
  qty: number;
  unit_cost: number;
  products: { name: string; unit: string } | { name: string; unit: string }[] | null;
}

type PaymentStatus = "unpaid" | "pending_transfer" | "paid";

interface PO {
  id: string;
  supplier_id: string | null;
  status: "draft" | "received" | "cancelled";
  note: string | null;
  created_at: string;
  received_at: string | null;
  payment_status: PaymentStatus;
  paid_at: string | null;
  payment_note: string | null;
  po_total: number | null;
  supplier_invoice_no: string | null;
  freight_cost: number;
  attachment_url: string | null;
  document_path: string | null;
  suppliers: { name: string } | { name: string }[] | null;
  purchase_order_items: POItem[];
}

const paymentLabel: Record<PaymentStatus, string> = {
  unpaid: "ยังไม่จ่าย",
  pending_transfer: "รอโอน",
  paid: "จ่ายแล้ว",
};

const paymentBadgeClass: Record<PaymentStatus, string> = {
  unpaid: "bg-red-100 text-red-700",
  pending_transfer: "bg-yellow-100 text-yellow-700",
  paid: "bg-green-100 text-green-700",
};

function oneName(v: { name: string } | { name: string }[] | null): string {
  if (!v) return "-";
  return Array.isArray(v) ? v[0]?.name ?? "-" : v.name;
}

interface DraftLine {
  productId: string;
  qty: string;
  unitCost: string;
  useAlt?: boolean; // กรอกเป็นหน่วยใหญ่ (เช่น ม้วน) — แปลงเป็นหน่วยนับหลักตอนบันทึก
  // มาจากการอ่านรูปบิล
  billText?: string; // ข้อความรายการตามบิล
  guess?: boolean; // ระบบเดาสินค้าให้ — ต้องให้ผู้ใช้ยืนยัน
  mismatch?: string; // เตือนเมื่อ จำนวน × ราคา ไม่ตรงกับยอดในบิล
  // สินค้าใหม่ที่ยังไม่มีในระบบ — สร้างให้ตอนบันทึก
  isNew?: boolean;
  newName?: string;
  newSku?: string;
  newSell?: string;
  newUnit?: string;
}

// จับคู่ข้อความลายมือกับชื่อสินค้าแบบคร่าวๆ (bigram + ตัวเลขขนาด/เบอร์ต้องตรงกัน)
function normText(s: string) {
  return s.toLowerCase().replace(/[\s\-_/,.()\[\]*×x:+"']+/g, "");
}
function bigr(s: string): Set<string> {
  const o = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) o.add(s.slice(i, i + 2));
  return o;
}
function nums(s: string): string[] {
  return s.match(/[0-9]+/g) ?? [];
}
function billScore(text: string, productName: string): number {
  const a = bigr(normText(text));
  const b = bigr(normText(productName));
  if (!a.size || !b.size) return 0;
  let inter = 0;
  a.forEach((g) => b.has(g) && inter++);
  let sc = 0.6 * (inter / a.size) + 0.4 * ((2 * inter) / (a.size + b.size));
  const na = nums(text);
  const nb = nums(productName);
  if (na.length && nb.length) sc = na.some((n) => nb.includes(n)) ? Math.min(1, sc + 0.15) : sc * 0.4;
  return sc;
}

// ลดขนาดรูปก่อนส่ง AI (ลายมือยังอ่านออก แต่ส่งเร็วและไม่ใหญ่เกิน)
async function shrinkImage(file: File, maxSide = 1800): Promise<{ base64: string; mediaType: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error("เปิดรูปไม่ได้"));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/jpeg", 0.88);
    return { base64: data.split(",")[1], mediaType: "image/jpeg" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function productLabel(p: { sku: string | null; name: string } | undefined): string {
  if (!p) return "";
  return p.sku ? `[${p.sku}] ${p.name}` : p.name;
}

function ProductAutocomplete({
  products,
  value,
  onSelect,
}: {
  products: ProductOption[];
  value: string;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState(() => productLabel(products.find((p) => p.id === value)));
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setQuery(productLabel(products.find((p) => p.id === value)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const q = query.trim().toLowerCase();
  const filtered = (
    q ? products.filter((p) => `${p.sku ?? ""} ${p.name}`.toLowerCase().includes(q)) : products
  ).slice(0, 30);

  return (
    <div className="relative min-w-[10rem] flex-1">
      <input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="พิมพ์รหัสหรือชื่อสินค้าเพื่อค้นหา..."
        className="w-full rounded-lg border px-2 py-1.5 text-sm"
      />
      {open && (
        <div className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-lg border bg-white shadow-lg">
          {filtered.length === 0 && <p className="px-3 py-2 text-xs text-gray-400">ไม่พบสินค้า</p>}
          {filtered.map((p) => (
            <button
              type="button"
              key={p.id}
              onMouseDown={() => {
                onSelect(p.id);
                setQuery(productLabel(p));
                setOpen(false);
              }}
              className="block w-full px-3 py-1.5 text-left text-sm hover:bg-gray-50"
            >
              {productLabel(p)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SupplierAutocomplete({
  suppliers,
  value,
  onSelect,
}: {
  suppliers: SupplierOption[];
  value: string;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState(() => suppliers.find((s) => s.id === value)?.name ?? "");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setQuery(suppliers.find((s) => s.id === value)?.name ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const q = query.trim().toLowerCase();
  const filtered = (q ? suppliers.filter((s) => s.name.toLowerCase().includes(q)) : suppliers).slice(0, 30);

  return (
    <div className="relative">
      <input
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          if (e.target.value.trim() === "") onSelect("");
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="พิมพ์ชื่อผู้จัดจำหน่ายเพื่อค้นหา..."
        className="w-full rounded-lg border px-3 py-2 text-sm"
      />
      {open && (
        <div className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-lg border bg-white shadow-lg">
          <button
            type="button"
            onMouseDown={() => {
              onSelect("");
              setQuery("");
              setOpen(false);
            }}
            className="block w-full px-3 py-1.5 text-left text-sm text-gray-400 hover:bg-gray-50"
          >
            - ไม่ระบุ -
          </button>
          {filtered.length === 0 && <p className="px-3 py-2 text-xs text-gray-400">ไม่พบผู้จัดจำหน่าย</p>}
          {filtered.map((s) => (
            <button
              type="button"
              key={s.id}
              onMouseDown={() => {
                onSelect(s.id);
                setQuery(s.name);
                setOpen(false);
              }}
              className="block w-full px-3 py-1.5 text-left text-sm hover:bg-gray-50"
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function PurchaseOrdersClient({
  suppliers,
  products: productsProp,
  orders,
  shopId,
}: {
  suppliers: SupplierOption[];
  products: ProductOption[];
  orders: PO[];
  shopId: string;
}) {
  const router = useRouter();
  const supabase = createClient();
  // สินค้าที่เพิ่งสร้างจากบิล (ก่อนที่หน้าจะรีเฟรช)
  const [extraProducts, setExtraProducts] = useState<ProductOption[]>([]);
  const products: ProductOption[] = [...productsProp, ...extraProducts.filter((x) => !productsProp.some((p) => p.id === x.id))];
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id ?? "");
  const [note, setNote] = useState("");
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState("");
  const [attachmentUrl, setAttachmentUrl] = useState("");
  const [linkSavingId, setLinkSavingId] = useState<string | null>(null);
  const [freightCost, setFreightCost] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([{ productId: products[0]?.id ?? "", qty: "", unitCost: "" }]);
  const [busy, setBusy] = useState(false);
  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [billBusy, setBillBusy] = useState(false);
  const [billMsg, setBillMsg] = useState<string | null>(null);
  const billRef = useRef<HTMLInputElement>(null);
  // รูปบิลที่ถ่าย (ย่อแล้ว) — อัปโหลดเก็บไว้ตอนบันทึกใบสั่งซื้อ เพื่อดูที่หน้าเจ้าหนี้
  const billBlobs = useRef<Blob[]>([]);
  const [billCount, setBillCount] = useState(0);
  const [saveBillImages, setSaveBillImages] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const [editImporting, setEditImporting] = useState(false);
  const [editImportMsg, setEditImportMsg] = useState<string | null>(null);
  const editFileRef = useRef<HTMLInputElement>(null);

  const draftItemsTotal = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitCost) || 0), 0);
  const draftGrandTotal = draftItemsTotal + (Number(freightCost) || 0);

  const payable = orders.filter((po) => po.status === "received" && po.payment_status !== "paid");
  const payableTotal = payable.reduce((s, po) => s + Number(po.po_total ?? 0), 0);
  const receivedOrders = orders.filter((po) => po.status === "received");
  const totalReceivedValue = receivedOrders.reduce((s, po) => s + Number(po.po_total ?? 0), 0);

  function addLine() {
    setLines((prev) => [...prev, { productId: products[0]?.id ?? "", qty: "", unitCost: "" }]);
  }
  function removeLine(idx: number) {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  }
  function updateLine(idx: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  }

  async function handleCreate(e: React.FormEvent | null, receiveNow = false) {
    e?.preventDefault();
    setError(null);
    setDoneMsg(null);
    // รายการจากบิลที่ยังไม่ได้ระบุสินค้า — ห้ามข้ามเงียบๆ
    const unresolved = lines.filter((l) => l.billText && !l.productId && !l.isNew && Number(l.qty) > 0);
    if (unresolved.length) {
      setError(`ยังมี ${unresolved.length} รายการที่ยังไม่ได้เลือกสินค้า — เลือกสินค้าที่มีในระบบ หรือกด "➕ สินค้าใหม่"`);
      return;
    }
    if (receiveNow) {
      const g = lines.filter((l) => l.guess && l.productId && Number(l.qty) > 0);
      if (g.length) {
        setError(`มี ${g.length} รายการที่ระบบเดาสินค้าให้ — กด "ถูกต้อง ✓" ทุกรายการก่อนรับเข้าสต๊อก`);
        return;
      }
    }
    // ตรวจสินค้าใหม่: ต้องมีชื่อ + ราคาขาย, รหัสห้ามซ้ำ
    const skuSeen = new Set<string>();
    for (const l of lines.filter((x) => x.isNew && Number(x.qty) > 0)) {
      if (!(l.newName ?? "").trim()) { setError("สินค้าใหม่ต้องมีชื่อสินค้า"); return; }
      if (!(Number(l.newSell) > 0)) { setError(`สินค้าใหม่ "${l.newName}" ต้องกำหนดราคาขาย`); return; }
      const sku = (l.newSku ?? "").trim().toLowerCase();
      if (sku) {
        const dup = products.find((p) => (p.sku ?? "").toLowerCase() === sku);
        if (dup || skuSeen.has(sku)) {
          setError(`รหัสสินค้า "${l.newSku}" ซ้ำ${dup ? `กับ "${dup.name}"` : "ในรายการเดียวกัน"} — เปลี่ยนรหัส หรือเลือกสินค้าเดิม`);
          return;
        }
        skuSeen.add(sku);
      }
    }
    const nValid = lines.filter((l) => (l.productId || l.isNew) && Number(l.qty) > 0);
    if (nValid.length === 0) {
      setError("กรุณาเพิ่มรายการสินค้าอย่างน้อย 1 รายการ");
      return;
    }
    if (receiveNow) {
      const nNew = nValid.filter((l) => l.isNew).length;
      const mm = nValid.filter((l) => l.mismatch).length;
      if (!window.confirm(
        `รับสินค้าเข้าสต๊อกทันที ${nValid.length} รายการ` + (nNew ? ` (สร้างสินค้าใหม่ ${nNew})` : "") +
        (mm ? `\n⚠️ มี ${mm} รายการที่ยอดไม่ตรงกับบิล` : "") + "\n\nยืนยัน?"
      )) return;
    }
    setBusy(true);
    try {
      // 1) สร้างสินค้าใหม่ก่อน
      const resolved: DraftLine[] = lines.map((l) => ({ ...l }));
      let createdCount = 0;
      for (let i = 0; i < resolved.length; i++) {
        const l = resolved[i];
        if (!l.isNew || !(Number(l.qty) > 0)) continue;
        const row = {
          shop_id: shopId,
          name: (l.newName ?? "").trim(),
          sku: (l.newSku ?? "").trim() || null,
          unit: (l.newUnit ?? "").trim() || "ชิ้น",
          cost_price: Number(l.unitCost) || 0,
          sell_price: Number(l.newSell),
          stock_qty: 0,
        };
        const { data: np, error: pe } = await supabase.from("products").insert(row).select("id").single();
        if (pe) throw new Error(`สร้างสินค้า "${row.name}" ไม่สำเร็จ: ${pe.message}` + (createdCount ? ` (สร้างแล้ว ${createdCount} รายการ ไม่ต้องสร้างซ้ำ)` : ""));
        resolved[i] = { ...l, productId: np.id, isNew: false, guess: false };
        createdCount++;
        setExtraProducts((prev) => [...prev, { id: np.id, sku: row.sku, name: row.name, unit: row.unit, cost_price: row.cost_price }]);
        setLines(resolved.map((x) => ({ ...x })));
      }
      // 2) สร้างใบสั่งซื้อ
      const items = resolved
        .filter((l) => l.productId && Number(l.qty) > 0)
        .map((l) => {
          const p = products.find((x) => x.id === l.productId);
          const f = l.useAlt && p?.alt_unit_qty ? Number(p.alt_unit_qty) : 1;
          // รับเป็นหน่วยใหญ่: จำนวนคูณตัวคูณ, ราคาทุนต่อหน่วยหารตัวคูณ (ยอดรวมเท่าเดิม)
          return {
            product_id: l.productId,
            qty: Math.round(Number(l.qty) * f * 100) / 100,
            unit_cost: Math.round(((Number(l.unitCost) || 0) / f) * 10000) / 10000,
          };
        });
      const { data: newPoId, error } = await supabase.rpc("create_purchase_order", {
        p_supplier_id: supplierId || null,
        p_items: items,
        p_note: note || null,
        p_supplier_invoice_no: supplierInvoiceNo || null,
        p_freight_cost: Number(freightCost) || 0,
      });
      if (error) throw error;
      // จำการจับคู่ชื่อตามบิลกับสินค้า ไว้ใช้กับบิลถัดไปของผู้จัดจำหน่ายรายนี้
      const aliasRows = resolved
        .filter((l) => l.billText && l.productId && !l.guess && supplierId)
        .map((l) => ({ supplier_id: supplierId, alias: l.billText!, product_id: l.productId, shop_id: shopId }));
      if (aliasRows.length) {
        await supabase.from("supplier_item_alias").upsert(aliasRows, { onConflict: "shop_id,supplier_id,alias" });
      }
      // เก็บรูปบิลไว้ให้ดูที่หน้าเจ้าหนี้ (ไม่สำเร็จไม่ถือว่าพลาด — ใบสั่งซื้อสร้างแล้ว)
      let billSaveWarn = "";
      if (saveBillImages && newPoId && billBlobs.current.length > 0) {
        try {
          const paths: string[] = [];
          for (let k = 0; k < billBlobs.current.length; k++) {
            const path = `${shopId}/${newPoId}/${Date.now()}-${k + 1}.jpg`;
            const { error: upErr } = await supabase.storage.from("po-bills").upload(path, billBlobs.current[k], { contentType: "image/jpeg", upsert: false });
            if (upErr) throw upErr;
            paths.push(path);
          }
          const { error: setErr } = await supabase.rpc("set_po_bill_images", { p_po_id: newPoId, p_paths: paths });
          if (setErr) throw setErr;
        } catch (err: any) {
          billSaveWarn = ` (เก็บรูปบิลไม่สำเร็จ: ${err.message ?? err})`;
        }
      }
      billBlobs.current = [];
      setBillCount(0);
      const link = normalizeUrl(attachmentUrl);
      if (link && newPoId) {
        const { error: linkErr } = await supabase.rpc("set_po_attachment_url", { p_po_id: newPoId, p_url: link });
        if (linkErr) throw new Error("สร้างใบสั่งซื้อแล้ว แต่บันทึกลิงก์ไม่สำเร็จ: " + linkErr.message);
      }
      if (receiveNow && newPoId) {
        const { error: rcvErr } = await supabase.rpc("receive_purchase_order", { p_po_id: newPoId });
        if (rcvErr) {
          setLines([{ productId: products[0]?.id ?? "", qty: "", unitCost: "" }]);
          setShowCreate(false);
          router.refresh();
          throw new Error("สร้างใบสั่งซื้อ (แบบร่าง) แล้ว แต่รับเข้าสต๊อกไม่สำเร็จ: " + rcvErr.message + " — กดรับสินค้าจากรายการด้านล่างอีกครั้ง");
        }
      }
      setDoneMsg(
        (receiveNow ? `✅ รับเข้าสต๊อกแล้ว ${items.length} รายการ` : `บันทึกใบสั่งซื้อ (แบบร่าง) ${items.length} รายการ`) +
          (createdCount ? ` · สร้างสินค้าใหม่ ${createdCount} รายการ` : "") + billSaveWarn
      );
      setLines([{ productId: products[0]?.id ?? "", qty: "", unitCost: "" }]);
      setNote("");
      setAttachmentUrl("");
      setSupplierInvoiceNo("");
      setFreightCost("");
      setShowCreate(false);
      router.refresh();
    } catch (err: any) {
      setError(err.message ?? "สร้างใบสั่งซื้อไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  // ลิงก์เอกสารแนบ (Google Drive ฯลฯ) — ไม่บังคับ ถ้าพิมพ์มาไม่มี http(s):// จะเติม https:// ให้เอง
  function normalizeUrl(raw: string): string {
    const v = raw.trim();
    if (!v) return "";
    return /^https?:\/\//i.test(v) ? v : "https://" + v;
  }

  async function handleEditLink(po: PO) {
    const entered = prompt("ใส่ลิงก์เอกสารแนบ (เช่น Google Drive) — เว้นว่างเพื่อลบลิงก์", po.attachment_url ?? "");
    if (entered === null) return;
    setLinkSavingId(po.id);
    setError(null);
    try {
      const { error } = await supabase.rpc("set_po_attachment_url", { p_po_id: po.id, p_url: normalizeUrl(entered) || null });
      if (error) throw error;
      router.refresh();
    } catch (err: any) {
      setError(err.message ?? "บันทึกลิงก์ไม่สำเร็จ");
    } finally {
      setLinkSavingId(null);
    }
  }

  function downloadPOTemplate() {
    const ws = XLSX.utils.json_to_sheet(
      products.map((p) => ({
        "รหัสสินค้า": p.sku ?? "",
        "ชื่อสินค้า": p.name,
        "หน่วย": p.unit,
        "ราคาทุนล่าสุด": Number(p.cost_price),
        "จำนวน": "",
      }))
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "purchase_order");
    XLSX.writeFile(wb, "template_นำเข้าใบสั่งซื้อ.xlsx");
  }

  async function handleBillImages(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0 || !supplierId) return;
    setBillBusy(true);
    setBillMsg(null);
    setError(null);
    try {
      // ชื่อที่เคยสอนระบบไว้ของผู้จัดจำหน่ายรายนี้
      const { data: aliasRows } = await supabase
        .from("supplier_item_alias").select("alias, product_id").eq("supplier_id", supplierId);
      const aliasMap = new Map<string, string>((aliasRows ?? []).map((a: any) => [normText(a.alias), a.product_id]));

      const newLines: DraftLine[] = [];
      const warnings: string[] = [];
      let billNoFound = "";
      let freightFound = 0;
      const dates: string[] = [];

      for (let fi = 0; fi < files.length; fi++) {
        setBillMsg(`กำลังอ่านรูปที่ ${fi + 1}/${files.length}...`);
        const img = await shrinkImage(files[fi]);
        try {
          const bin = atob(img.base64);
          const arr = new Uint8Array(bin.length);
          for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
          billBlobs.current.push(new Blob([arr], { type: img.mediaType }));
          setBillCount(billBlobs.current.length);
        } catch {}
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 65000);
        let res: Response;
        try {
          res = await fetch("/api/ai/read-bill", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ imageBase64: img.base64, mediaType: img.mediaType }),
            signal: ctrl.signal,
          });
        } finally {
          clearTimeout(t);
        }
        const rawText = await res.text();
        let json: any = null;
        try { json = JSON.parse(rawText); } catch {}
        if (!json) throw new Error(`รูปที่ ${fi + 1}: เซิร์ฟเวอร์ตอบกลับผิดปกติ (HTTP ${res.status}) ลองใหม่อีกครั้ง`);
        if (!res.ok) throw new Error(`รูปที่ ${fi + 1}: ${json.error ?? "อ่านไม่สำเร็จ"}`);
        const r = json.result;
        if (r.bill_no && !billNoFound) billNoFound = String(r.bill_no);
        if (r.bill_date) dates.push(String(r.bill_date));
        freightFound += Number(r.freight) || 0;

        let sum = 0;
        for (const l of r.lines as any[]) {
          const qty = Number(l.qty) || 0;
          const price = Number(l.unit_price) || 0;
          if (qty <= 0) continue;
          const text = String(l.text ?? "").trim();
          const amount = l.amount != null ? Number(l.amount) : null;
          sum += amount ?? qty * price;

          let productId = aliasMap.get(normText(text)) ?? "";
          let guess = false;
          if (!productId && text) {
            let best: { id: string; sc: number } | null = null;
            for (const p of products) {
              const sc = billScore(text, p.name);
              if (!best || sc > best.sc) best = { id: p.id, sc };
            }
            if (best && best.sc >= 0.45) {
              productId = best.id;
              guess = true;
            }
          }
          const mismatch = amount != null && Math.abs(qty * price - amount) > 0.5
            ? `${qty} × ${price} = ${(qty * price).toLocaleString("th-TH")} แต่บิลเขียน ${amount.toLocaleString("th-TH")} — ตรวจจำนวน/ราคา`
            : undefined;
          newLines.push({ productId, qty: String(qty), unitCost: String(price), billText: text, guess, mismatch });
        }
        if (r.subtotal_written != null && Math.abs(Number(r.subtotal_written) - sum) > 0.5) {
          warnings.push(`รูปที่ ${fi + 1}: ยอดรวมที่อ่านได้ ${sum.toLocaleString("th-TH")} ไม่ตรงกับยอดในบิล ${Number(r.subtotal_written).toLocaleString("th-TH")} (อาจอ่านตัวเลขผิดบางบรรทัด)`);
        }
        for (const u of (r.uncertain ?? []) as string[]) warnings.push(`รูปที่ ${fi + 1}: ${u}`);
      }

      if (newLines.length === 0) {
        setBillMsg("อ่านรายการสินค้าจากรูปไม่ได้ ลองถ่ายใหม่ให้เห็นทั้งใบ แสงสว่างพอ");
        return;
      }
      // แทนที่บรรทัดว่างเริ่มต้น แต่คงรายการที่กรอกไว้แล้ว
      setLines((prev) => [...prev.filter((l) => l.productId && Number(l.qty) > 0), ...newLines]);
      if (billNoFound && !supplierInvoiceNo) setSupplierInvoiceNo(billNoFound);
      if (freightFound > 0 && !freightCost) setFreightCost(String(freightFound));
      if (dates.length && !note) setNote(`อ่านจากรูปบิล วันที่ ${dates.join(", ")}`);
      const needPick = newLines.filter((l) => !l.productId).length;
      const guessed = newLines.filter((l) => l.guess).length;
      setBillMsg(
        `อ่านได้ ${newLines.length} รายการ — ไม่พบในระบบ/ต้องเลือกเอง ${needPick} · ระบบเดาให้ (ตรวจสอบ) ${guessed} · ตรงกับที่เคยสอนไว้ ${newLines.length - needPick - guessed}` +
          (freightFound > 0 ? ` · ค่าส่งในบิล ฿${freightFound.toLocaleString("th-TH")} ใส่ช่องค่าขนส่งให้แล้ว` : "") +
          (warnings.length ? ` | ⚠️ ${warnings.join(" | ")}` : "")
      );
    } catch (err: any) {
      setBillMsg(err?.name === "AbortError" ? "อ่านรูปนานเกินไป ลองใหม่" : `อ่านบิลไม่สำเร็จ: ${err.message ?? err}`);
    } finally {
      setBillBusy(false);
      if (billRef.current) billRef.current.value = "";
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportMsg(null);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const raw: Record<string, any>[] = XLSX.utils.sheet_to_json(ws, { defval: "", raw: false });

      const rows = raw
        .map((row) => {
          const mapped: Record<string, any> = {};
          for (const key of Object.keys(row)) {
            const norm = PO_HEADER_MAP[key.trim()] ?? PO_HEADER_MAP[key.trim().toLowerCase()];
            if (norm) mapped[norm] = row[key];
          }
          return mapped;
        })
        .filter((r) => Number(r.qty) > 0);

      if (rows.length === 0) {
        setImportMsg("ไม่พบแถวที่มีจำนวนมากกว่า 0 ในไฟล์ กรุณากรอกคอลัมน์ \"จำนวน\" สำหรับสินค้าที่ต้องการสั่งซื้อ");
        return;
      }

      const newLines: DraftLine[] = [];
      const unmatched: string[] = [];
      rows.forEach((r) => {
        const sku = String(r.sku ?? "").trim();
        const name = String(r.name ?? "").trim();
        let product = sku ? products.find((p) => (p.sku ?? "").trim() === sku) : undefined;
        if (!product && name) product = products.find((p) => p.name.trim() === name);
        if (!product) {
          unmatched.push(sku || name || "(ไม่ระบุ)");
          return;
        }
        newLines.push({
          productId: product.id,
          qty: String(Number(r.qty) || 0),
          unitCost: String(Number(r.unit_cost) || product.cost_price || 0),
        });
      });

      if (newLines.length > 0) {
        setLines(newLines);
      }
      setImportMsg(
        `นำเข้ารายการสินค้าแล้ว ${newLines.length} รายการ` +
          (unmatched.length > 0 ? ` — ไม่พบสินค้าที่ตรงกับรหัส/ชื่อ ${unmatched.length} รายการ: ${unmatched.join(", ")}` : "")
      );
    } catch (err: any) {
      setImportMsg(`นำเข้าไม่สำเร็จ: ${err.message ?? err}`);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function handleReceive(po: PO) {
    if (!confirm(`ยืนยันรับสินค้าเข้าตามใบสั่งซื้อนี้? สต๊อกและราคาทุนจะถูกอัปเดตทันที`)) return;
    setReceivingId(po.id);
    setError(null);
    try {
      const { error } = await supabase.rpc("receive_purchase_order", { p_po_id: po.id });
      if (error) throw error;
      router.refresh();
    } catch (err: any) {
      setError(err.message ?? "รับสินค้าเข้าไม่สำเร็จ");
    } finally {
      setReceivingId(null);
    }
  }

  function downloadPOExport() {
    const statusLabel: Record<PO["status"], string> = { draft: "รอรับสินค้า", received: "รับเข้าแล้ว", cancelled: "ยกเลิกแล้ว" };

    const summarySheet = XLSX.utils.json_to_sheet(
      orders.map((po) => ({
        "ผู้จัดจำหน่าย": oneName(po.suppliers),
        "เลขที่บิลผู้จัดจำหน่าย": po.supplier_invoice_no ?? "",
        "สถานะ": statusLabel[po.status],
        "สถานะจ่ายเงิน": po.status === "received" ? paymentLabel[po.payment_status] : "",
        "วันที่สร้าง": new Date(po.created_at).toLocaleString("th-TH"),
        "วันที่รับเข้า": po.received_at ? new Date(po.received_at).toLocaleString("th-TH") : "",
        "วันที่จ่ายเงิน": po.paid_at ? new Date(po.paid_at).toLocaleString("th-TH") : "",
        "ค่าขนส่ง": Number(Number(po.freight_cost || 0).toFixed(2)),
        "มูลค่าใบสั่งซื้อ": Number(Number(po.po_total ?? 0).toFixed(2)),
        "หมายเหตุ": po.note ?? "",
      }))
    );

    const itemRows: Record<string, any>[] = [];
    orders.forEach((po) => {
      po.purchase_order_items.forEach((it) => {
        itemRows.push({
          "ผู้จัดจำหน่าย": oneName(po.suppliers),
          "เลขที่บิลผู้จัดจำหน่าย": po.supplier_invoice_no ?? "",
          "สินค้า": oneName(it.products),
          "จำนวน": Number(it.qty),
          "ราคาทุนต่อหน่วย": Number(it.unit_cost),
          "รวม": Number((Number(it.qty) * Number(it.unit_cost)).toFixed(2)),
        });
      });
    });

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, summarySheet, "ใบสั่งซื้อ");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(itemRows), "รายการสินค้า");
    XLSX.writeFile(wb, `ใบสั่งซื้อ_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  function downloadEditablePOs() {
    const draftOrders = orders.filter((po) => po.status === "draft");
    const rows: Record<string, any>[] = [];
    draftOrders.forEach((po) => {
      po.purchase_order_items.forEach((it) => {
        const product = products.find((p) => p.id === it.product_id);
        rows.push({
          "รหัสใบสั่งซื้อ": po.id,
          "รหัสรายการ": it.id,
          "ผู้จัดจำหน่าย": oneName(po.suppliers),
          "วันที่สร้าง": new Date(po.created_at).toLocaleString("th-TH"),
          "เลขที่บิลผู้จัดจำหน่าย": po.supplier_invoice_no ?? "",
          "ค่าขนส่ง": Number(po.freight_cost || 0),
          "หมายเหตุ": po.note ?? "",
          "รหัสสินค้า": product?.sku ?? "",
          "สินค้า": oneName(it.products),
          "จำนวน": Number(it.qty),
          "ราคาทุนต่อหน่วย": Number(it.unit_cost),
        });
      });
    });
    if (rows.length === 0) {
      alert("ไม่มีใบสั่งซื้อที่ยังไม่รับสินค้าเข้า (สถานะรอรับสินค้า) ให้ดาวน์โหลด");
      return;
    }
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "แก้ไขใบสั่งซื้อ");
    XLSX.writeFile(wb, `แก้ไขใบสั่งซื้อ_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  async function handleImportPOEdits(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setEditImporting(true);
    setEditImportMsg(null);
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: "array" });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const raw: Record<string, any>[] = XLSX.utils.sheet_to_json(ws, { defval: "", raw: false });

      const rows = raw
        .map((row) => {
          const mapped: Record<string, any> = {};
          for (const key of Object.keys(row)) {
            const norm = PO_EDIT_HEADER_MAP[key.trim()] ?? PO_EDIT_HEADER_MAP[key.trim().toLowerCase()];
            if (norm) mapped[norm] = row[key];
          }
          return mapped;
        })
        .filter((r) => String(r.po_id ?? "").trim() && Number(r.qty) > 0);

      if (rows.length === 0) {
        setEditImportMsg("ไม่พบข้อมูลที่ใช้ได้ในไฟล์ — ห้ามลบหรือแก้คอลัมน์ \"รหัสใบสั่งซื้อ\" และตรวจสอบว่าคอลัมน์ \"จำนวน\" มากกว่า 0");
        return;
      }

      function findProduct(sku: string, name: string) {
        if (sku) {
          const bySku = products.find((p) => (p.sku ?? "").trim().toLowerCase() === sku.toLowerCase());
          if (bySku) return bySku;
        }
        if (name) {
          const exact = products.find((p) => p.name.trim().toLowerCase() === name.toLowerCase());
          if (exact) return exact;
        }
        return null;
      }

      interface EditGroup {
        po_id: string;
        invoice_no: string;
        freight: string;
        note: string;
        items: { item_id: string; sku: string; product_name: string; qty: number; unit_cost: number }[];
      }
      const groups = new Map<string, EditGroup>();
      rows.forEach((r) => {
        const poId = String(r.po_id).trim();
        if (!groups.has(poId)) {
          groups.set(poId, {
            po_id: poId,
            invoice_no: String(r.invoice_no ?? "").trim(),
            freight: String(r.freight ?? "").trim(),
            note: String(r.note ?? "").trim(),
            items: [],
          });
        }
        groups.get(poId)!.items.push({
          item_id: String(r.item_id ?? "").trim(),
          sku: String(r.sku ?? "").trim(),
          product_name: String(r.product_name ?? "").trim(),
          qty: Number(r.qty) || 0,
          unit_cost: Number(r.unit_cost) || 0,
        });
      });

      let successCount = 0;
      const errors: string[] = [];
      for (const g of groups.values()) {
        try {
          const items = g.items.map((it) => {
            if (it.item_id) {
              return { item_id: it.item_id, qty: it.qty, unit_cost: it.unit_cost };
            }
            // ไม่ระบุ "รหัสรายการ" = เพิ่มสินค้าใหม่เข้าใบสั่งซื้อนี้ จับคู่ด้วยรหัสสินค้า/ชื่อสินค้า
            const product = findProduct(it.sku, it.product_name);
            if (!product) throw new Error(`ไม่พบสินค้า "${it.sku || it.product_name}" สำหรับเพิ่มในใบสั่งซื้อ`);
            return { item_id: null, product_id: product.id, qty: it.qty, unit_cost: it.unit_cost || product.cost_price };
          });
          const { error: rpcError } = await supabase.rpc("update_draft_purchase_order", {
            p_po_id: g.po_id,
            p_supplier_invoice_no: g.invoice_no || null,
            p_freight_cost: Number(g.freight) || 0,
            p_note: g.note || null,
            p_items: items,
          });
          if (rpcError) throw rpcError;
          successCount++;
        } catch (err: any) {
          errors.push(`${err.message ?? err}`);
        }
      }

      setEditImportMsg(
        `อัปเดตสำเร็จ ${successCount} ใบ จากทั้งหมด ${groups.size} ใบ` +
          (errors.length > 0 ? ` — ล้มเหลว ${errors.length}: ${errors.join(" | ")}` : "")
      );
      router.refresh();
    } catch (err: any) {
      setEditImportMsg(`นำเข้าไม่สำเร็จ: ${err.message ?? err}`);
    } finally {
      setEditImporting(false);
      if (editFileRef.current) editFileRef.current.value = "";
    }
  }

  async function handleCancel(po: PO) {
    if (!confirm(`ยืนยันยกเลิกใบสั่งซื้อนี้? (ยกเลิกได้เฉพาะใบที่ยังไม่รับสินค้าเข้า)`)) return;
    setReceivingId(po.id);
    setError(null);
    try {
      const { error } = await supabase.rpc("cancel_purchase_order", { p_po_id: po.id });
      if (error) throw error;
      router.refresh();
    } catch (err: any) {
      setError(err.message ?? "ยกเลิกใบสั่งซื้อไม่สำเร็จ");
    } finally {
      setReceivingId(null);
    }
  }

  async function handlePaymentStatus(po: PO, status: PaymentStatus) {
    let note: string | null = null;
    if (status === "paid") {
      // บังคับกรอกหมายเหตุทุกครั้งที่กดจ่ายแล้ว (เช่น จ่ายด้วยวิธีไหน จ่ายให้ใคร)
      const entered = window.prompt(`ระบุหมายเหตุการจ่ายเงินให้ผู้จัดจำหน่ายรายนี้ (บังคับกรอก):`);
      if (entered === null) return;
      if (!entered.trim()) {
        alert("จำเป็นต้องกรอกหมายเหตุก่อนบันทึกว่าจ่ายเงินแล้ว");
        return;
      }
      note = entered.trim();
    }
    setPayingId(po.id);
    setError(null);
    try {
      const { error } = await supabase.rpc("update_po_payment_status", { p_po_id: po.id, p_status: status, p_note: note });
      if (error) throw error;
      router.refresh();
    } catch (err: any) {
      setError(err.message ?? "อัปเดตสถานะการจ่ายเงินไม่สำเร็จ");
    } finally {
      setPayingId(null);
    }
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">ใบสั่งซื้อสินค้า</h1>
        <div className="flex items-center gap-2">
          <button onClick={downloadPOExport} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold hover:bg-gray-50">
            📊 ส่งออก Excel
          </button>
          <button onClick={() => setShowCreate((v) => !v)} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-dark">
            {showCreate ? "ยกเลิก" : "+ สร้างใบสั่งซื้อ"}
          </button>
        </div>
      </div>

      <div className="mb-6 space-y-2 rounded-2xl bg-white p-4 shadow-sm">
        <span className="text-sm font-medium text-gray-700">แก้ไขใบสั่งซื้อที่มีอยู่ผ่าน Excel:</span>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={downloadEditablePOs} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50">
            ⬇️ ดาวน์โหลดใบสั่งซื้อ (แก้ไขได้)
          </button>
          <label className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50">
            {editImporting ? "กำลังอัปเดต..." : "📥 นำเข้าไฟล์ที่แก้ไขแล้ว"}
            <input
              ref={editFileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handleImportPOEdits}
              disabled={editImporting}
              className="hidden"
            />
          </label>
        </div>
        <p className="text-xs text-gray-400">
          ดาวน์โหลดได้เฉพาะใบสั่งซื้อที่ยังไม่รับสินค้าเข้า (สถานะรอรับสินค้า) แก้ไขจำนวน/ราคาทุน/เลขที่บิล/ค่าขนส่ง/หมายเหตุ ในไฟล์แล้วนำเข้ากลับเพื่ออัปเดต —
          <span className="font-medium text-gray-500"> ห้ามแก้คอลัมน์ "รหัสใบสั่งซื้อ"</span> เพราะใช้จับคู่ว่าจะแก้ไบไหน
          หากต้องการเพิ่มสินค้าใหม่เข้าใบเดิม ให้เพิ่มแถวใหม่ ใส่ "รหัสใบสั่งซื้อ" เดิม เว้น "รหัสรายการ" ว่างไว้ แล้วกรอกรหัสสินค้า/ชื่อสินค้า+จำนวน+ราคาทุน
          ใบสั่งซื้อที่รับสินค้าเข้าแล้วจะไม่สามารถแก้ไขผ่านไฟล์นี้ได้ (ให้ใช้ปุ่มสถานะการจ่ายเงินแทน)
        </p>
        {editImportMsg && <p className="text-xs text-blue-700">{editImportMsg}</p>}
      </div>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-2xl bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">เจ้าหนี้การค้าคงค้าง (ยังไม่จ่าย + รอโอน)</p>
              <p className="mt-1 text-2xl font-bold text-red-600">฿{payableTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</p>
            </div>
            <p className="text-sm text-gray-400">{payable.length} ใบ</p>
          </div>
        </div>
        <div className="rounded-2xl bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">ผลรวมมูลค่าสินค้าที่รับเข้าทั้งหมด</p>
              <p className="mt-1 text-2xl font-bold text-brand">฿{totalReceivedValue.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</p>
            </div>
            <p className="text-sm text-gray-400">{receivedOrders.length} ใบ</p>
          </div>
        </div>
      </div>

      {showCreate && (
        <form onSubmit={handleCreate} className="mb-8 space-y-3 rounded-2xl bg-white p-5 shadow-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">ผู้จัดจำหน่าย</label>
              <SupplierAutocomplete suppliers={suppliers} value={supplierId} onSelect={setSupplierId} />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">เลขที่บิล/ใบกำกับของผู้จัดจำหน่าย</label>
              <input
                value={supplierInvoiceNo}
                onChange={(e) => setSupplierInvoiceNo(e.target.value)}
                placeholder="เช่น INV-2026-0001"
                className="w-full rounded-lg border px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">ค่าขนส่ง (ถ้ามี)</label>
              <input
                type="number" min={0} step="0.01"
                value={freightCost}
                onChange={(e) => setFreightCost(e.target.value)}
                placeholder="0.00"
                className="w-full rounded-lg border px-3 py-2 text-sm"
              />
              <p className="mt-1 text-xs text-gray-400">
                จะถูกบันทึกเป็นรายจ่ายอัตโนมัติในหมวด "ค่าขนส่ง" เมื่อรับสินค้าเข้า (ไม่รวมในยอดเจ้าหนี้การค้า)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-gray-50 p-3">
            <span className="text-xs font-medium text-gray-600">นำเข้ารายการสินค้าจาก Excel:</span>
            <button
              type="button"
              onClick={downloadPOTemplate}
              disabled={!supplierId}
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              ⬇️ ดาวน์โหลดเทมเพลต
            </button>
            <label
              className={`cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs hover:bg-gray-50 ${
                !supplierId ? "cursor-not-allowed opacity-50" : ""
              }`}
            >
              📥 นำเข้าจาก Excel
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleImportFile} disabled={!supplierId} className="hidden" />
            </label>
            {!supplierId && <span className="text-xs text-gray-400">กรุณาเลือกผู้จัดจำหน่ายก่อนดาวน์โหลด/นำเข้า</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 p-3">
            <span className="text-xs font-medium text-gray-600">อ่านรายการจากรูปบิล (ลายมือ):</span>
            <label
              className={`cursor-pointer rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs hover:bg-blue-50 ${
                !supplierId || billBusy ? "cursor-not-allowed opacity-50" : ""
              }`}
            >
              {billBusy ? "กำลังอ่าน..." : "📷 อ่านบิลจากรูป"}
              <input
                ref={billRef} type="file" accept="image/*" multiple
                onChange={handleBillImages} disabled={!supplierId || billBusy} className="hidden"
              />
            </label>
            <span className="text-xs text-gray-400">
              {supplierId ? "เลือกได้หลายรูป — ระบบอ่านแล้วใส่ในรายการด้านล่าง ให้ตรวจก่อนบันทึก" : "เลือกผู้จัดจำหน่ายก่อน"}
            </span>
          </div>
          {billMsg && <p className="text-xs text-blue-700">{billMsg}</p>}
          {billCount > 0 && (
            <label className="flex items-center gap-2 text-xs text-gray-600">
              <input type="checkbox" checked={saveBillImages} onChange={(e) => setSaveBillImages(e.target.checked)} />
              เก็บรูปบิลที่ถ่าย ({billCount} รูป) ไว้ดูที่หน้าเจ้าหนี้การค้า
              <button type="button" onClick={() => { billBlobs.current = []; setBillCount(0); }} className="text-gray-400 underline">ล้างรูป</button>
            </label>
          )}
          <p className="text-xs text-gray-400">
            รองรับไฟล์รายการสินค้าที่มีคอลัมน์ รหัสสินค้า/ชื่อสินค้า, ราคาทุน และคอลัมน์จำนวน (เช่น "จำนวน", "จำนวนรับของ", "จำนวนสั่งซื้อ") — ไม่ต้องใช้เทมเพลตด้านบนก็ได้ ถ้าไฟล์มีคอลัมน์เหล่านี้อยู่แล้ว
          </p>
          {importMsg && <p className="text-xs text-blue-700">{importMsg}</p>}

          <div className="space-y-2">
            <label className="block text-sm font-medium text-gray-700">รายการสินค้า</label>
            {lines.map((l, idx) => (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <ProductAutocomplete
                  products={products}
                  value={l.productId}
                  onSelect={(id) => {
                    const p = products.find((pp) => pp.id === id);
                    updateLine(idx, {
                      productId: id,
                      guess: false,
                      isNew: false,
                      unitCost: l.unitCost || (p ? String(p.cost_price) : l.unitCost),
                    });
                  }}
                />
                <input
                  type="number" min={0} step="0.01" placeholder="จำนวน"
                  value={l.qty} onChange={(e) => updateLine(idx, { qty: e.target.value })}
                  className="w-24 rounded-lg border px-2 py-1.5 text-sm"
                />
                {(() => {
                  const p = products.find((x) => x.id === l.productId);
                  if (!p?.alt_unit || !p.alt_unit_qty) return null;
                  return (
                    <select
                      value={l.useAlt ? "alt" : "base"}
                      onChange={(e) => {
                        const toAlt = e.target.value === "alt";
                        const f = Number(p.alt_unit_qty);
                        const c = Number(l.unitCost);
                        // แปลงราคาทุนต่อหน่วยให้ตรงกับหน่วยที่เลือก
                        updateLine(idx, { useAlt: toAlt, unitCost: c > 0 ? String(Math.round((toAlt ? c * f : c / f) * 100) / 100) : l.unitCost });
                      }}
                      className="rounded-lg border px-2 py-1.5 text-sm"
                      title={`1 ${p.alt_unit} = ${Number(p.alt_unit_qty)} ${p.unit}`}
                    >
                      <option value="base">{p.unit}</option>
                      <option value="alt">{p.alt_unit} (={Number(p.alt_unit_qty)} {p.unit})</option>
                    </select>
                  );
                })()}
                <input
                  type="number" min={0} step="0.01" placeholder={l.useAlt ? "ราคาทุน/หน่วยใหญ่" : "ราคาทุน/หน่วย"}
                  value={l.unitCost} onChange={(e) => updateLine(idx, { unitCost: e.target.value })}
                  className="w-28 rounded-lg border px-2 py-1.5 text-sm"
                />
                {Number(l.qty) > 0 && Number(l.unitCost) > 0 && (() => {
                  const q = Number(l.qty), c = Number(l.unitCost);
                  const f = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });
                  return (
                    <span className="whitespace-nowrap text-sm text-gray-600">
                      {f(c)} × {f(q)} = <b className="text-gray-900">฿{f(Math.round(q * c * 100) / 100)}</b>
                    </span>
                  );
                })()}
                {lines.length > 1 && (
                  <button type="button" onClick={() => removeLine(idx)} className="text-red-500">✕</button>
                )}
                {l.billText && (
                  <div className="w-full pl-1 text-[11px]">
                    <span className="text-gray-500">ตามบิล: {l.billText}</span>
                    {!l.productId && !l.isNew && (
                      <>
                        <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-red-700">ไม่พบในระบบ — เลือกสินค้าให้ตรง หรือ</span>
                        <button
                          type="button"
                          onClick={() => updateLine(idx, { isNew: true, newName: l.newName || l.billText, newUnit: l.newUnit || "ชิ้น" })}
                          className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800 hover:bg-amber-200"
                        >➕ สินค้าใหม่</button>
                      </>
                    )}
                    {l.productId && l.guess && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-amber-700">
                        ระบบเดา — ตรวจสอบ{" "}
                        <button type="button" onClick={() => updateLine(idx, { guess: false })} className="font-semibold underline">ถูกต้อง ✓</button>
                      </span>
                    )}
                    {l.mismatch && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-red-700">⚠️ {l.mismatch}</span>}
                  </div>
                )}
                {l.isNew && (
                  <div className="w-full rounded-lg border border-amber-300 bg-amber-50 p-2">
                    <p className="mb-1 text-[11px] font-semibold text-amber-800">
                      ➕ สินค้าใหม่ — ระบบจะสร้างสินค้านี้ แล้วรับเข้าสต๊อกตามจำนวนด้านบน (ราคาทุน = ช่อง "ราคาทุน/หน่วย")
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <input value={l.newName ?? ""} onChange={(e) => updateLine(idx, { newName: e.target.value })} placeholder="ชื่อสินค้า *" className="min-w-[10rem] flex-1 rounded-lg border px-2 py-1.5 text-sm" />
                      <input value={l.newSku ?? ""} onChange={(e) => updateLine(idx, { newSku: e.target.value })} placeholder="รหัสสินค้า" className="w-32 rounded-lg border px-2 py-1.5 text-sm" />
                      <input value={l.newUnit ?? ""} onChange={(e) => updateLine(idx, { newUnit: e.target.value })} placeholder="หน่วย" className="w-20 rounded-lg border px-2 py-1.5 text-sm" />
                      <input type="number" min={0} step="0.01" value={l.newSell ?? ""} onChange={(e) => updateLine(idx, { newSell: e.target.value })} placeholder="ราคาขาย *" className="w-28 rounded-lg border px-2 py-1.5 text-sm" />
                      {Number(l.unitCost) > 0 && Number(l.newSell) > 0 && (
                        <span className="text-[11px] text-gray-500">กำไร/หน่วย ฿{(Number(l.newSell) - Number(l.unitCost)).toLocaleString("th-TH", { maximumFractionDigits: 2 })}</span>
                      )}
                      <button type="button" onClick={() => updateLine(idx, { isNew: false })} className="text-[11px] text-gray-500 underline">ยกเลิก</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            {lines.some((l) => l.billText && !l.productId && !l.isNew) && (
              <button
                type="button"
                onClick={() => setLines((prev) => prev.map((l) => (l.billText && !l.productId && !l.isNew ? { ...l, isNew: true, newName: l.newName || l.billText, newUnit: l.newUnit || "ชิ้น" } : l)))}
                className="mr-3 rounded bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-200"
              >➕ ตั้งทุกรายการที่ไม่พบในระบบเป็นสินค้าใหม่</button>
            )}
            <button type="button" onClick={addLine} className="text-xs text-brand hover:underline">+ เพิ่มรายการ</button>
          </div>

          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="หมายเหตุ" className="w-full rounded-lg border px-3 py-2 text-sm" />
          <input
            type="text"
            inputMode="url"
            value={attachmentUrl}
            onChange={(e) => setAttachmentUrl(e.target.value)}
            placeholder="ลิงก์เอกสารแนบ เช่น Google Drive (ไม่บังคับ)"
            className="w-full rounded-lg border px-3 py-2 text-sm"
          />

          <div className="space-y-1 rounded-xl bg-gray-50 p-3">
            <div className="flex justify-between text-sm text-gray-600">
              <span>ยอดรวมค่าสินค้า</span>
              <span className="font-semibold text-gray-800">฿{draftItemsTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
            </div>
            {Number(freightCost) > 0 && (
              <div className="flex justify-between text-xs text-gray-400">
                <span>+ ค่าขนส่ง</span>
                <span>฿{Number(freightCost).toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
              </div>
            )}
            <div className="flex justify-between border-t pt-1 text-base font-bold text-gray-900">
              <span>ยอดรวมทั้งหมด</span>
              <span>฿{draftGrandTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => handleCreate(null, true)} className="rounded-lg bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
              {busy ? "กำลังบันทึก..." : "✅ บันทึกและรับเข้าสต๊อกทันที"}
            </button>
            <button type="submit" disabled={busy} className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-dark disabled:opacity-60">
              บันทึกเป็นแบบร่าง (รับเข้าทีหลัง)
            </button>
          </div>
        </form>
      )}

      {doneMsg && <p className="mb-3 rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{doneMsg}</p>}
      <div className="space-y-4">
        {orders.map((po) => (
          <div key={po.id} className="rounded-2xl bg-white p-5 shadow-sm">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">
                  {oneName(po.suppliers)}
                  {po.supplier_invoice_no && (
                    <span className="ml-2 rounded bg-gray-100 px-2 py-0.5 text-xs font-normal text-gray-600">
                      เลขที่บิล: {po.supplier_invoice_no}
                    </span>
                  )}
                </p>
                <p className="text-xs text-gray-500">
                  สร้างเมื่อ {new Date(po.created_at).toLocaleString("th-TH")}
                  {po.received_at && ` · รับเข้าเมื่อ ${new Date(po.received_at).toLocaleString("th-TH")}`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {po.status === "draft" && (
                  <span className="rounded-full bg-yellow-100 px-2 py-0.5 text-xs font-medium text-yellow-700">รอรับสินค้า</span>
                )}
                {po.status === "received" && (
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${paymentBadgeClass[po.payment_status]}`}>
                    {paymentLabel[po.payment_status]}
                  </span>
                )}
                {po.status === "cancelled" && (
                  <span className="rounded-full bg-gray-200 px-2 py-0.5 text-xs font-medium text-gray-600">ยกเลิกแล้ว</span>
                )}
                {po.status === "draft" && (
                  <button
                    onClick={() => handleReceive(po)}
                    disabled={receivingId === po.id}
                    className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-dark disabled:opacity-60"
                  >
                    {receivingId === po.id ? "กำลังรับ..." : "รับสินค้าเข้า"}
                  </button>
                )}
                {po.status === "draft" && (
                  <button
                    onClick={() => handleCancel(po)}
                    disabled={receivingId === po.id}
                    className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60"
                  >
                    ยกเลิกใบสั่งซื้อ
                  </button>
                )}
                {po.status === "received" && po.payment_status !== "paid" && (
                  <select
                    value={po.payment_status}
                    disabled={payingId === po.id}
                    onChange={(e) => handlePaymentStatus(po, e.target.value as PaymentStatus)}
                    className="rounded-lg border px-2 py-1.5 text-xs disabled:opacity-50"
                  >
                    <option value="unpaid">ยังไม่จ่าย</option>
                    <option value="pending_transfer">รอโอน</option>
                    <option value="paid">จ่ายแล้ว</option>
                  </select>
                )}
              </div>
            </div>
            {po.note && <p className="mb-2 text-xs text-gray-500">หมายเหตุ: {po.note}</p>}
            <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
              {po.attachment_url ? (
                <a
                  href={po.attachment_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex max-w-full items-center gap-1 truncate rounded-lg bg-blue-50 px-2.5 py-1 font-medium text-brand hover:underline"
                  title={po.attachment_url}
                >
                  🔗 เปิดลิงก์เอกสารแนบ
                </a>
              ) : null}
              <button
                type="button"
                onClick={() => handleEditLink(po)}
                disabled={linkSavingId === po.id}
                className="text-gray-500 hover:text-brand hover:underline disabled:opacity-50"
              >
                {linkSavingId === po.id ? "กำลังบันทึก..." : po.attachment_url ? "แก้ไขลิงก์" : "+ เพิ่มลิงก์เอกสาร"}
              </button>
              <DocumentScanButton
                kind="po"
                recordId={po.id}
                shopId={shopId}
                documentPath={po.document_path}
                onChanged={() => router.refresh()}
              />
            </div>
            {po.status === "received" && (
              <p className="mb-2 text-xs text-gray-400">
                มูลค่าใบสั่งซื้อ ฿{Number(po.po_total ?? 0).toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                {Number(po.freight_cost) > 0 && ` + ค่าขนส่ง ฿${Number(po.freight_cost).toLocaleString("th-TH", { minimumFractionDigits: 2 })}`}
                {po.paid_at && ` · จ่ายเงินเมื่อ ${new Date(po.paid_at).toLocaleString("th-TH")}`}
              </p>
            )}
            {po.payment_note && (
              <p className="mb-2 text-xs font-medium text-green-700">หมายเหตุการจ่ายเงิน: {po.payment_note}</p>
            )}
            {po.status === "draft" && Number(po.freight_cost) > 0 && (
              <p className="mb-2 text-xs text-gray-400">ค่าขนส่งที่ตั้งไว้ ฿{Number(po.freight_cost).toLocaleString("th-TH", { minimumFractionDigits: 2 })} (จะบันทึกเป็นรายจ่ายเมื่อรับสินค้าเข้า)</p>
            )}
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-gray-400">
                  <th className="py-1">สินค้า</th>
                  <th className="py-1 text-right">จำนวน</th>
                  <th className="py-1 text-right">ราคาทุน/หน่วย</th>
                  <th className="py-1 text-right">รวม</th>
                </tr>
              </thead>
              <tbody>
                {po.purchase_order_items.map((it) => (
                  <tr key={it.id} className="border-b last:border-0">
                    <td className="py-1">{oneName(it.products)}</td>
                    <td className="py-1 text-right">{it.qty}</td>
                    <td className="py-1 text-right">฿{Number(it.unit_cost).toLocaleString("th-TH")}</td>
                    <td className="py-1 text-right">฿{(Number(it.unit_cost) * Number(it.qty)).toLocaleString("th-TH")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {orders.length === 0 && <p className="text-center text-sm text-gray-400">ยังไม่มีใบสั่งซื้อ</p>}
      </div>
    </div>
  );
}
