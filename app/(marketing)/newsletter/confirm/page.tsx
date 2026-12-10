import type { Metadata } from "next";
import Link from "next/link";
import { CONTAINER } from "@/components/marketing/primitives";
import { NewsletterConfirm } from "@/components/newsletter/newsletter-form";
import { maskEmail } from "@/lib/email/unsubscribe-token";
import { verifyNewsletterConfirm } from "@/lib/newsletter/token";

// The link in the confirmation email lands here. Opening it changes nothing;
// the button POSTs, so inbox link scanners can't subscribe anyone.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirm your subscription",
  robots: { index: false, follow: false },
};

export default async function Page({ searchParams }: { searchParams: Promise<{ t?: string }> }) {
  const { t } = await searchParams;
  const claim = verifyNewsletterConfirm(t);
  return (
    <section className={`${CONTAINER} max-w-xl py-16 sm:py-24`}>
      <h1 className="font-display text-3xl font-medium sm:text-4xl">Confirm your subscription</h1>
      {claim ? (
        <>
          <p className="mt-4 text-pretty text-[16px] leading-relaxed text-muted-foreground">
            Send the Stewardship Blueprint newsletter to <strong className="text-foreground">{maskEmail(claim.email)}</strong>?
          </p>
          <NewsletterConfirm token={t!} />
        </>
      ) : (
        <p className="mt-4 text-[16px] text-muted-foreground">
          This confirmation link has expired or isn&apos;t valid.{" "}
          <Link href="/newsletter" className="underline underline-offset-2">Sign up again</Link> and we&apos;ll send a new one.
        </p>
      )}
    </section>
  );
}
