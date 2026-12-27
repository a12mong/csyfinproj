"use client";

import { useEffect, ReactNode } from "react";
import { useRouter } from "next/navigation";
import SessionLoading from "./SessionLoading";
import { useAuth } from "@/contexts/AuthContext";

interface ProtectedRouteProps {
  children: ReactNode;
}

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { user, isLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading && !user) {
      router.replace("/login");
    }
  }, [user, isLoading, router]);

  if (isLoading) return <SessionLoading />;

  if (!user) {
    // Will redirect via useEffect; render nothing to avoid flash
    return null;
  }

  return <>{children}</>;
}
