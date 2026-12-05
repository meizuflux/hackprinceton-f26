import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// `/api` is proxied to the FastAPI backend (`make backend-serve`) in dev and preview.
const backend = process.env.MAPLETRACE_API_URL ?? "http://127.0.0.1:8000";
const apiProxy = {
  "/api": {
    target: backend,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ""),
  },
};
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    {
      name: "mapletrace-share-metadata",
      transformIndexHtml() {
        const value = loadEnv(mode, process.cwd()).VITE_SITE_ORIGIN?.trim();
        if (!value) return [];
        const origin = new URL(value).origin;
        const image = new URL("/og.png", origin).href;
        return [
          { tag: "meta", attrs: { property: "og:url", content: origin + "/" } },
          { tag: "meta", attrs: { property: "og:image", content: image } },
          { tag: "meta", attrs: { name: "twitter:image", content: image } },
        ];
      },
    },
  ],
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("@xyflow")) {
              return "xyflow";
            }
            if (id.includes("lucide-react")) {
              return "icons";
            }
            if (id.includes("@tanstack")) {
              return "tanstack";
            }
            return "vendor";
          }
        },
      },
    },
  },
}));
