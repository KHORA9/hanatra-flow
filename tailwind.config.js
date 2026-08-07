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
        brass: {
          50: "#fdf6e3",
          100: "#f7e3b5",
          200: "#f0c465",
          300: "#e8b95c",
          400: "#d9a94e",
          500: "#b8863b",
          600: "#8a6a2f",
          700: "#5c4520",
        },
        graphite: {
          50: "#ece9e2",
          100: "#9a958c",
          200: "#5c5760",
          300: "#1e1e2b",
          400: "#171722",
          500: "#101018",
          600: "#0b0b10",
        },
      },
      boxShadow: {
        brass: "0 0 24px rgba(217,169,78,0.14)",
        panel: "0 8px 40px rgba(0,0,0,0.55)",
      },
    },
  },
  plugins: [],
};
