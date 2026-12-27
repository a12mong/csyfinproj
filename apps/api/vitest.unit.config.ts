import { defineConfig } from "vitest/config";

// Pure functions only: no database and no running API needed
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.ts"],
    // The API refuses to load without one
    env: { JWT_SECRET: "for-unit-tests-only-not-a-secret-000" },
  },
});
