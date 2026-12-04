import type { Metadata } from "next";
import { IBM_Plex_Sans_Thai } from "next/font/google";
import "./globals.css";

const thaiFont = IBM_Plex_Sans_Thai({
  subsets: ["thai", "latin"],
  weight: ["300", "400", "500", "600", "700"],
  display: "swap",
  variable: "--font-thai",
});
import RegisterSW from "./RegisterSW";

export const metadata: Metadata = {
  title: "ระบบขายหน้าร้าน & สต๊อกสินค้า",
  description: "POS + Inventory Management",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon-192.png",
    apple: "/icon-192.png",
  },
};

export const viewport = {
  themeColor: "#4f46e5",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th" className={thaiFont.variable}>
      <body className="min-h-screen font-sans text-gray-900 antialiased">
        <RegisterSW />
        {children}
      </body>
    </html>
  );
}
