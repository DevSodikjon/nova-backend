import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // `src/env.ts` sozlamalarni startda tekshiradi va noto'g'ri bo'lsa
    // process.exit(1) qiladi. Toza birlik testlari DB'ga ulanmaydi, lekin
    // modul import qilinganda tekshiruv ishlab ketadi — shuning uchun
    // shu yerda soxta qiymatlar beriladi.
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://nova:nova@localhost:5432/nova_test",
      FIREBASE_PROJECT_ID: "nova-test",
    },
  },
});
