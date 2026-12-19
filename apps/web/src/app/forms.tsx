"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { Rule } from "@/lib/api";
import { box, button, input } from "@/lib/styles";
import { askQuestion, checkAnswer, reviewClaim, type FormState } from "./actions";

const initial: FormState = { error: null };
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);
const Submit = ({ pending, state, children }: { pending: boolean; state: FormState; children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-3">
    <button disabled={pending} className={button}>
      {pending ? "Working…" : children}
    </button>
    <p role="status" className="text-sm text-red-700 dark:text-red-400">
      {state.error}
    </p>
  </div>
);
// React resets a form once its action returns, so what was typed is kept here in case the action was refused.
const useText = (first = "") => {
  const [value, set] = useState(first);
  return { value, onChange: (e: { target: { value: string } }) => set(e.target.value) };
};

/** Reloads the server-rendered page on an interval, so a finished check shows up by itself. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function AnswerForm({ today }: { today: string }) {
  const [state, action, pending] = useActionState(checkAnswer, initial);
  const answer = useText();
  const question = useText();
  const asOf = useText(today);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Check an answer</h2>
      <Field name="Answer to check">
        <textarea
          name="answer"
          required
          rows={7}
          maxLength={10_000}
          placeholder="Paste what an AI tool or a colleague wrote about GST"
          className={input}
          {...answer}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Field name="Question it answers (optional)">
          <input name="question" maxLength={1_000} className={input} {...question} />
        </Field>
        <Field name="Law as of">
          <input type="date" name="asOf" required min="2017-07-01" className={input} {...asOf} />
        </Field>
      </div>
      <Submit pending={pending} state={state}>
        Check it
      </Submit>
    </form>
  );
}

export function QuestionForm({ today }: { today: string }) {
  const [state, action, pending] = useActionState(askQuestion, initial);
  const question = useText();
  const asOf = useText(today);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Ask a question</h2>
      <Field name="Question">
        <textarea name="question" required rows={3} maxLength={1_000} placeholder="When is GSTR-3B due?" className={input} {...question} />
      </Field>
      <Field name="Law as of">
        <input type="date" name="asOf" required min="2017-07-01" className={input} {...asOf} />
      </Field>
      <Submit pending={pending} state={state}>
        Ask
      </Submit>
    </form>
  );
}

/** The quote starts as the whole rule, and can be cut down to the part that decides it. */
export function ReviewForm({ id, rules, reviewer, isQuestion }: { id: number; rules: Rule[]; reviewer: string; isQuestion: boolean }) {
  const [state, action, pending] = useActionState(reviewClaim, initial);
  const [verdict, setVerdict] = useState("");
  const [ruleId, setRuleId] = useState(rules[0]?.id);
  const [quote, setQuote] = useState(rules[0]?.text ?? "");
  const name = useText(reviewer);
  const note = useText();
  const options = isQuestion
    ? ([
        ["supported", "Answer it from a rule"],
        ["not_supported", "No rule here answers it"],
      ] as const)
    : ([
        ["supported", "Supported"],
        ["contradicted", "Contradicted"],
        ["not_supported", "Not supported"],
      ] as const);
  return (
    <form action={action} className="space-y-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <input type="hidden" name="id" value={id} />
      <fieldset className="flex flex-wrap gap-4 text-sm">
        <legend className="mb-1 font-medium">Your decision</legend>
        {options.map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              name="verdict"
              value={value}
              required
              disabled={value !== "not_supported" && rules.length === 0}
              checked={verdict === value}
              onChange={() => setVerdict(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {verdict === "supported" || verdict === "contradicted" ? (
        <>
          <Field name="Rule that decides it">
            <select
              name="ruleId"
              value={ruleId}
              onChange={(e) => {
                const rule = rules.find((r) => r.id === Number(e.target.value));
                setRuleId(rule?.id);
                setQuote(rule?.text ?? "");
              }}
              className={`${input} w-full min-w-0`}
            >
              {rules.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} ({r.ref})
                </option>
              ))}
            </select>
          </Field>
          <Field name="Quote from the rule">
            <textarea name="quote" required rows={3} value={quote} onChange={(e) => setQuote(e.target.value)} className={input} />
          </Field>
        </>
      ) : null}
      <Field name={isQuestion && verdict === "supported" ? "Answer" : "Note (optional)"}>
        <textarea name="note" rows={2} maxLength={2_000} required={isQuestion && verdict === "supported"} className={input} {...note} />
      </Field>
      <Field name="Your name">
        <input name="reviewer" required minLength={3} maxLength={100} autoComplete="name" className={`${input} max-w-xs`} {...name} />
      </Field>
      <Submit pending={pending} state={state}>
        Record decision
      </Submit>
    </form>
  );
}
