"use client";

import { useFormStatus } from "react-dom";
import { Plus, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";

// Must be a client component rendered inside the <form> that calls
// createDraftCase -- useFormStatus reads the nearest parent form's pending
// state. Without this, clicking "New Case" showed no feedback at all while
// the server action + redirect ran, which is how one account ended up with
// 200+ duplicate blank drafts from repeated clicking.
export function NewCaseSubmitButton() {
  const { pending } = useFormStatus();

  return (
    <Button type="submit" disabled={pending}>
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
      {pending ? "Creating…" : "New Case"}
    </Button>
  );
}
