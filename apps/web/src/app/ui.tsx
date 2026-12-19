import Link from "next/link";
import type { ReactNode } from "react";
import type { Claim, Rule, Verdict } from "@/lib/api";
import { inForce, time } from "@/lib/format";
import { ReviewForm } from "./forms";

/** Shared table pieces, so every page's tables look the same. */
export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-4 py-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">{empty ?? children}</tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <td className={`px-4 py-3 align-top ${className}`}>{children}</td>
);

export function Empty({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-4 py-8 text-center text-zinc-600 dark:text-zinc-400">
        {children}
      </td>
    </tr>
  );
}

const tones = {
  good: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  bad: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  neutral: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  warn: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
};
export const Badge = ({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>
);

const VERDICT: Record<Verdict, { tone: keyof typeof tones; text: string }> = {
  supported: { tone: "good", text: "Supported" },
  contradicted: { tone: "bad", text: "Contradicted" },
  not_supported: { tone: "neutral", text: "Not supported" },
  needs_review: { tone: "warn", text: "Needs review" },
};
export const VerdictBadge = ({ verdict, count }: { verdict: Verdict; count?: number }) => (
  <Badge tone={VERDICT[verdict].tone}>
    {count === undefined ? VERDICT[verdict].text : `${count} ${VERDICT[verdict].text.toLowerCase()}`}
  </Badge>
);

/** Words from our restatement of a rule, with where they come from and when they applied. The link goes to the official source. */
export function Citation({ rule, quote }: { rule: Rule; quote: string }) {
  return (
    <figure className="border-l-2 border-zinc-300 pl-3 text-sm dark:border-zinc-700">
      <blockquote>“{quote}”</blockquote>
      <figcaption className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
        <Link href={`/rules/${rule.id}`} className="underline">
          {rule.ref}
        </Link>{" "}
        · {inForce(rule.from, rule.to)} ·{" "}
        <a href={rule.url} target="_blank" rel="noreferrer" className="underline">
          Official source
        </a>
      </figcaption>
    </figure>
  );
}

const MADE_BY = { figures: "Figure compared with the rule", claude: "Read by Claude, quote checked", none: "Not decided yet" };

/** One claim: the verdict that counts now, what it rests on, and a way for a person to confirm or change it. */
export function ClaimCard({ claim, rules, reviewer, children }: { claim: Claim; rules: Rule[]; reviewer: string; children?: ReactNode }) {
  const find = (id: number | null) => rules.find((r) => r.id === id);
  const latest = claim.reviews[0];
  const isQuestion = claim.kind === "question" && claim.madeBy === "none" && claim.text === claim.question;
  const cited = latest ? { rule: find(latest.ruleId), quote: latest.quote } : { rule: find(claim.ruleId), quote: claim.quote };
  const close = claim.passages.flatMap((id) => find(id) ?? []);
  // The rule already cited comes first, so a reviewer who agrees has nothing to pick.
  const choices = [...new Map([find(claim.ruleId), ...close].flatMap((r) => (r ? [[r.id, r] as const] : []))).values()];
  return (
    <li className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-center gap-2">
        <VerdictBadge verdict={latest?.verdict ?? claim.verdict} />
        <span className="text-xs text-zinc-600 dark:text-zinc-400">
          {latest ? `Decided by ${latest.reviewer}, ${time(latest.at)}` : MADE_BY[claim.madeBy]}
        </span>
      </div>
      <p className="font-medium break-words">{claim.text}</p>
      {children}
      {latest?.note ? <p className="text-sm break-words whitespace-pre-line">{latest.note}</p> : null}
      {latest ? null : <p className="text-sm text-zinc-700 dark:text-zinc-300">{claim.reason}</p>}
      {cited.rule && cited.quote ? <Citation rule={cited.rule} quote={cited.quote} /> : null}
      {claim.verdict === "needs_review" && !latest && close.length ? (
        <div className="space-y-2 text-sm">
          <h3 className="font-medium">Closest rules</h3>
          {close.map((r) => (
            <Citation key={r.id} rule={r} quote={r.text} />
          ))}
        </div>
      ) : null}
      {latest && (claim.reviews.length > 1 || claim.verdict !== "needs_review") ? (
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Before:{" "}
          {[
            ...claim.reviews.slice(1).map((r) => `${VERDICT[r.verdict].text} by ${r.reviewer}`),
            `${VERDICT[claim.verdict].text} by this tool`,
          ].join(", ")}
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer text-sm">
          {latest ? "Change the decision" : claim.verdict === "needs_review" ? "Decide" : "Confirm or override"}
        </summary>
        {/* A new decision starts a fresh form. */}
        <ReviewForm key={claim.reviews.length} id={claim.id} rules={choices} reviewer={reviewer} isQuestion={isQuestion} />
      </details>
    </li>
  );
}

export const Pages = ({ page, size, total, href }: { page: number; size: number; total: number; href: (page: number) => string }) => (
  <nav aria-label="Pages" className="flex gap-4 text-sm">
    {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}
    {page * size < total ? <Link href={href(page + 1)}>Next</Link> : null}
  </nav>
);
export const pageOf = (value: string | undefined) => Math.max(1, Math.min(1000, Number.parseInt(value ?? "1", 10) || 1));

export const NeedsKey = () => (
  <p className="text-zinc-600">Set WEB_API_KEY to the team&apos;s API key (node dist/keys.js web) and restart the web app.</p>
);
