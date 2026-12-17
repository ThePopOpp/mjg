import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSharedPreview } from "@/lib/experiences/step-emails";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Email preview", robots: { index: false, follow: false } };

/** Public, read-only view of one email template ("Share" in the schedule email modal). */
export default async function EmailPreviewPage({ params }: { params: Promise<{ token: string }> }) {
  const preview = await getSharedPreview((await params).token);
  if (!preview) notFound();
  return (
    <main className="min-h-dvh bg-[#f6f1e8] px-3 py-6 sm:py-10">
      <div className="mx-auto max-w-3xl space-y-3">
        <div className="rounded-lg border border-[#e4d8c4] bg-white px-4 py-3">
          <p className="text-xs uppercase tracking-wide text-[#8a6d33]">Email preview · sample data</p>
          <p className="mt-1 font-semibold text-[#1f1a14]">{preview.subject}</p>
        </div>
        <iframe title={preview.name} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={preview.html}
          className="h-[80dvh] w-full rounded-lg border border-[#e4d8c4] bg-white" />
      </div>
    </main>
  );
}
