import { defineConfig } from "vitest/config";

// Pure functions only: no database and no running API needed
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
  },
});
