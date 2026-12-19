import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Badge, NeedsKey } from "@/app/ui";
import { apiGet, configured, Id, RuleDetailSchema } from "@/lib/api";
import { day, inForce, today } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Rule" };

export default async function RulePage({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  const rule = id.success ? await apiGet(`/v1/rules/${id.data}`, RuleDetailSchema) : null;
  if (!rule) notFound();
  const now = today();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{rule.title}</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">A restatement in our own words, newest version first.</p>
      </div>
      <ol className="space-y-4">
        {rule.versions.map((v) => (
          <li
            key={v.id}
            className={`space-y-2 rounded-lg border p-4 text-sm ${v.id === rule.id ? "border-zinc-500" : "border-zinc-200 dark:border-zinc-800"}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={v.to && v.to < now ? "neutral" : v.from > now ? "warn" : "good"}>
                {v.to && v.to < now ? "No longer in force" : v.from > now ? "Not in force yet" : "In force"}
              </Badge>
              <span>{inForce(v.from, v.to)}</span>
            </div>
            <p className="text-base">{v.text}</p>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              {v.ref} ·{" "}
              <a href={v.url} target="_blank" rel="noreferrer" className="underline">
                Official source
              </a>
              , checked on {day(v.checkedOn)}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
