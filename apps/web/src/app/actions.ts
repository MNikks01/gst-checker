"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { apiDelete, apiPost, CreatedSchema, Id } from "@/lib/api";

export type FormState = { error: string | null };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};

async function create(path: string, body: object): Promise<FormState> {
  const res = await apiPost(path, body);
  if (!res.ok) return { error: res.error };
  redirect(`/checks/${CreatedSchema.parse(res.data).id}`);
}

export async function checkAnswer(_prev: FormState, form: FormData): Promise<FormState> {
  const question = field(form, "question");
  return create("/v1/checks", { answer: field(form, "answer"), asOf: field(form, "asOf"), ...(question ? { question } : {}) });
}

export async function askQuestion(_prev: FormState, form: FormData): Promise<FormState> {
  return create("/v1/questions", { question: field(form, "question"), asOf: field(form, "asOf") });
}

export async function reviewClaim(_prev: FormState, form: FormData): Promise<FormState> {
  const reviewer = field(form, "reviewer");
  const verdict = field(form, "verdict");
  const note = field(form, "note") || null;
  const cited = verdict === "not_supported" ? {} : { ruleId: Number(field(form, "ruleId")), quote: field(form, "quote") };
  const res = await apiPost(`/v1/claims/${Id.parse(form.get("id"))}/reviews`, { reviewer, verdict, note, ...cited });
  if (!res.ok) return { error: res.error };
  (await cookies()).set("reviewer", reviewer, { httpOnly: true, sameSite: "lax", maxAge: 60 * 60 * 24 * 30 });
  revalidatePath("/", "layout");
  return { error: null };
}

export async function deleteCheck(form: FormData): Promise<void> {
  await apiDelete(`/v1/checks/${Id.parse(form.get("id"))}`);
  redirect("/");
}
