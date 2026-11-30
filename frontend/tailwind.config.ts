import type { Config } from "tailwindcss";

// Design tokens taken from the reference screenshot (dark calendar UI):
// - near-black layers that differ only slightly, separated by hairline borders instead of shadows
// - one warm off-white for text and the "active" pill (no pure #fff, it glares on black)
// - muted event colours (blue, green, red, indigo) used as soft tints, never as big fills
// - soft corners: 12px on controls, 20-24px on cards, full pills for tabs and buttons
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: {
          950: "#09090b", // page background
          900: "#101013", // panels (sidebar, table container)
          850: "#16161a", // cards, rows on hover
          800: "#1d1d22", // inputs, raised controls
          700: "#28282f", // hairline borders
          600: "#35353d", // stronger borders, focus outline base
          500: "#56565f", // placeholder text, disabled
          400: "#8b8b95", // secondary text
          300: "#b5b5bd", // body text on dark surfaces
          200: "#d8d8dc",
          100: "#eeeeea", // primary text and the white "active" pill (slightly warm)
        },
        tone: {
          blue: "#4a7dfa", // scheduled
          green: "#34b46e", // sent
          red: "#dc4c40", // failed
          indigo: "#5547d8", // highlights
          amber: "#e2a33b", // processing
        },
      },
      fontFamily: {
        sans: ['"Manrope Variable"', "ui-sans-serif", "system-ui", "sans-serif"],
        hand: ['"Caveat"', "cursive"], // the handwritten wordmark only
      },
      fontSize: {
        "2xs": ["11px", { lineHeight: "14px" }],
        xs: ["12px", { lineHeight: "16px" }],
        sm: ["13px", { lineHeight: "18px" }],
        base: ["14px", { lineHeight: "20px" }],
        md: ["15px", { lineHeight: "22px" }],
        lg: ["17px", { lineHeight: "24px" }],
        xl: ["20px", { lineHeight: "28px" }],
        "2xl": ["26px", { lineHeight: "32px", letterSpacing: "-0.01em" }], // page titles ("September 2025")
        "3xl": ["32px", { lineHeight: "38px", letterSpacing: "-0.015em" }],
      },
      borderRadius: {
        md: "10px",
        lg: "12px", // inputs, small cards
        xl: "16px",
        "2xl": "20px", // cards, table container
        "3xl": "24px", // modals, large panels
      },
      boxShadow: {
        // a 1px top highlight makes dark cards read as "lifted" without a glow
        card: "inset 0 1px 0 0 rgb(255 255 255 / 0.04)",
        pop: "0 24px 48px -16px rgb(0 0 0 / 0.7), inset 0 1px 0 0 rgb(255 255 255 / 0.05)",
      },
      keyframes: {
        "toast-in": { from: { opacity: "0", transform: "translateY(8px)" }, to: { opacity: "1", transform: "translateY(0)" } },
        "modal-in": { from: { opacity: "0", transform: "translateY(6px) scale(0.985)" }, to: { opacity: "1", transform: "none" } },
      },
      animation: {
        "toast-in": "toast-in 180ms ease-out",
        "modal-in": "modal-in 160ms ease-out",
      },
    },
  },
} satisfies Config;
