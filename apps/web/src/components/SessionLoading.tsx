"use client";

import { useAuth } from "@/contexts/AuthContext";
import { Notice } from "@/components/ui";

/** Shown until it is known who is signed in and what they may see. */
export default function SessionLoading() {
  const { isUnreachable } = useAuth();
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      {isUnreachable ? (
        <Notice tone="warning" className="max-w-sm text-center">
          <p className="font-semibold">ติดต่อระบบไม่ได้ชั่วคราว</p>
          <p className="mt-1">กำลังลองใหม่ให้เอง หน้านี้จะเปิดต่อโดยไม่ต้องเข้าสู่ระบบใหม่</p>
        </Notice>
      ) : (
        <span className="text-sm text-gray-500">กำลังโหลด…</span>
      )}
    </div>
  );
}
