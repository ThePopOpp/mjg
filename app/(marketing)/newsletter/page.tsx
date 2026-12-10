import type { Metadata } from "next";
import { CONTAINER } from "@/components/marketing/primitives";
import { NewsletterForm } from "@/components/newsletter/newsletter-form";
import { NEWSLETTER_CONSENT_TEXT } from "@/lib/newsletter/token";

export const metadata: Metadata = {
  title: "Newsletter",
  description: "New articles, resources and updates from Michael J. Gauthier and the Stewardship Blueprint, by email.",
  alternates: { canonical: "/newsletter" },
};

export default function Page() {
  return (
    <section className={`${CONTAINER} max-w-xl py-16 sm:py-24`}>
      <p className="text-xs font-bold uppercase tracking-[0.16em] text-gold-deep dark:text-gold-light">The Stewardship Blueprint</p>
      <h1 className="mt-3 font-display text-4xl font-medium sm:text-5xl">Get the newsletter</h1>
      <p className="mt-4 text-pretty text-[17px] leading-relaxed text-muted-foreground">
        New articles, resources and occasional updates from Michael J. Gauthier, for men building a life that lasts. We&apos;ll email you a link to confirm first.
      </p>
      <NewsletterForm consentText={NEWSLETTER_CONSENT_TEXT} />
    </section>
  );
}
