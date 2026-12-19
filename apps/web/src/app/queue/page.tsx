import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { ClaimCard, NeedsKey, pageOf, Pages } from "@/app/ui";
import { apiGet, configured, QueueSchema } from "@/lib/api";
import { day, plural } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Review queue" };
const PAGE = 10;

export default async function Queue({ searchParams }: { searchParams: Promise<{ page?: string; state?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const query = await searchParams;
  const page = pageOf(query.page);
  const state = query.state === "reviewed" ? "reviewed" : "open";
  const { claims, total, rules } = (await apiGet(`/v1/queue?state=${state}&limit=${PAGE}&offset=${(page - 1) * PAGE}`, QueueSchema)) ?? {
    claims: [],
    total: 0,
    rules: [],
  };
  const reviewer = (await cookies()).get("reviewer")?.value ?? "";
  const tab = (value: string, text: string) => (
    <Link
      href={`/queue?state=${value}`}
      {...(state === value ? { "aria-current": "page" as const } : {})}
      className="rounded-md px-3 py-1.5 aria-[current=page]:bg-zinc-200 dark:aria-[current=page]:bg-zinc-800"
    >
      {text}
    </Link>
  );
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Review queue</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {state === "open"
            ? `${plural(total, "claim")} nobody has settled yet, oldest first.`
            : `${plural(total, "claim")} decided by a person, newest first.`}
        </p>
      </div>
      <nav aria-label="Claims to show" className="flex gap-2 text-sm">
        {tab("open", "To review")}
        {tab("reviewed", "Reviewed")}
      </nav>
      {claims.length ? (
        <ul className="space-y-4">
          {claims.map((c) => (
            <ClaimCard key={c.id} claim={c} rules={rules} reviewer={reviewer}>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">
                Law as of {day(c.asOf)} ·{" "}
                <Link href={`/checks/${c.checkId}`} className="underline">
                  See the whole check
                </Link>
              </p>
            </ClaimCard>
          ))}
        </ul>
      ) : (
        <p className="py-8 text-center text-sm text-zinc-600 dark:text-zinc-400">
          {state === "open" ? "Nothing to review." : "No decisions yet."}
        </p>
      )}
      <Pages page={page} size={PAGE} total={total} href={(p) => `/queue?state=${state}&page=${p}`} />
    </div>
  );
}
