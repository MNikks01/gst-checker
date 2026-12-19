import type { Metadata } from "next";
import Link from "next/link";
import { NeedsKey, pageOf, Pages } from "@/app/ui";
import { apiGet, configured, RuleListSchema } from "@/lib/api";
import { day, inForce, today } from "@/lib/format";
import { button, input } from "@/lib/styles";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Rules" };
const PAGE = 20;

export default async function Rules({ searchParams }: { searchParams: Promise<{ q?: string; asOf?: string; page?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const query = await searchParams;
  const q = (query.q ?? "").trim().slice(0, 500);
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(query.asOf ?? "") && !Number.isNaN(Date.parse(query.asOf!)) ? query.asOf! : today();
  const page = pageOf(query.page);
  const params = (extra: Record<string, string>) => new URLSearchParams({ ...(q ? { q } : {}), asOf, ...extra }).toString();
  const { rules, total } = (await apiGet(
    `/v1/rules?${params({ limit: String(PAGE), offset: String((page - 1) * PAGE) })}`,
    RuleListSchema,
  )) ?? {
    rules: [],
    total: 0,
  };
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Rules</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {total} in force on {day(asOf)}
          {q ? ` that mention “${q}”, best match first` : ""}.
        </p>
      </div>
      <form className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex grow flex-col gap-1">
          Search
          <input name="q" defaultValue={q} maxLength={500} placeholder="blocked credit, e-invoice, cement" className={input} />
        </label>
        <label className="flex flex-col gap-1">
          In force on
          <input type="date" name="asOf" defaultValue={asOf} required className={input} />
        </label>
        <button className={button}>Search</button>
      </form>
      <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {rules.map((r) => (
          <li key={r.id} className="space-y-1 p-4 text-sm">
            <h2 className="text-base font-medium">
              <Link href={`/rules/${r.id}`} className="underline-offset-2 hover:underline">
                {r.title}
              </Link>
            </h2>
            <p>{r.text}</p>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              {r.ref} · {inForce(r.from, r.to)}
            </p>
          </li>
        ))}
        {rules.length ? null : <li className="p-8 text-center text-sm text-zinc-600 dark:text-zinc-400">No rule matches.</li>}
      </ul>
      <Pages page={page} size={PAGE} total={total} href={(p) => `/rules?${params({ page: String(p) })}`} />
    </div>
  );
}
