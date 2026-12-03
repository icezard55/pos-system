// ราคาและเงื่อนไขของระบบ POSKENG (แก้ที่เดียว ใช้ทั้งหน้าตั้งค่า หน้าหมดอายุ และหน้าเจ้าของระบบ)
export const TRIAL_MONTHS = 3;
export const PRICE_MONTHLY = 99;
export const PRICE_YEARLY = 999;
export const YEARLY_SAVING = PRICE_MONTHLY * 12 - PRICE_YEARLY; // ประหยัดเมื่อจ่ายรายปี
// ข้อความช่องทางชำระเงิน/ติดต่อ (ตั้งใน Railway: NEXT_PUBLIC_BILLING_CONTACT) เช่น "โอน PromptPay 08x-xxx-xxxx แล้วแจ้งสลิปทาง LINE @poskeng"
export const BILLING_CONTACT = process.env.NEXT_PUBLIC_BILLING_CONTACT ?? "";
