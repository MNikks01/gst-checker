import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "GST Checker", template: "%s · GST Checker" },
  description: "Checks answers about Indian GST and tax, claim by claim, against the rule that applied on the day.",
};

const nav = "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans">
        <header className="border-b border-zinc-200 dark:border-zinc-800">
          <nav className="mx-auto flex max-w-5xl items-center gap-6 px-4 py-4 text-sm">
            <Link href="/" className="font-semibold">
              GST Checker
            </Link>
            <Link href="/queue" className={nav}>
              Review queue
            </Link>
            <Link href="/rules" className={nav}>
              Rules
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
        <footer className="mx-auto max-w-5xl px-4 pb-8 text-xs text-zinc-600 dark:text-zinc-400">
          Not tax advice. The rules here are short restatements in our own words, not the official text. Open the official source before you
          rely on one.
        </footer>
      </body>
    </html>
  );
}
