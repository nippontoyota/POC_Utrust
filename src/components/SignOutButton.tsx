"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/Button";
import { LoaderCircle, LogOut } from "lucide-react";

export function SignOutButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    const supabase = createClient();
    await supabase.auth.signOut();
    router.refresh();
    router.push("/login");
  }

  return (
    <Button
      variant="secondary"
      onClick={handleSignOut}
      disabled={signingOut}
      aria-label="Sign out"
      title="Sign out"
      className={iconOnly ? "size-10 p-0!" : "whitespace-nowrap"}
    >
      {signingOut ? (
        <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
      ) : (
        <LogOut aria-hidden="true" className="size-4" />
      )}
      {!iconOnly && (signingOut ? "Signing out…" : "Sign out")}
    </Button>
  );
}
