import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/health": {
        target: "http://127.0.0.1:19520",
        changeOrigin: false,
      },
      "/api": {
        target: "http://127.0.0.1:19520",
        changeOrigin: false,
      },
      "/ws": {
        target: "ws://127.0.0.1:19520",
        ws: true,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "../internal/server/webdist",
    emptyOutDir: false,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
