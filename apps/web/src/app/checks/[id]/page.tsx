import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { deleteCheck } from "@/app/actions";
import { AutoRefresh } from "@/app/forms";
import { ClaimCard, NeedsKey } from "@/app/ui";
import { apiGet, CheckSchema, configured, Id } from "@/lib/api";
import { day } from "@/lib/format";
import { quiet } from "@/lib/styles";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Check" };

export default async function Check({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  const check = id.success ? await apiGet(`/v1/checks/${id.data}`, CheckSchema) : null;
  if (!check) notFound();
  const reviewer = (await cookies()).get("reviewer")?.value ?? "";
  return (
    <div className="space-y-6">
      {check.status === "queued" ? <AutoRefresh seconds={1} /> : null}
      <div>
        <h1 className="text-2xl font-semibold break-words">{check.question ?? "Checked answer"}</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">Law as of {day(check.asOf)}</p>
      </div>
      {check.status === "queued" ? (
        <p role="status">{check.kind === "answer" ? "Checking each claim…" : "Looking for the rules that answer this…"}</p>
      ) : (
        <ol className="space-y-4">
          {check.claims.map((c) => (
            <ClaimCard key={c.id} claim={c} rules={check.rules} reviewer={reviewer} />
          ))}
        </ol>
      )}
      {check.answer ? (
        <details>
          <summary className="cursor-pointer text-sm">The answer as it was pasted</summary>
          <p className="mt-2 text-sm break-words whitespace-pre-line text-zinc-700 dark:text-zinc-300">{check.answer}</p>
        </details>
      ) : null}
      <details>
        <summary className="cursor-pointer text-sm">Delete this check</summary>
        <form action={deleteCheck} className="mt-2 space-y-2">
          <p className="text-sm">This deletes the text, its claims and every decision on them.</p>
          <input type="hidden" name="id" value={check.id} />
          <button className={quiet}>Delete for good</button>
        </form>
      </details>
    </div>
  );
}
