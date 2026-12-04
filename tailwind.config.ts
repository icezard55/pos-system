import type { Config } from "tailwindcss";
import colors from "tailwindcss/colors";
import defaultTheme from "tailwindcss/defaultTheme";
const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-thai)", ...defaultTheme.fontFamily.sans],
      },
      // เงาแบบมินิมอล: เส้นขอบบางๆ + เงาจางๆ ให้การ์ดดูสะอาดตา
      boxShadow: {
        sm: "0 1px 2px 0 rgb(24 24 27 / 0.04), 0 0 0 1px rgb(24 24 27 / 0.06)",
        DEFAULT: "0 1px 3px 0 rgb(24 24 27 / 0.06), 0 0 0 1px rgb(24 24 27 / 0.06)",
        md: "0 4px 12px -2px rgb(24 24 27 / 0.08), 0 0 0 1px rgb(24 24 27 / 0.06)",
        lg: "0 12px 32px -8px rgb(24 24 27 / 0.16), 0 0 0 1px rgb(24 24 27 / 0.06)",
      },
      borderRadius: {
        sf: "var(--sf-radius)",
        "sf-btn": "var(--sf-btn-radius)",
      },
      backgroundImage: {
        "sf-hero": "linear-gradient(135deg, rgb(var(--sf-hero-from)), rgb(var(--sf-hero-to)))",
      },
      colors: {
        // โทนกลางสะอาดตา (zinc) แทน gray เดิม + สีหลัก indigo
        gray: colors.zinc,
        brand: { DEFAULT: "#4f46e5", dark: "#4338ca", soft: "#eef2ff" },
        // สีธีมหน้าร้านค้าออนไลน์ (กำหนดค่าจริงผ่าน CSS variables ใน src/lib/storefrontThemes.ts)
        sf: {
          primary: "rgb(var(--sf-primary) / <alpha-value>)",
          "primary-dark": "rgb(var(--sf-primary-dark) / <alpha-value>)",
          "on-primary": "rgb(var(--sf-on-primary) / <alpha-value>)",
          accent: "rgb(var(--sf-accent) / <alpha-value>)",
          price: "rgb(var(--sf-price) / <alpha-value>)",
          bg: "rgb(var(--sf-bg) / <alpha-value>)",
          surface: "rgb(var(--sf-surface) / <alpha-value>)",
          ink: "rgb(var(--sf-ink) / <alpha-value>)",
          muted: "rgb(var(--sf-muted) / <alpha-value>)",
          line: "rgb(var(--sf-line) / <alpha-value>)",
          soft: "rgb(var(--sf-soft) / <alpha-value>)",
          "hero-ink": "rgb(var(--sf-hero-ink) / <alpha-value>)",
        },
      },
    },
  },
  plugins: [],
};
export default config;
