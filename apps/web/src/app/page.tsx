import Link from "next/link";
import { apiGet, CheckListSchema, configured, type Verdict } from "@/lib/api";
import { day, today } from "@/lib/format";
import { AnswerForm, QuestionForm } from "./forms";
import { Badge, Empty, NeedsKey, pageOf, Pages, Table, Td, VerdictBadge } from "./ui";

export const dynamic = "force-dynamic";
const PAGE = 10;
const ORDER: Verdict[] = ["contradicted", "needs_review", "not_supported", "supported"];

export default async function Home({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const page = pageOf((await searchParams).page);
  const { checks, total } = (await apiGet(`/v1/checks?limit=${PAGE}&offset=${(page - 1) * PAGE}`, CheckListSchema)) ?? {
    checks: [],
    total: 0,
  };
  const now = today();
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Is this GST answer right?</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Each claim is compared with the rule in force on the date you choose. What cannot be settled goes to a person.
        </p>
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-[2fr_1fr]">
        <AnswerForm today={now} />
        <QuestionForm today={now} />
      </div>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Checked so far</h2>
        <Table
          head={["Answer or question", "Law as of", "Claims"]}
          {...(checks.length ? {} : { empty: <Empty cols={3}>Nothing has been checked yet.</Empty> })}
        >
          {checks.map((c) => (
            <tr key={c.id}>
              <Td className="min-w-56 break-words">
                <Link href={`/checks/${c.id}`} className="underline-offset-2 hover:underline">
                  {c.question ?? (c.excerpt && c.excerpt.length >= 160 ? `${c.excerpt}…` : c.excerpt)}
                </Link>
              </Td>
              <Td className="whitespace-nowrap">{day(c.asOf)}</Td>
              <Td>
                <div className="flex flex-wrap gap-1">
                  {c.status === "queued" ? <Badge tone="neutral">Checking</Badge> : null}
                  {ORDER.map((v) => (c.counts[v] ? <VerdictBadge key={v} verdict={v} count={c.counts[v]} /> : null))}
                </div>
              </Td>
            </tr>
          ))}
        </Table>
        <Pages page={page} size={PAGE} total={total} href={(p) => `/?page=${p}`} />
      </section>
    </div>
  );
}
