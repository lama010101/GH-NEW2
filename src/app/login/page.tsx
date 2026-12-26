"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { AuthModal } from "@/components/AuthModal";
import { safeNextPath } from "@/core/safeNext";

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const safeNext = safeNextPath(searchParams.get("next"));
  const next = safeNext === "/" ? "/home" : safeNext;

  const handleClose = () => {
    router.replace(next);
  };

  return (
    <AuthModal
      isOpen={true}
      onClose={handleClose}
      required={true}
    />
  );
}
