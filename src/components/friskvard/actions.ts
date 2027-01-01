"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/supabase/current-user";
import { createAdminClient } from "@/lib/supabase/admin";
import { friskvardDeps } from "@/lib/friskvard/deps";
import { dismissOrder, issueOrderByHand, resendOrderMail } from "@/lib/friskvard/by-hand";

/**
 * Knapparna på ordermejlens lista (/app/benify och /app/epassi). Bara admin:
 * listan är portalernas ordrar, inte en enskild arrangörs, och ett utfärdat
 * kort är en pengahandling.
 */
async function requireAdmin() {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/app/benify");
  const { data } = await createAdminClient().from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
  if (!data?.is_admin) redirect("/app");
}

function back(formData: FormData, outcome: string): never {
  const page = formData.get("page") === "/app/epassi" ? "/app/epassi" : "/app/benify";
  revalidatePath(page);
  redirect(`${page}?order=${outcome}`);
}

const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function issueFriskvardOrderAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const outcome = await issueOrderByHand(friskvardDeps(), {
    id: field(formData, "id"),
    listingId: field(formData, "listingId"),
    name: field(formData, "name"),
    email: field(formData, "email"),
    orderRef: field(formData, "orderRef"),
    amount: field(formData, "amount"),
    purchaseDay: field(formData, "purchaseDay"),
    pendingId: field(formData, "pendingId"),
  });
  back(formData, outcome);
}

export async function dismissFriskvardOrderAction(formData: FormData): Promise<void> {
  await requireAdmin();
  await dismissOrder(createAdminClient(), field(formData, "id"));
  back(formData, "dismissed");
}

export async function resendFriskvardMailAction(formData: FormData): Promise<void> {
  await requireAdmin();
  back(formData, await resendOrderMail(friskvardDeps(), { id: field(formData, "id"), email: field(formData, "email") }));
}
