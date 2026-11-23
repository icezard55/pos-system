"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import type { ActivePromotion, CartLine, Customer, LoyaltyReward, PaymentMethod, Product, SaleChannel } from "@/lib/types";
import { splitVat, SALE_CHANNEL_LABEL, MANUAL_SALE_CHANNELS, promotionBadgeText } from "@/lib/types";

interface PaymentRow {
  method: PaymentMethod;
  amount: string;
  received?: string;
}

interface BarcodeRow {
  product_id: string;
  barcode: string;
}

export default function PosClient({
  shopId,
  products,
  barcodes = [],
  showVatOnReceipt = true,
  promotions = [],
  loyaltyRewards = [],
  promptpayId = null,
}: {
  shopId: string;
  products: Product[];
  barcodes?: BarcodeRow[];
  showVatOnReceipt?: boolean;
  promotions?: ActivePromotion[];
  loyaltyRewards?: LoyaltyReward[];
  promptpayId?: string | null;
}) {
  const supabase = createClient();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [billDiscount, setBillDiscount] = useState("0");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanMsg, setScanMsg] = useState<string | null>(null);

  // customer / tax invoice
  const [customerName, setCustomerName] = useState("");
  const [customerName2, setCustomerName2] = useState("");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [showTaxFields, setShowTaxFields] = useState(false);
  const [customerTaxId, setCustomerTaxId] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [showCustomerInfo, setShowCustomerInfo] = useState(true);

  // payments
  const [splitMode, setSplitMode] = useState(false);
  const [singleMethod, setSingleMethod] = useState<PaymentMethod>("cash");
  const [payRows, setPayRows] = useState<PaymentRow[]>([{ method: "cash", amount: "" }]);
  const [cashReceived, setCashReceived] = useState("");
  const [showCashKeypad, setShowCashKeypad] = useState(false);
  const [keypadValue, setKeypadValue] = useState("0");
  const [changeResult, setChangeResult] = useState<{ amount: number; saleId: string } | null>(null);

  // ช่องทางการขาย (หน้าร้าน / แพลตฟอร์มออนไลน์)
  const [channel, setChannel] = useState<SaleChannel>("store");
  const [platformNameOther, setPlatformNameOther] = useState("");
  const [platformFeePct, setPlatformFeePct] = useState("");
  const [note, setNote] = useState("");

  // โค้ดส่วนลด
  const [discountCode, setDiscountCode] = useState("");
  const [appliedDiscount, setAppliedDiscount] = useState<{ code: string; amount: number } | null>(null);
  const [discountCodeMsg, setDiscountCodeMsg] = useState<string | null>(null);
  const [discountCodeChecking, setDiscountCodeChecking] = useState(false);

  // สินค้าที่มี variant_group เดียวกันจะรวมเป็นการ์ดเดียว กดแล้วเด้งป็อปอัพเลือกเบอร์/ตัวเลือก
  const [variantPopupGroup, setVariantPopupGroup] = useState<string | null>(null);

  // แลกแต้มสะสมเป็นของรางวัล
  const [showRedeemModal, setShowRedeemModal] = useState(false);
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [redeemMsg, setRedeemMsg] = useState<string | null>(null);

  const groupedItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = (p: Product) => !q || p.name.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q);

    const groupMap = new Map<string, Product[]>();
    for (const p of products) {
      const g = (p.variant_group ?? "").trim();
      if (!g) continue;
      if (!groupMap.has(g)) groupMap.set(g, []);
      groupMap.get(g)!.push(p);
    }
    for (const variants of groupMap.values()) {
      variants.sort((a, b) => (a.variant_label ?? "").localeCompare(b.variant_label ?? "", "th", { numeric: true }));
    }

    type Item = { type: "single"; product: Product } | { type: "group"; groupName: string; variants: Product[] };
    const items: Item[] = [];
    const seenGroups = new Set<string>();
    for (const p of products) {
      const g = (p.variant_group ?? "").trim();
      if (g) {
        if (seenGroups.has(g)) continue;
        seenGroups.add(g);
        const variants = groupMap.get(g)!;
        const groupMatch = g.toLowerCase().includes(q) || variants.some(matches);
        if (groupMatch) items.push({ type: "group", groupName: g, variants });
      } else if (matches(p)) {
        items.push({ type: "single", product: p });
      }
    }
    return items.slice(0, 30);
  }, [products, search]);

  const popupVariants = useMemo(() => {
    if (!variantPopupGroup) return [];
    return products
      .filter((p) => (p.variant_group ?? "").trim() === variantPopupGroup)
      .sort((a, b) => (a.variant_label ?? "").localeCompare(b.variant_label ?? "", "th", { numeric: true }));
  }, [products, variantPopupGroup]);

  // แผนที่บาร์โค้ดเพิ่มเติม (นอกเหนือจาก SKU) -> สินค้า สำหรับตอนยิงสแกน
  // บาร์โค้ดเดียวกันอาจผูกกับหลายสินค้าได้ (เช่น เสื้อนักเรียนหลายเบอร์ใช้บาร์โค้ดเดียวกันจากโรงงาน)
  // เลยเก็บเป็น array แทนสินค้าตัวเดียว
  const barcodeMap = useMemo(() => {
    const map = new Map<string, Product[]>();
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const row of barcodes) {
      const p = byId.get(row.product_id);
      if (!p) continue;
      const key = row.barcode.trim().toLowerCase();
      const list = map.get(key);
      if (list) list.push(p);
      else map.set(key, [p]);
    }
    return map;
  }, [products, barcodes]);

  const isWholesale = selectedCustomer?.customer_type === "wholesale";
  // ลำดับราคา (ต้องตรงกับ create_sale ฝั่งฐานข้อมูล): ขายส่ง > สมาชิก (เลือกลูกค้าแล้ว) > ราคาปกติ
  const isMember = !!selectedCustomer && !isWholesale;
  function effectivePrice(p: Product) {
    if (isWholesale && p.wholesale_price != null) return Number(p.wholesale_price);
    // ราคาแยกตามช่องทางแพลตฟอร์ม (ต้องตรงกับ create_sale)
    const cp = p.channel_prices?.[channel];
    if ((channel === "shopee" || channel === "tiktok" || channel === "lazada") && cp != null && cp !== "") return Number(cp);
    if (selectedCustomer && p.member_price != null) return Number(p.member_price);
    return Number(p.sell_price);
  }
  function expiryBadge(p: Product) {
    if (!p.expiry_date) return null;
    const d = Math.round((new Date(p.expiry_date + "T00:00:00").getTime() - new Date().setHours(0, 0, 0, 0)) / 86400000);
    if (d < 0) return { text: `หมดอายุแล้ว`, cls: "text-red-600" };
    if (d <= 30) return { text: `ใกล้หมดอายุ (${d} วัน)`, cls: "text-orange-600" };
    return null;
  }

  const promoMap = useMemo(() => new Map(promotions.map((pr) => [pr.product_id, pr])), [promotions]);
  function promoDiscountFor(p: Product, qty: number, unitPrice: number) {
    const promo = promoMap.get(p.id);
    if (!promo) return 0;
    const cycle = promo.buy_qty + promo.get_qty;
    if (qty < cycle) return 0;
    const cycles = Math.floor(qty / cycle);
    return cycles * promo.get_qty * unitPrice * (promo.get_discount_pct / 100);
  }

  const subtotal = cart.reduce((s, l) => s + effectivePrice(l.product) * l.qty, 0);
  const lineDiscountsTotal = cart.reduce(
    (s, l) => s + (Number(l.discount) || 0) + promoDiscountFor(l.product, l.qty, effectivePrice(l.product)),
    0
  );
  const preCodeTotal = Math.max(subtotal - lineDiscountsTotal - (Number(billDiscount) || 0), 0);
  const discountCodeAmount = appliedDiscount?.amount ?? 0;
  const total = Math.max(preCodeTotal - discountCodeAmount, 0);
  const { base: vatBase, vat } = splitVat(total);

  // ถ้าตะกร้าหรือส่วนลดท้ายบิลเปลี่ยนหลังจากใช้โค้ดไปแล้ว ให้ยกเลิกโค้ดเดิม บังคับให้ตรวจสอบใหม่
  useEffect(() => {
    if (appliedDiscount) {
      setAppliedDiscount(null);
      setDiscountCodeMsg("ตะกร้าเปลี่ยนแปลง กรุณากดตรวจสอบโค้ดอีกครั้ง");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtotal, lineDiscountsTotal, billDiscount]);

  async function handleApplyDiscountCode() {
    setDiscountCodeMsg(null);
    if (!discountCode.trim()) {
      setDiscountCodeMsg("กรุณากรอกโค้ดส่วนลด");
      return;
    }
    setDiscountCodeChecking(true);
    try {
      const { data, error } = await supabase.rpc("validate_discount_code", {
        p_shop_id: shopId,
        p_code: discountCode.trim(),
        p_order_amount: preCodeTotal,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      setAppliedDiscount({ code: row.code, amount: Number(row.discount_amount) });
    } catch (e: any) {
      setAppliedDiscount(null);
      setDiscountCodeMsg(e.message || "โค้ดไม่ถูกต้อง");
    } finally {
      setDiscountCodeChecking(false);
    }
  }

  function removeDiscountCode() {
    setAppliedDiscount(null);
    setDiscountCode("");
    setDiscountCodeMsg(null);
  }

  const payRowsSum = payRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const remaining = Math.round((total - payRowsSum) * 100) / 100;

  const cashChange =
    !splitMode && singleMethod === "cash" && cashReceived !== ""
      ? Math.round((Number(cashReceived) - total) * 100) / 100
      : null;

  function openCashKeypad() {
    setKeypadValue(cashReceived || "0");
    setShowCashKeypad(true);
  }
  function keypadPressDigit(d: string) {
    setKeypadValue((v) => {
      if (v === "0") return d;
      if (v.includes(".") && v.split(".")[1]?.length >= 2) return v;
      return v + d;
    });
  }
  function keypadPressDot() {
    setKeypadValue((v) => (v.includes(".") ? v : v + "."));
  }
  function keypadBackspace() {
    setKeypadValue((v) => (v.length <= 1 ? "0" : v.slice(0, -1)));
  }
  function keypadClear() {
    setKeypadValue("0");
  }
  function keypadAddAmount(n: number) {
    setKeypadValue((v) => {
      const current = Number(v) || 0;
      const next = Math.round((current + n) * 100) / 100;
      return String(next);
    });
  }
  function keypadSetFull() {
    setKeypadValue(total ? String(Math.round(total * 100) / 100) : "0");
  }
  function confirmKeypad() {
    setCashReceived(keypadValue);
    setShowCashKeypad(false);
  }

  // ให้พิมพ์ตัวเลขจากคีย์บอร์ดจริงได้ด้วย ไม่ใช่แค่กดปุ่มบนจอ
  useEffect(() => {
    if (!showCashKeypad) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key >= "0" && e.key <= "9") {
        e.preventDefault();
        keypadPressDigit(e.key);
      } else if (e.key === "." || e.key === ",") {
        e.preventDefault();
        keypadPressDot();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        keypadBackspace();
      } else if (e.key === "Enter") {
        e.preventDefault();
        confirmKeypad();
      } else if (e.key === "Escape") {
        e.preventDefault();
        setShowCashKeypad(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showCashKeypad, keypadValue]);

  const estimatedPlatformFee =
    channel !== "store" && Number(platformFeePct) > 0
      ? Math.round(total * (Number(platformFeePct) / 100) * 100) / 100
      : 0;

  useEffect(() => {
    const q = customerQuery.trim();
    if (q.length < 2) {
      setCustomerResults([]);
      return;
    }
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from("customers")
        .select("*")
        .or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
        .limit(8);
      setCustomerResults(data ?? []);
    }, 300);
    return () => clearTimeout(t);
  }, [customerQuery, supabase]);

  function addToCart(p: Product) {
    setCart((prev) => {
      const existing = prev.find((l) => l.product.id === p.id);
      if (existing) {
        return prev.map((l) => (l.product.id === p.id ? { ...l, qty: l.qty + 1 } : l));
      }
      return [...prev, { product: p, qty: 1, discount: 0 }];
    });
  }

  function updateQty(productId: string, qty: number) {
    if (qty <= 0) {
      setCart((prev) => prev.filter((l) => l.product.id !== productId));
      return;
    }
    setCart((prev) => prev.map((l) => (l.product.id === productId ? { ...l, qty } : l)));
  }

  // ขายยกหน่วยใหญ่ (เช่น ม้วน): เพิ่มจำนวนตามหน่วยนับหลัก และใส่ส่วนลดให้ได้ราคายกหน่วยใหญ่ (ถ้าตั้งราคาไว้ต่ำกว่าปลีก)
  function addAltUnit(productId: string) {
    setCart((prev) =>
      prev.map((l) => {
        if (l.product.id !== productId) return l;
        const f = Number(l.product.alt_unit_qty) || 0;
        if (!(f > 0)) return l;
        const retail = effectivePrice(l.product) * f;
        const alt = l.product.alt_sell_price != null ? Number(l.product.alt_sell_price) : null;
        const extraDiscount = alt != null ? Math.max(0, Math.round((retail - alt) * 100) / 100) : 0;
        return { ...l, qty: Math.round((l.qty + f) * 100) / 100, discount: (Number(l.discount) || 0) + extraDiscount };
      })
    );
  }

  function altUnitButton(l: { product: Product; qty: number }) {
    const f = Number(l.product.alt_unit_qty) || 0;
    if (!l.product.alt_unit || !(f > 0)) return null;
    const blocked = !l.product.no_stock_tracking && l.qty + f > Number(l.product.stock_qty);
    return (
      <button
        type="button"
        onClick={() => addAltUnit(l.product.id)}
        disabled={blocked}
        title={blocked ? "สต๊อกไม่พอสำหรับอีก 1 หน่วยใหญ่" : undefined}
        className="mt-1 rounded-lg border border-blue-300 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-40"
      >
        ＋1 {l.product.alt_unit} ({f} {l.product.unit}
        {l.product.alt_sell_price != null ? ` · ฿${Number(l.product.alt_sell_price).toLocaleString("th-TH")}` : ""})
      </button>
    );
  }

  function updateLineDiscount(productId: string, discount: number) {
    setCart((prev) => prev.map((l) => (l.product.id === productId ? { ...l, discount: Math.max(discount, 0) } : l)));
  }

  function removeLine(productId: string) {
    setCart((prev) => prev.filter((l) => l.product.id !== productId));
  }

  function selectCustomer(c: Customer) {
    setSelectedCustomer(c);
    setCustomerName(c.name);
    setCustomerQuery("");
    setCustomerResults([]);
  }

  function clearCustomer() {
    setSelectedCustomer(null);
    setCustomerName("");
  }

  async function handleRedeemReward(reward: LoyaltyReward) {
    if (!selectedCustomer) return;
    setRedeemBusy(true);
    setRedeemMsg(null);
    try {
      const { data, error } = await supabase.rpc("redeem_loyalty_reward", {
        p_customer_id: selectedCustomer.id,
        p_reward_id: reward.id,
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      setSelectedCustomer((c) => (c ? { ...c, points: Number(row.remaining_points) } : c));
      setRedeemMsg(`แลก "${reward.name}" สำเร็จ เหลือแต้ม ${Number(row.remaining_points).toLocaleString("th-TH")}`);
      router.refresh();
    } catch (err: any) {
      setRedeemMsg(err.message ?? "แลกแต้มไม่สำเร็จ");
    } finally {
      setRedeemBusy(false);
    }
  }

  function addPayRow() {
    setPayRows((prev) => [...prev, { method: "cash", amount: remaining > 0 ? String(remaining) : "" }]);
  }

  function removePayRow(idx: number) {
    setPayRows((prev) => prev.filter((_, i) => i !== idx));
  }

  function updatePayRow(idx: number, patch: Partial<PaymentRow>) {
    setPayRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  // Shared by the physical USB/Bluetooth scanner (which types into the search box and ends with
  // Enter) and the camera-based scanner below — both just need to resolve a code to a product.
  function tryAddByCode(rawCode: string) {
    const code = rawCode.trim().toLowerCase();
    if (!code) return;
    const skuMatch = products.find((p) => (p.sku ?? "").toLowerCase() === code);
    const bcMatches = barcodeMap.get(code) ?? [];

    // บาร์โค้ดเดียวกันผูกกับหลายเบอร์ในกลุ่มเดียวกัน (เช่น เสื้อนักเรียนที่โรงงานพิมพ์บาร์โค้ดเดียวทุกไซส์)
    // -> เด้งป๊อปอัพเลือกเบอร์แบบเดียวกับตอนกดการ์ดกลุ่มสินค้า แทนการเดาเพิ่มตัวใดตัวหนึ่งลงตะกร้าเอง
    if (!skuMatch && bcMatches.length > 1) {
      const group = (bcMatches[0].variant_group ?? "").trim();
      const sameGroup = group && bcMatches.every((p) => (p.variant_group ?? "").trim() === group);
      if (sameGroup) {
        setVariantPopupGroup(group);
        playScanSound("warn");
        setScanMsg(`บาร์โค้ดนี้มีหลายเบอร์ — กรุณาเลือกเบอร์`);
        window.setTimeout(() => setScanMsg(null), 2500);
        return;
      }
    }

    const exact = skuMatch ?? bcMatches[0];
    if (exact) {
      if (!exact.no_stock_tracking && exact.stock_qty <= 0) {
        playScanSound("error");
        setScanMsg(`"${exact.name}" สินค้าหมดสต๊อก`);
      } else {
        addToCart(exact);
        playScanSound("ok");
        setScanMsg(`เพิ่ม "${exact.name}" แล้ว`);
      }
    } else {
      playScanSound("error");
      setScanMsg(`ไม่พบสินค้ารหัส "${rawCode}"`);
    }
    window.setTimeout(() => setScanMsg(null), 2500);
  }

  // barcode scanners act as a keyboard: they type the code fast and end with Enter.
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    if (!search.trim()) return;
    tryAddByCode(search);
    setSearch("");
  }

  // เสียงยืนยันตอนสแกน (WebAudio — ไม่ต้องมีไฟล์เสียง): ติ๊ด = เพิ่มสำเร็จ, สองจังหวะต่ำ = ไม่พบ/หมด, สูง-ต่ำ = ต้องเลือกเบอร์
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [scanSound, setScanSound] = useState(true);
  useEffect(() => {
    try { if (localStorage.getItem("pos-scan-sound") === "off") setScanSound(false); } catch {}
  }, []);
  function toggleScanSound() {
    setScanSound((v) => {
      try { localStorage.setItem("pos-scan-sound", v ? "off" : "on"); } catch {}
      return !v;
    });
  }
  // ปลดล็อกเสียงตอนผู้ใช้กดเปิดกล้อง (เบราว์เซอร์มือถือไม่ให้เล่นเสียงถ้ายังไม่เคยแตะหน้าจอ)
  function unlockAudio() {
    try {
      const AC = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext | undefined;
      if (!AC) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AC();
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") ctx.resume();
      const b = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.connect(ctx.destination);
      src.start(0);
    } catch {}
  }
  function playScanSound(kind: "ok" | "error" | "warn") {
    try {
      if (!scanSound) return;
      const AC = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext | undefined;
      if (!AC) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AC();
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") ctx.resume();
      const tone = (freq: number, start: number, dur: number, type: OscillatorType = "square") => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = type;
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + start);
        g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + start + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + start);
        o.stop(ctx.currentTime + start + dur + 0.02);
      };
      if (kind === "ok") tone(1800, 0, 0.09);
      else if (kind === "warn") { tone(1200, 0, 0.08); tone(800, 0.1, 0.1); }
      else { tone(300, 0, 0.14, "sawtooth"); tone(300, 0.2, 0.14, "sawtooth"); }
      if (navigator.vibrate) navigator.vibrate(kind === "ok" ? 40 : [80, 60, 80]);
    } catch {}
  }

  // Camera-based barcode scanning for phones/tablets with no external scanner attached.
  const [showCameraScan, setShowCameraScan] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [scanFlash, setScanFlash] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const zxingReaderRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as any] });
      setTorchOn((v) => !v);
    } catch {}
  }

  useEffect(() => {
    if (!showCameraScan) return;
    let cancelled = false;
    let timer: number | null = null;
    setCameraError(null);
    setTorchOn(false);

    // ยืนยันซ้ำก่อนรับ: ต้องอ่านได้รหัสเดียวกัน 2 ครั้งติดกันภายใน ~0.8 วินาที ลดการอ่านผิด
    // (บาร์โค้ดเส้นๆ ที่ภาพเบลอ อาจถอดรหัสเพี้ยนเป็นเลขอื่นได้)
    const pending = { code: "", count: 0, at: 0 };
    const onDetected = (code: string) => {
      const now = Date.now();
      if (code === lastScanRef.current.code && now - lastScanRef.current.at < 2000) return; // ยังอยู่หน้ากล้อง
      if (pending.code === code && now - pending.at < 800) pending.count++;
      else { pending.code = code; pending.count = 1; }
      pending.at = now;
      if (pending.count < 2) return;
      pending.count = 0;
      lastScanRef.current = { code, at: now };
      setScanFlash(true);
      window.setTimeout(() => setScanFlash(false), 250);
      tryAddByCode(code);
    };

    (async () => {
      try {
        const constraints: MediaStreamConstraints = {
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            advanced: [{ focusMode: "continuous" } as any],
          },
          audio: false,
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const video = videoRef.current!;
        video.srcObject = stream;
        await video.play();
        const caps: any = stream.getVideoTracks()[0]?.getCapabilities?.() ?? {};
        setTorchSupported(!!caps.torch);

        // ตัวอ่านแบบเนทีฟของเบราว์เซอร์ (Chrome/Android) เร็วและแม่นกว่า — ไม่มีก็ใช้ ZXing แทน
        const BD = (window as any).BarcodeDetector;
        if (BD) {
          const formats = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
          const detector = new BD({ formats });
          timer = window.setInterval(async () => {
            if (cancelled || video.readyState < 2) return;
            try {
              const found = await detector.detect(video);
              if (found && found[0]?.rawValue) onDetected(found[0].rawValue);
            } catch {}
          }, 100);
        } else {
          const { BrowserMultiFormatReader } = await import("@zxing/browser");
          const { DecodeHintType, BarcodeFormat } = await import("@zxing/library");
          if (cancelled) return;
          const hints = new Map();
          hints.set(DecodeHintType.POSSIBLE_FORMATS, [
            BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
            BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF, BarcodeFormat.QR_CODE,
          ]);
          hints.set(DecodeHintType.TRY_HARDER, true);
          const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 60 });
          zxingReaderRef.current = reader;
          await reader.decodeFromVideoElement(video, (result) => {
            if (result) onDetected(result.getText());
          });
        }
      } catch (err: any) {
        if (!cancelled) setCameraError(err?.message ?? "เปิดกล้องไม่สำเร็จ กรุณาอนุญาตให้เว็บไซต์ใช้กล้อง");
      }
    })();
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      zxingReaderRef.current?.reset?.();
      zxingReaderRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [showCameraScan]);

  // QR พร้อมเพย์ - สร้างตอนเลือกวิธีชำระ "โอนเงิน"
  const [qrAmount, setQrAmount] = useState<number | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);
  const [qrConfirmed, setQrConfirmed] = useState(false);

  function playPaymentReceivedSound() {
    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioContextClass();
      const now = ctx.currentTime;
      const notes = [880, 1318.51]; // เสียงดิ้ง-ดิ้ง ไล่ระดับขึ้น คล้ายเสียงแจ้งเตือนเงินเข้า
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const start = now + i * 0.12;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.3, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.4);
      });
      window.setTimeout(() => ctx.close(), 800);
    } catch (err) {
      console.error("เล่นเสียงไม่สำเร็จ", err);
    }
  }

  function speakAmountReceived(amount: number) {
    try {
      if (!("speechSynthesis" in window)) return;
      const baht = Math.floor(amount);
      const satang = Math.round((amount - baht) * 100);
      const text = satang > 0 ? `ได้รับเงิน ${baht} บาท ${satang} สตางค์` : `ได้รับเงิน ${baht} บาท`;
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "th-TH";
      utter.rate = 1;
      const voices = window.speechSynthesis.getVoices();
      const thVoice = voices.find((v) => v.lang?.toLowerCase().startsWith("th"));
      if (thVoice) utter.voice = thVoice;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    } catch (err) {
      console.error("พูดจำนวนเงินไม่สำเร็จ", err);
    }
  }

  function handleConfirmPaymentReceived() {
    playPaymentReceivedSound();
    if (qrAmount !== null) {
      window.setTimeout(() => speakAmountReceived(qrAmount), 350);
    }
    setQrConfirmed(true);
    window.setTimeout(() => {
      setQrAmount(null);
      setQrConfirmed(false);
    }, 1500);
  }

  useEffect(() => {
    setQrConfirmed(false);
    if (qrAmount === null || !promptpayId) {
      setQrDataUrl(null);
      setQrError(null);
      return;
    }
    let cancelled = false;
    setQrLoading(true);
    setQrError(null);
    (async () => {
      try {
        const [{ default: generatePayload }, qrcodeModule] = await Promise.all([
          import("promptpay-qr"),
          import("qrcode"),
        ]);
        const QRCode: any = (qrcodeModule as any).default ?? qrcodeModule;
        const payload = generatePayload(promptpayId, { amount: qrAmount });
        const dataUrl = await QRCode.toDataURL(payload, { width: 300, margin: 1 });
        if (!cancelled) setQrDataUrl(dataUrl);
      } catch (err: any) {
        if (!cancelled) setQrError(err?.message ?? "สร้าง QR ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
      } finally {
        if (!cancelled) setQrLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [qrAmount, promptpayId]);

  async function handleCheckout() {
    if (cart.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const items = cart.map((l) => ({ product_id: l.product.id, qty: l.qty, discount: Number(l.discount) || 0 }));

      let payments: { method: PaymentMethod; amount: number }[];
      if (splitMode) {
        payments = payRows
          .filter((r) => (Number(r.amount) || 0) > 0)
          .map((r) => ({ method: r.method, amount: Number(r.amount) }));
        if (payments.length === 0) throw new Error("กรุณาระบุยอดชำระอย่างน้อย 1 ช่องทาง");
        if (Math.abs(payRowsSum - total) > 0.01) throw new Error(`ยอดชำระรวม (฿${payRowsSum.toFixed(2)}) ต้องเท่ากับยอดสุทธิ (฿${total.toFixed(2)})`);
      } else {
        payments = [{ method: singleMethod, amount: total }];
      }

      const hasCredit = payments.some((p) => p.method === "credit");
      if (hasCredit && !selectedCustomer) {
        throw new Error("การขายเชื่อต้องเลือกลูกค้าก่อน");
      }

      if (channel === "other" && !platformNameOther.trim()) {
        throw new Error("กรุณาระบุชื่อแพลตฟอร์ม");
      }

      const { data, error } = await supabase.rpc("create_sale", {
        p_items: items,
        p_payments: payments,
        p_bill_discount: Number(billDiscount) || 0,
        p_customer_id: selectedCustomer?.id ?? null,
        p_customer_name: customerName || null,
        p_customer_tax_id: showTaxFields ? customerTaxId || null : null,
        p_customer_address: showTaxFields ? customerAddress || null : null,
        p_show_customer_info: showCustomerInfo,
        p_channel: channel,
        p_platform_name: channel === "other" ? platformNameOther.trim() || null : null,
        p_platform_fee_pct: channel !== "store" && Number(platformFeePct) > 0 ? Number(platformFeePct) : null,
        p_note: note.trim() || null,
        p_discount_code: appliedDiscount?.code ?? null,
      });
      if (error) throw error;
      const saleId = data?.[0]?.sale_id;
      if (saleId && customerName2.trim()) {
        await supabase.rpc("set_sale_customer_name2", { p_sale_id: saleId, p_name: customerName2.trim() });
      }
      const isCashSale = !splitMode && singleMethod === "cash";
      const changeAmount = isCashSale
        ? Math.round(((Number(cashReceived) || total) - total) * 100) / 100
        : 0;
      setCart([]);
      setBillDiscount("0");
      setCustomerName("");
      setCustomerName2("");
      setSelectedCustomer(null);
      setCustomerTaxId("");
      setCustomerAddress("");
      setShowTaxFields(false);
      setSplitMode(false);
      setPayRows([{ method: "cash", amount: "" }]);
      setCashReceived("");
      setChannel("store");
      setPlatformNameOther("");
      setPlatformFeePct("");
      setNote("");
      setDiscountCode("");
      setAppliedDiscount(null);
      setDiscountCodeMsg(null);
      if (saleId) {
        if (isCashSale) {
          setChangeResult({ amount: changeAmount, saleId });
        } else {
          router.push(`/receipt/${saleId}`);
        }
      }
    } catch (err: any) {
      setError(err.message ?? "บันทึกการขายไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  const canCheckout = cart.length > 0 && (!splitMode || Math.abs(remaining) < 0.01);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
      <div className="lg:col-span-1">
        <h1 className="mb-4 text-2xl font-bold">บันทึกการขาย</h1>
        <div className="flex gap-2">
          <input
            autoFocus
            placeholder="ค้นหาสินค้าด้วยชื่อหรือรหัส หรือยิงบาร์โค้ด..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
          />
          <button
            type="button"
            onClick={() => { unlockAudio(); setShowCameraScan(true); }}
            className="flex-shrink-0 rounded-lg border border-brand px-3 py-2 text-sm font-medium text-brand hover:bg-brand/5"
            title="สแกนบาร์โค้ดด้วยกล้องมือถือ"
          >
            📷 สแกน
          </button>
        </div>
        <p className="mb-4 mt-1 text-xs text-gray-400">
          {scanMsg ?? "เชื่อมเครื่องสแกนบาร์โค้ด (USB/บลูทูธ) แล้วยิงรหัสสินค้าที่ช่องนี้ได้เลย หรือกด 📷 สแกน เพื่อใช้กล้องมือถือแทนได้"}
        </p>
        <div className="grid grid-cols-2 gap-3">
          {groupedItems.map((item) => {
            if (item.type === "single") {
              const p = item.product;
              const outOfStock = !p.no_stock_tracking && p.stock_qty <= 0;
              const badge = expiryBadge(p);
              const promo = promoMap.get(p.id);
              return (
                <button
                  key={p.id}
                  onClick={() => addToCart(p)}
                  disabled={outOfStock}
                  style={p.card_color ? { backgroundColor: `${p.card_color}22`, borderColor: p.card_color } : undefined}
                  className="rounded-xl border border-gray-200 bg-white p-3 text-left shadow-sm transition hover:border-brand hover:shadow disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <p className="text-sm font-semibold text-gray-800 line-clamp-2">{p.name}</p>
                  <p className="mt-1 text-xs text-gray-500">
                    {p.no_stock_tracking ? "พร้อมขายเสมอ" : `คงเหลือ ${p.stock_qty} ${p.unit}`}
                  </p>
                  {promo && <p className="mt-0.5 text-[10px] font-medium text-pink-600">🎁 {promotionBadgeText(promo)}</p>}
                  {badge && <p className={`mt-0.5 text-[10px] font-medium ${badge.cls}`}>⏰ {badge.text}</p>}
                  <p className="mt-1 font-bold text-brand">
                    ฿{effectivePrice(p).toLocaleString("th-TH")}
                    {isWholesale && p.wholesale_price != null && <span className="ml-1 text-[10px] font-normal text-sky-600">ราคาส่ง</span>}
                    {isMember && p.member_price != null && <span className="ml-1 text-[10px] font-normal text-emerald-600">ราคาสมาชิก</span>}
                  </p>
                </button>
              );
            }
            const { groupName, variants } = item;
            const prices = variants.map((v) => effectivePrice(v));
            const minPrice = Math.min(...prices);
            const maxPrice = Math.max(...prices);
            const totalStock = variants.reduce((s, v) => s + Number(v.stock_qty), 0);
            const anyAlwaysAvailable = variants.some((v) => v.no_stock_tracking);
            return (
              <button
                key={`group-${groupName}`}
                onClick={() => setVariantPopupGroup(groupName)}
                disabled={!anyAlwaysAvailable && totalStock <= 0}
                className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 text-left shadow-sm transition hover:border-brand hover:shadow disabled:cursor-not-allowed disabled:opacity-40"
              >
                <p className="text-sm font-semibold text-gray-800 line-clamp-2">{groupName}</p>
                <p className="mt-1 text-xs text-indigo-600">{variants.length} ตัวเลือก · คงเหลือรวม {totalStock}</p>
                <p className="mt-1 font-bold text-brand">
                  {minPrice === maxPrice
                    ? `฿${minPrice.toLocaleString("th-TH")}`
                    : `฿${minPrice.toLocaleString("th-TH")} - ${maxPrice.toLocaleString("th-TH")}`}
                </p>
              </button>
            );
          })}
          {groupedItems.length === 0 && <p className="col-span-full text-sm text-gray-400">ไม่พบสินค้า</p>}
        </div>
      </div>

      {variantPopupGroup && (
        <div
          onClick={() => setVariantPopupGroup(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-base font-bold text-gray-800">{variantPopupGroup}</h3>
              <button onClick={() => setVariantPopupGroup(null)} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>
            <p className="mb-3 text-xs text-gray-400">เลือกเบอร์/ตัวเลือกที่ต้องการเพิ่มลงตะกร้า</p>
            <div className="grid grid-cols-2 gap-2">
              {popupVariants.map((v) => {
                const badge = expiryBadge(v);
                const promo = promoMap.get(v.id);
                return (
                  <button
                    key={v.id}
                    disabled={!v.no_stock_tracking && v.stock_qty <= 0}
                    onClick={() => {
                      addToCart(v);
                      setVariantPopupGroup(null);
                    }}
                    className="rounded-xl border border-gray-200 bg-white p-3 text-left shadow-sm transition hover:border-brand hover:shadow disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <p className="text-sm font-semibold text-gray-800 line-clamp-2">{v.variant_label || v.name}</p>
                    <p className="mt-1 text-xs text-gray-500">
                      {v.no_stock_tracking ? "พร้อมขายเสมอ" : `คงเหลือ ${v.stock_qty} ${v.unit}`}
                    </p>
                    {promo && <p className="mt-0.5 text-[10px] font-medium text-pink-600">🎁 {promotionBadgeText(promo)}</p>}
                    {badge && <p className={`mt-0.5 text-[10px] font-medium ${badge.cls}`}>⏰ {badge.text}</p>}
                    <p className="mt-1 font-bold text-brand">฿{effectivePrice(v).toLocaleString("th-TH")}</p>
                  </button>
                );
              })}
              {popupVariants.length === 0 && <p className="col-span-full text-sm text-gray-400">ไม่พบตัวเลือกในกลุ่มนี้</p>}
            </div>
          </div>
        </div>
      )}

      {showRedeemModal && selectedCustomer && (
        <div
          onClick={() => setShowRedeemModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-base font-bold text-gray-800">🎁 แลกแต้มสะสม</h3>
              <button onClick={() => setShowRedeemModal(false)} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>
            <p className="mb-3 text-xs text-gray-400">
              {selectedCustomer.name} · แต้มคงเหลือ {selectedCustomer.points.toLocaleString("th-TH")}
            </p>
            {redeemMsg && <p className="mb-2 text-xs text-brand">{redeemMsg}</p>}
            <div className="max-h-96 space-y-2 overflow-y-auto">
              {loyaltyRewards.map((r) => {
                const outOfStock = r.stock_qty !== null && r.stock_qty <= 0;
                const notEnoughPoints = selectedCustomer.points < r.points_cost;
                return (
                  <div key={r.id} className="flex items-center gap-3 rounded-xl border p-2.5">
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100">
                      {r.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={r.image_url} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span className="text-xl text-gray-300">🎁</span>
                      )}
                    </div>
                    <div className="flex-1">
                      <p className="text-sm font-medium text-gray-800">{r.name}</p>
                      <p className="text-xs text-gray-500">
                        {r.points_cost.toLocaleString("th-TH")} แต้ม
                        {outOfStock && <span className="ml-1.5 text-orange-600">ของหมด</span>}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={redeemBusy || outOfStock || notEnoughPoints}
                      onClick={() => handleRedeemReward(r)}
                      className="whitespace-nowrap rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      แลก
                    </button>
                  </div>
                );
              })}
              {loyaltyRewards.length === 0 && <p className="text-sm text-gray-400">ยังไม่มีของรางวัล</p>}
            </div>
          </div>
        </div>
      )}

      <div className="rounded-2xl bg-white p-5 shadow-sm lg:sticky lg:top-6 lg:col-span-4 lg:self-start">
        <h2 className="mb-3 text-lg font-bold text-gray-800">🧾 ตะกร้าสินค้า</h2>
        {cart.length === 0 ? (
          <p className="text-sm text-gray-400">ยังไม่มีสินค้าในตะกร้า</p>
        ) : (
          <>
            {/* Mobile: one card per line — the 7-column table below is unusable on a narrow phone screen. */}
            <div className="max-h-[28rem] space-y-2 overflow-y-auto md:hidden">
              {cart.map((l) => {
                const unitPrice = effectivePrice(l.product);
                const promoDiscount = promoDiscountFor(l.product, l.qty, unitPrice);
                const lineTotal = Math.max(unitPrice * l.qty - (Number(l.discount) || 0) - promoDiscount, 0);
                return (
                  <div key={l.product.id} className="rounded-xl border border-gray-100 p-3">
                    <div className="mb-2 flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium text-gray-800">{l.product.name}</p>
                        <p className="text-xs text-gray-500">
                          ฿{unitPrice.toLocaleString("th-TH", { minimumFractionDigits: 2 })} / {l.product.unit || "หน่วย"}
                        </p>
                        {altUnitButton(l)}
                        {promoDiscount > 0 && (
                          <span className="mt-0.5 inline-block rounded-full bg-pink-50 px-1.5 py-0.5 text-[10px] font-normal text-pink-600">
                            🎁 -฿{promoDiscount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                          </span>
                        )}
                      </div>
                      <button
                        onClick={() => removeLine(l.product.id)}
                        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-base text-red-500 hover:bg-red-50"
                      >
                        ✕
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => updateQty(l.product.id, l.qty - 1)}
                          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded border border-gray-300 bg-white text-sm font-bold text-gray-600 hover:bg-gray-100"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          max={l.product.no_stock_tracking ? undefined : l.product.stock_qty}
                          value={l.qty}
                          onChange={(e) => updateQty(l.product.id, Number(e.target.value))}
                          className="w-14 rounded border px-1 py-1.5 text-center text-sm font-semibold"
                        />
                        <button
                          type="button"
                          onClick={() => updateQty(l.product.id, l.qty + 1)}
                          disabled={!l.product.no_stock_tracking && l.qty >= l.product.stock_qty}
                          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded border border-gray-300 bg-white text-sm font-bold text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          +
                        </button>
                      </div>
                      <input
                        type="number"
                        min={0}
                        value={l.discount || ""}
                        placeholder="ส่วนลด"
                        onChange={(e) => updateLineDiscount(l.product.id, Number(e.target.value))}
                        className="w-20 rounded border px-1.5 py-1.5 text-right text-sm"
                      />
                      <span className="font-semibold text-gray-800">
                        ฿{lineTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop/tablet: full table */}
            <div className="hidden max-h-[28rem] overflow-y-auto md:block lg:max-h-[36rem]">
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 bg-white">
                <tr className="border-b text-left text-xs text-gray-500">
                  <th className="py-2 pr-2">No.</th>
                  <th className="py-2 pr-2">รายการสินค้า</th>
                  <th className="py-2 pr-2 text-right">ราคา/หน่วย</th>
                  <th className="py-2 pr-2 text-center">จำนวน</th>
                  <th className="py-2 pr-2 text-right">ส่วนลด</th>
                  <th className="py-2 pr-2 text-right">ราคารวม</th>
                  <th className="py-2"></th>
                </tr>
              </thead>
              <tbody>
                {cart.map((l, idx) => {
                  const unitPrice = effectivePrice(l.product);
                  const promoDiscount = promoDiscountFor(l.product, l.qty, unitPrice);
                  const lineTotal = Math.max(unitPrice * l.qty - (Number(l.discount) || 0) - promoDiscount, 0);
                  return (
                    <tr key={l.product.id} className="border-b border-gray-100 last:border-0">
                      <td className="py-2 pr-2 align-middle text-gray-400">{idx + 1}</td>
                      <td className="py-2 pr-2 align-middle font-medium text-gray-800">
                        {l.product.name}
                        <div>{altUnitButton(l)}</div>
                        {promoDiscount > 0 && (
                          <span className="ml-1.5 rounded-full bg-pink-50 px-1.5 py-0.5 text-[10px] font-normal text-pink-600">
                            🎁 -฿{promoDiscount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-2 align-middle text-right text-gray-600">
                        {unitPrice.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                      </td>
                      <td className="py-2 pr-2 align-middle">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() => updateQty(l.product.id, l.qty - 1)}
                            className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded border border-gray-300 bg-white text-sm font-bold text-gray-600 hover:bg-gray-100"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            max={l.product.no_stock_tracking ? undefined : l.product.stock_qty}
                            value={l.qty}
                            onChange={(e) => updateQty(l.product.id, Number(e.target.value))}
                            className="w-14 rounded border px-1 py-1 text-center text-sm font-semibold"
                          />
                          <button
                            type="button"
                            onClick={() => updateQty(l.product.id, l.qty + 1)}
                            disabled={!l.product.no_stock_tracking && l.qty >= l.product.stock_qty}
                            className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded border border-gray-300 bg-white text-sm font-bold text-gray-600 hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            +
                          </button>
                        </div>
                      </td>
                      <td className="py-2 pr-2 align-middle text-right">
                        <input
                          type="number"
                          min={0}
                          value={l.discount || ""}
                          placeholder="0"
                          onChange={(e) => updateLineDiscount(l.product.id, Number(e.target.value))}
                          className="w-16 rounded border px-1.5 py-1 text-right text-sm"
                        />
                      </td>
                      <td className="py-2 pr-2 align-middle text-right font-semibold text-gray-800">
                        {lineTotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                      </td>
                      <td className="py-2 align-middle text-right">
                        <button
                          onClick={() => removeLine(l.product.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-full text-base text-red-500 hover:bg-red-50"
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </>
        )}

        <div className="mt-4 space-y-2 border-t pt-4 text-sm">
          {/* customer */}
          {!selectedCustomer ? (
            <div className="relative">
              <label className="mb-1 block text-xs text-gray-600">ลูกค้า (ค้นหาสมาชิก หรือพิมพ์ชื่อทั่วไป)</label>
              <input
                value={customerQuery || customerName}
                onChange={(e) => {
                  setCustomerQuery(e.target.value);
                  setCustomerName(e.target.value);
                }}
                placeholder="ชื่อหรือเบอร์โทรลูกค้า"
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
              />
              {customerResults.length > 0 && (
                <div className="absolute z-10 mt-1 w-full rounded-lg border bg-white shadow-lg">
                  {customerResults.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => selectCustomer(c)}
                      className="block w-full px-3 py-2 text-left text-xs hover:bg-gray-50"
                    >
                      {c.name} {c.phone ? `(${c.phone})` : ""} · แต้ม {c.points}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-lg bg-brand/5 px-3 py-2 text-xs">
              <div>
                <p className="font-semibold text-gray-800">
                  {selectedCustomer.name}
                  {isWholesale && <span className="ml-1.5 rounded-full bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-600">ลูกค้าส่ง</span>}
                </p>
                <p className="text-gray-500">แต้มสะสม {selectedCustomer.points} · เครดิตค้าง ฿{Number(selectedCustomer.credit_balance).toLocaleString("th-TH")}</p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <button onClick={clearCustomer} className="text-red-500">ยกเลิก</button>
                {loyaltyRewards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowRedeemModal(true);
                      setRedeemMsg(null);
                    }}
                    className="text-brand hover:underline"
                  >
                    🎁 แลกแต้ม
                  </button>
                )}
              </div>
            </div>
          )}
          <input
            value={customerName2}
            onChange={(e) => setCustomerName2(e.target.value)}
            placeholder="ชื่อลูกค้าบรรทัดที่ 2 (ไม่บังคับ · แสดงบนใบเสร็จ)"
            className="w-full rounded-lg border px-3 py-1.5 text-sm"
          />
          {isWholesale && (
            <p className="text-[11px] text-sky-600">ลูกค้าประเภทลูกค้าส่ง — ระบบใช้ราคาขายส่งอัตโนมัติสำหรับสินค้าที่ตั้งราคาส่งไว้</p>
          )}
          {isMember && (
            <p className="text-[11px] text-emerald-600">ลูกค้าสมาชิก — ระบบใช้ราคาสมาชิกอัตโนมัติสำหรับสินค้าที่ตั้งราคาสมาชิกไว้</p>
          )}

          <label className="flex items-center gap-2 text-xs text-gray-600">
            <input
              type="checkbox"
              checked={showCustomerInfo}
              onChange={(e) => setShowCustomerInfo(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-gray-300"
            />
            แสดงชื่อลูกค้าบนใบเสร็จ
          </label>
          {!showCustomerInfo && (
            <p className="text-[11px] text-gray-400">
              ถ้าปิด ใบเสร็จจะแสดงเส้นปะ ..... ให้ลูกค้ากรอกชื่อ-ที่อยู่เองแทน
            </p>
          )}

          <button
            type="button"
            onClick={() => setShowTaxFields((v) => !v)}
            className="text-xs text-brand hover:underline"
          >
            {showTaxFields ? "− ซ่อนข้อมูลใบกำกับภาษี" : "+ ออกใบกำกับภาษีเต็มรูป"}
          </button>
          {showTaxFields && (
            <div className="space-y-2 rounded-lg border border-dashed p-2">
              <input
                value={customerTaxId}
                onChange={(e) => setCustomerTaxId(e.target.value)}
                placeholder="เลขผู้เสียภาษี 13 หลัก"
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
              />
              <textarea
                value={customerAddress}
                onChange={(e) => setCustomerAddress(e.target.value)}
                placeholder="ที่อยู่ลูกค้า (สำหรับออกใบกำกับภาษี)"
                rows={2}
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-gray-600">ช่องทางการขาย</label>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value as SaleChannel)}
              className="w-full rounded-lg border px-3 py-1.5 text-sm"
            >
              {MANUAL_SALE_CHANNELS.map((c) => (
                <option key={c} value={c}>{SALE_CHANNEL_LABEL[c]}</option>
              ))}
            </select>
          </div>

          {channel !== "store" && (
            <div className="space-y-2 rounded-lg border border-dashed p-2">
              <p className="text-xs text-amber-600">
                บิลนี้จะถูกบันทึกเป็นสถานะ "รอรับเงิน" อัตโนมัติ จนกว่าจะกดยืนยันว่าได้รับเงินแล้วในหน้าประวัติการขาย
              </p>
              {channel === "other" && (
                <input
                  value={platformNameOther}
                  onChange={(e) => setPlatformNameOther(e.target.value)}
                  placeholder="ชื่อแพลตฟอร์ม (ระบุเอง)"
                  className="w-full rounded-lg border px-3 py-1.5 text-sm"
                />
              )}
              <div>
                <label className="mb-1 block text-xs text-gray-600">ค่าธรรมเนียมแพลตฟอร์ม (% ถ้ามี)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={platformFeePct}
                  onChange={(e) => setPlatformFeePct(e.target.value)}
                  placeholder="เช่น 5"
                  className="w-full rounded-lg border px-3 py-1.5 text-sm"
                />
              </div>
              {estimatedPlatformFee > 0 && (
                <p className="text-xs text-gray-400">
                  ยอดบิลยังเป็นราคาจริง — ค่าธรรมเนียมจะถูกคำนวณและบันทึกเป็นรายจ่ายหลังบ้านให้อัตโนมัติ
                </p>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-gray-600">ส่วนลดท้ายบิล (บาท)</label>
            <input type="number" min={0} value={billDiscount} onChange={(e) => setBillDiscount(e.target.value)} className="w-full rounded-lg border px-3 py-1.5 text-sm" />
          </div>

          <div>
            <label className="mb-1 block text-xs text-gray-600">โค้ดส่วนลด (ถ้ามี)</label>
            {appliedDiscount ? (
              <div className="flex items-center justify-between rounded-lg bg-green-50 px-3 py-2 text-xs text-green-700">
                <span>
                  ใช้โค้ด <span className="font-mono font-semibold">{appliedDiscount.code}</span> — ลด ฿
                  {appliedDiscount.amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
                </span>
                <button type="button" onClick={removeDiscountCode} className="font-medium text-red-500">ยกเลิก</button>
              </div>
            ) : (
              <div className="flex gap-2">
                <input
                  value={discountCode}
                  onChange={(e) => setDiscountCode(e.target.value)}
                  placeholder="กรอกโค้ดส่วนลด"
                  className="flex-1 rounded-lg border px-3 py-1.5 text-sm uppercase"
                />
                <button
                  type="button"
                  onClick={handleApplyDiscountCode}
                  disabled={discountCodeChecking}
                  className="rounded-lg border border-brand px-3 py-1.5 text-xs font-medium text-brand hover:bg-brand/5 disabled:opacity-50"
                >
                  {discountCodeChecking ? "กำลังตรวจสอบ..." : "ใช้โค้ด"}
                </button>
              </div>
            )}
            {discountCodeMsg && <p className="mt-1 text-xs text-red-600">{discountCodeMsg}</p>}
          </div>

          <div>
            <label className="mb-1 block text-xs text-gray-600">หมายเหตุ (เก็บภายในเท่านั้น ไม่แสดงบนใบเสร็จ)</label>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="เช่น ลูกค้าขอเปลี่ยนสี, นัดมารับของพรุ่งนี้..."
              rows={2}
              className="w-full rounded-lg border px-3 py-1.5 text-sm"
            />
          </div>

          {/* payment */}
          <div className="flex items-center justify-between">
            <label className="text-xs text-gray-600">วิธีชำระเงิน</label>
            <button
              type="button"
              onClick={() => {
                setSplitMode((v) => !v);
                setPayRows([{ method: "cash", amount: total ? String(total) : "" }]);
              }}
              className="text-xs text-brand hover:underline"
            >
              {splitMode ? "ชำระวิธีเดียว" : "แบ่งชำระหลายช่องทาง"}
            </button>
          </div>

          {!splitMode ? (
            <>
              <select
                value={singleMethod}
                onChange={(e) => {
                  setSingleMethod(e.target.value as PaymentMethod);
                  setCashReceived("");
                }}
                className="w-full rounded-lg border px-3 py-1.5 text-sm"
              >
                <option value="cash">เงินสด</option>
                <option value="transfer">โอนเงิน</option>
                <option value="card">บัตร</option>
                <option value="credit" disabled={!selectedCustomer}>ขายเชื่อ {!selectedCustomer ? "(ต้องเลือกลูกค้าก่อน)" : ""}</option>
              </select>

              {singleMethod === "transfer" && promptpayId && (
                <button
                  type="button"
                  onClick={() => setQrAmount(total)}
                  className="w-full rounded-lg border border-brand px-3 py-2 text-sm font-medium text-brand hover:bg-brand/5"
                >
                  📱 แสดง QR พร้อมเพย์ (฿{total.toLocaleString("th-TH", { minimumFractionDigits: 2 })})
                </button>
              )}

              {singleMethod === "cash" && (
                <div className="space-y-1 rounded-lg border border-dashed p-2">
                  <label className="mb-1 block text-xs text-gray-600">รับเงินมา (บาท)</label>
                  <button
                    type="button"
                    onClick={openCashKeypad}
                    className="flex w-full items-center justify-between rounded-lg border bg-gray-50 px-3 py-2 text-left text-lg font-semibold text-gray-900 hover:border-brand hover:bg-white"
                  >
                    <span>
                      {cashReceived !== ""
                        ? `฿${Number(cashReceived).toLocaleString("th-TH", { minimumFractionDigits: 2 })}`
                        : "แตะเพื่อกรอกเงินรับ"}
                    </span>
                    <span className="text-base">🔢</span>
                  </button>
                  {cashReceived !== "" && cashChange !== null && (
                    <p className={`text-sm font-semibold ${cashChange < 0 ? "text-red-600" : "text-green-700"}`}>
                      {cashChange >= 0
                        ? `เงินทอน ฿${cashChange.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`
                        : `รับเงินไม่พอ ขาดอีก ฿${Math.abs(cashChange).toLocaleString("th-TH", { minimumFractionDigits: 2 })}`}
                    </p>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-2">
              {payRows.map((row, idx) => {
                const rowChange =
                  row.method === "cash" && row.received && Number(row.amount) > 0
                    ? Math.round((Number(row.received) - Number(row.amount)) * 100) / 100
                    : null;
                return (
                  <div key={idx} className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <select
                        value={row.method}
                        onChange={(e) => updatePayRow(idx, { method: e.target.value as PaymentMethod, received: "" })}
                        className="rounded-lg border px-2 py-1.5 text-xs"
                      >
                        <option value="cash">เงินสด</option>
                        <option value="transfer">โอนเงิน</option>
                        <option value="card">บัตร</option>
                        <option value="credit" disabled={!selectedCustomer}>เชื่อ</option>
                      </select>
                      <input
                        type="number"
                        min={0}
                        value={row.amount}
                        onChange={(e) => updatePayRow(idx, { amount: e.target.value })}
                        placeholder="0.00"
                        className="w-20 flex-1 rounded-lg border px-2 py-1.5 text-xs"
                      />
                      {payRows.length > 1 && (
                        <button onClick={() => removePayRow(idx)} className="text-red-500">✕</button>
                      )}
                    </div>
                    {row.method === "cash" && (
                      <div className="flex items-center gap-1.5 pl-0.5">
                        <span className="text-[11px] text-gray-400">รับเงินมา</span>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={row.received ?? ""}
                          onChange={(e) => updatePayRow(idx, { received: e.target.value })}
                          placeholder="0.00"
                          className="w-20 rounded border px-1.5 py-0.5 text-xs"
                        />
                        {rowChange !== null && (
                          <span className={`text-[11px] font-medium ${rowChange < 0 ? "text-red-600" : "text-green-700"}`}>
                            {rowChange >= 0 ? `ทอน ฿${rowChange.toFixed(2)}` : `ขาด ฿${Math.abs(rowChange).toFixed(2)}`}
                          </span>
                        )}
                      </div>
                    )}
                    {row.method === "transfer" && promptpayId && (
                      <button
                        type="button"
                        onClick={() => setQrAmount(Number(row.amount) || 0)}
                        disabled={!(Number(row.amount) > 0)}
                        className="ml-0.5 rounded-lg border border-brand px-2 py-1 text-[11px] font-medium text-brand hover:bg-brand/5 disabled:opacity-40"
                      >
                        📱 แสดง QR (฿{(Number(row.amount) || 0).toLocaleString("th-TH", { minimumFractionDigits: 2 })})
                      </button>
                    )}
                  </div>
                );
              })}
              <button type="button" onClick={addPayRow} className="text-xs text-brand hover:underline">+ เพิ่มช่องทางชำระ</button>
              <p className={`text-xs ${Math.abs(remaining) < 0.01 ? "text-green-600" : "text-red-600"}`}>
                {Math.abs(remaining) < 0.01 ? "ยอดชำระครบแล้ว" : remaining > 0 ? `ขาดอีก ฿${remaining.toFixed(2)}` : `เกิน ฿${Math.abs(remaining).toFixed(2)}`}
              </p>
            </div>
          )}

          <div className="flex justify-between pt-2 text-gray-600">
            <span>ยอดรวม</span>
            <span>฿{subtotal.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
          </div>
          {(lineDiscountsTotal > 0 || Number(billDiscount) > 0) && (
            <div className="flex justify-between text-gray-600">
              <span>ส่วนลดรวม</span>
              <span>-฿{(lineDiscountsTotal + (Number(billDiscount) || 0)).toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
            </div>
          )}
          {discountCodeAmount > 0 && (
            <div className="flex justify-between text-green-600">
              <span>โค้ดส่วนลด ({appliedDiscount?.code})</span>
              <span>-฿{discountCodeAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
            </div>
          )}
          <div className="flex justify-between text-lg font-bold text-gray-900">
            <span>สุทธิ</span>
            <span>฿{total.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span>
          </div>
          {showVatOnReceipt && (
            <div className="flex justify-between text-xs text-gray-400">
              <span>ในนี้เป็น VAT 7% (รวมในราคาแล้ว)</span>
              <span>฿{vat.toLocaleString("th-TH", { minimumFractionDigits: 2 })} (ก่อน VAT ฿{vatBase.toLocaleString("th-TH", { minimumFractionDigits: 2 })})</span>
            </div>
          )}

          {error && <p className="text-sm text-red-600">{error}</p>}

          <button
            onClick={handleCheckout}
            disabled={busy || !canCheckout}
            className="mt-2 w-full rounded-lg bg-brand py-2.5 font-semibold text-white hover:bg-brand-dark disabled:opacity-50"
          >
            {busy ? "กำลังบันทึก..." : "✅ ยืนยันการขาย"}
          </button>
        </div>
      </div>

      {showCameraScan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b p-3">
              <span className="text-sm font-semibold text-gray-700">📷 สแกนบาร์โค้ดด้วยกล้อง</span>
              <button
                type="button"
                onClick={() => setShowCameraScan(false)}
                className="text-gray-400 hover:text-gray-600"
              >
                ✕
              </button>
            </div>
            <div className="relative bg-black">
              <video ref={videoRef} className="aspect-square w-full object-cover" muted playsInline />
              <div className={`pointer-events-none absolute inset-6 rounded-xl border-2 transition-colors ${scanFlash ? "border-emerald-400 bg-emerald-400/20" : "border-white/70"}`} />
              <div className="absolute right-2 top-2 flex gap-2">
                <button type="button" onClick={toggleScanSound} className="rounded-full bg-black/50 px-2.5 py-1 text-sm text-white" title="เสียงสแกน">
                  {scanSound ? "🔊" : "🔇"}
                </button>
                {torchSupported && (
                  <button type="button" onClick={toggleTorch} className={`rounded-full px-2.5 py-1 text-sm text-white ${torchOn ? "bg-amber-500" : "bg-black/50"}`} title="ไฟฉาย">
                    🔦
                  </button>
                )}
              </div>
            </div>
            <div className="space-y-1 p-3 text-center">
              {cameraError ? (
                <p className="text-xs text-red-600">{cameraError}</p>
              ) : (
                <p className="text-xs text-gray-400">เล็งกล้องไปที่บาร์โค้ดสินค้า ระบบจะเพิ่มลงตะกร้าให้อัตโนมัติ</p>
              )}
              {scanMsg && <p className="text-sm font-medium text-brand">{scanMsg}</p>}
              <button
                type="button"
                onClick={() => setShowCameraScan(false)}
                className="mt-2 w-full rounded-lg border py-2 text-sm font-medium text-gray-600 hover:bg-gray-50"
              >
                ปิดกล้อง
              </button>
            </div>
          </div>
        </div>
      )}

      {qrAmount !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setQrAmount(null)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-white p-5 text-center shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-gray-700">📱 QR พร้อมเพย์</span>
              <button type="button" onClick={() => setQrAmount(null)} className="text-gray-400 hover:text-gray-600">
                ✕
              </button>
            </div>
            <p className="mb-3 text-2xl font-bold text-gray-900">
              ฿{qrAmount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
            </p>
            {qrConfirmed ? (
              <div className="flex flex-col items-center justify-center py-10">
                <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-green-100 text-3xl text-green-600">
                  ✓
                </div>
                <p className="text-sm font-semibold text-green-700">ยืนยันรับเงินแล้ว</p>
              </div>
            ) : (
              <>
                {qrLoading && <p className="py-16 text-sm text-gray-400">กำลังสร้าง QR...</p>}
                {qrError && <p className="text-sm text-red-600">{qrError}</p>}
                {qrDataUrl && !qrLoading && !qrError && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={qrDataUrl} alt="QR พร้อมเพย์" className="mx-auto h-64 w-64 rounded-lg border" />
                )}
                <p className="mt-3 text-xs text-gray-400">ให้ลูกค้าสแกนด้วยแอปธนาคารเพื่อโอนยอดนี้โดยตรง</p>
                {qrDataUrl && !qrLoading && !qrError && (
                  <button
                    type="button"
                    onClick={handleConfirmPaymentReceived}
                    className="mt-3 w-full rounded-lg bg-brand py-2.5 text-sm font-semibold text-white hover:bg-brand-dark"
                  >
                    ✅ ยืนยันได้รับเงินแล้ว
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {showCashKeypad && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-white p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-gray-700">💵 รับเงินสด</span>
              <button type="button" onClick={() => setShowCashKeypad(false)} className="text-gray-400 hover:text-gray-600">
                ✕
              </button>
            </div>
            <div className="mb-3 rounded-lg bg-gray-50 px-3 py-3 text-right text-3xl font-bold text-gray-900">
              ฿{Number(keypadValue || 0).toLocaleString("th-TH", { minimumFractionDigits: keypadValue.includes(".") ? 2 : 0 })}
            </div>
            <div className="mb-2 grid grid-cols-3 gap-2 text-sm">
              <button type="button" onClick={() => keypadAddAmount(100)} className="rounded-lg bg-blue-50 py-2 font-semibold text-brand hover:bg-blue-100">+100</button>
              <button type="button" onClick={() => keypadAddAmount(500)} className="rounded-lg bg-blue-50 py-2 font-semibold text-brand hover:bg-blue-100">+500</button>
              <button type="button" onClick={() => keypadAddAmount(1000)} className="rounded-lg bg-blue-50 py-2 font-semibold text-brand hover:bg-blue-100">+1,000</button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {["7", "8", "9", "4", "5", "6", "1", "2", "3"].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => keypadPressDigit(d)}
                  className="rounded-lg border py-3 text-lg font-medium hover:bg-gray-50"
                >
                  {d}
                </button>
              ))}
              <button type="button" onClick={keypadPressDot} className="rounded-lg border py-3 text-lg font-medium hover:bg-gray-50">.</button>
              <button type="button" onClick={() => keypadPressDigit("0")} className="rounded-lg border py-3 text-lg font-medium hover:bg-gray-50">0</button>
              <button type="button" onClick={keypadBackspace} className="rounded-lg border py-3 text-lg font-medium hover:bg-gray-50">⌫</button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button type="button" onClick={keypadClear} className="rounded-lg border py-2 text-sm font-medium text-gray-600 hover:bg-gray-50">ล้าง</button>
              <button type="button" onClick={keypadSetFull} className="rounded-lg border py-2 text-sm font-medium text-gray-600 hover:bg-gray-50">เต็ม (พอดีบิล)</button>
            </div>
            <button
              type="button"
              onClick={confirmKeypad}
              className="mt-3 w-full rounded-lg bg-brand py-2.5 font-semibold text-white hover:bg-brand-dark"
            >
              ตกลง
            </button>
          </div>
        </div>
      )}

      {changeResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-white p-6 text-center shadow-xl">
            <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-green-100 text-2xl text-green-600">
              ✓
            </div>
            <p className="text-sm text-gray-500">ทอน</p>
            <p className="mb-5 text-4xl font-bold text-gray-900">
              ฿{changeResult.amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  const id = changeResult.saleId;
                  setChangeResult(null);
                  router.push(`/receipt/${id}`);
                }}
                className="w-full rounded-lg bg-brand py-2.5 font-semibold text-white hover:bg-brand-dark"
              >
                🧾 ดูใบเสร็จ
              </button>
              <button
                type="button"
                onClick={() => setChangeResult(null)}
                className="w-full rounded-lg border py-2.5 font-semibold text-gray-600 hover:bg-gray-50"
              >
                ขายต่อ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
