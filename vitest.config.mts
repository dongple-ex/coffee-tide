import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
  },
  resolve: {
    alias: {
      "server-only": fileURLToPath(import.meta.resolve("next/dist/compiled/server-only/empty.js")),
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
