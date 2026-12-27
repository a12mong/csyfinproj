"use client";

import { useEffect, ReactNode } from "react";
import { useRouter } from "next/navigation";
import SessionLoading from "./SessionLoading";
import { useAuth, PermissionPage, PagePermission } from "@/contexts/AuthContext";

interface PermissionGuardProps {
  page: PermissionPage;
  action?: keyof PagePermission;
  children: ReactNode;
}

/**
 * Wraps page content and redirects to "/" if the authenticated user lacks
 * the required permission. Defaults to checking `canView`.
 */
export default function PermissionGuard({
  page,
  action = "canView",
  children,
}: PermissionGuardProps) {
  const { hasPermission, isLoading } = useAuth();
  const router = useRouter();

  const allowed = !isLoading && hasPermission(page, action);

  useEffect(() => {
    if (!isLoading && !hasPermission(page, action)) {
      router.replace("/");
    }
  }, [isLoading, page, action, router, hasPermission]);

  if (isLoading) return <SessionLoading />;

  if (!allowed) return null;

  return <>{children}</>;
}
