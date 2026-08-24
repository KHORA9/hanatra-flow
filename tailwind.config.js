/** @type {import(''tailwindcss'').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Outfit", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "Fira Code", "monospace"],
        display: ["Syne", "system-ui", "sans-serif"],
      },
      colors: {
        peach: {
          50: "#fff3ea",
          100: "#ffe2ce",
          200: "#ffc49b",
          300: "#ffb183",
          400: "#ff9e6d",
          500: "#f2814e",
          600: "#c75a33",
          700: "#8a3620",
        },
        burgundy: {
          200: "#6e1836",
          300: "#5a142c",
          400: "#4a0e24",
          500: "#38091c",
          600: "#2a0615",
          700: "#1c040f",
        },
        lavender: {
          100: "#e4dcf5",
          200: "#c7b8e8",
          300: "#a894be",
          400: "#8e7bb8",
          500: "#7e6a99",
          600: "#5e4e75",
        },
        alive: {
          DEFAULT: "#53e0ea",
          deep: "#1fa6b2",
        },
        plum: {
          50: "#f7f0ea",
          100: "#a894be",
          200: "#7e6a99",
          300: "#230d1f",
          400: "#1a0918",
          500: "#120512",
          600: "#0b030e",
        },
      },
      boxShadow: {
        warm: "0 0 24px rgba(255,158,109,0.14)",
        panel: "0 8px 40px rgba(0,0,0,0.55)",
      },
    },
  },
  plugins: [],
};
