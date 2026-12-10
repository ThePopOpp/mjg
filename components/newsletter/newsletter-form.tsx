"use client";

import { useState } from "react";
import { buttonClass } from "@/components/marketing/primitives";

const INPUT = "mt-1.5 w-full rounded-lg border border-border bg-background px-3.5 py-2.5 text-[15px] outline-none focus:border-[#b88a4a] focus:ring-2 focus:ring-[#b88a4a]/30";

export function NewsletterForm({ consentText }: { consentText: string }) {
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [website, setWebsite] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState("busy");
    setError(null);
    setFields({});
    try {
      const res = await fetch("/api/public/newsletter/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, firstName, website }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; fields?: Record<string, string> };
      if (!res.ok || !j.ok) {
        if (j.fields) setFields(j.fields);
        throw new Error(j.error || (j.fields ? "" : "Something went wrong. Please try again."));
      }
      setState("done");
    } catch (err) {
      setError((err as Error).message || null);
      setState("idle");
    }
  };

  if (state === "done") {
    return (
      <div role="status" className="mt-8 rounded-xl border border-[#b88a4a]/40 bg-[#b88a4a]/[0.06] px-5 py-4">
        <p className="font-medium">Check your inbox.</p>
        <p className="mt-1 text-pretty text-[15px] text-muted-foreground">
          We sent a confirmation link to <strong className="text-foreground">{email}</strong>. Open it and press Confirm to start receiving the newsletter. If it doesn&apos;t arrive in a few minutes, check your spam folder.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="mt-8 space-y-4">
      <div>
        <label htmlFor="nl-email" className="text-sm font-medium">Email</label>
        <input id="nl-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} aria-invalid={Boolean(fields.email)} aria-describedby={fields.email ? "nl-email-err" : undefined} />
        {fields.email ? <p id="nl-email-err" className="mt-1 text-sm text-red-700 dark:text-red-300">{fields.email}</p> : null}
      </div>
      <div>
        <label htmlFor="nl-first" className="text-sm font-medium">First name <span className="font-normal text-muted-foreground">(optional)</span></label>
        <input id="nl-first" type="text" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} className={INPUT} aria-invalid={Boolean(fields.firstName)} />
        {fields.firstName ? <p className="mt-1 text-sm text-red-700 dark:text-red-300">{fields.firstName}</p> : null}
      </div>
      {/* Honeypot: hidden from people, filled by bots. */}
      <div aria-hidden className="absolute left-[-9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="nl-website">Website</label>
        <input id="nl-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      <p className="text-pretty text-sm text-muted-foreground">{consentText}</p>
      <button type="submit" disabled={state === "busy"} className={buttonClass("primary", "w-full sm:w-auto")}>
        {state === "busy" ? "Sending…" : "Subscribe"}
      </button>
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
    </form>
  );
}

export function NewsletterConfirm({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [already, setAlready] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setState("busy");
    setError(null);
    try {
      const res = await fetch("/api/public/newsletter/confirm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: token }) });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; already?: boolean; error?: string };
      if (!res.ok || !j.ok) throw new Error(j.error || "We couldn't confirm that just now. Please try again.");
      setAlready(Boolean(j.already));
      setState("done");
    } catch (e) {
      setError((e as Error).message);
      setState("idle");
    }
  };
  if (state === "done") {
    return (
      <p role="status" className="mt-6 rounded-xl border border-[#b88a4a]/40 bg-[#b88a4a]/[0.06] px-4 py-3 text-[15px]">
        {already ? "You're already subscribed. Thank you!" : "You're subscribed. Thank you! Every email has an unsubscribe link if you ever change your mind."}
      </p>
    );
  }
  return (
    <div className="mt-6">
      <button type="button" onClick={go} disabled={state === "busy"} className={buttonClass("primary")}>
        {state === "busy" ? "Confirming…" : "Confirm my subscription"}
      </button>
      {error ? <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p> : null}
    </div>
  );
}
