import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  root: __dirname,
  base: "/",
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, "../dist/studio-ui"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5179,
    proxy: {
      "/api": "http://127.0.0.1:3800",
      "/ws": {
        target: "ws://127.0.0.1:3800",
        ws: true,
      },
    },
  },
});
