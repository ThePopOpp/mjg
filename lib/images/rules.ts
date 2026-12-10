// Pure rules for AI images (tested): what we refuse to generate and the
// house-style preamble added to prompts.

// Michael, his family and his book cover are only ever shown in real photos.
const PROTECTED: Array<{ re: RegExp; why: string }> = [
  { re: /\b(michael|mike|mr\.?)\s+(j\.?\s+)?gauthier\b|\bgauthier\b/i, why: "Michael Gauthier and his family are only shown in real photos, never AI images." },
  { re: /\bmjg\b.*\b(himself|portrait|face|photo of)\b|\b(portrait|photo|picture|image) of (michael|mike)\b/i, why: "Michael Gauthier is only shown in real photos, never AI images." },
  { re: /\bbook\s*cover\b|\bcover of (the|his|michael'?s) book\b/i, why: "The book cover is only used as the real artwork, never AI-generated." },
];

const PEOPLE = /\b(barack|obama|trump|biden|pope|taylor swift|elon musk|oprah|celebrity|famous person|real person)\b/i;

/** A reason to refuse this prompt, or null if it's fine. */
export function checkPrompt(prompt: string): string | null {
  for (const p of PROTECTED) if (p.re.test(prompt)) return p.why;
  if (PEOPLE.test(prompt)) return "AI images can't depict real, identifiable people. Describe a generic person instead.";
  return null;
}

export const BRAND_STYLE =
  "House style for Michael J. Gauthier / Stewardship Blueprint: warm, hopeful, grounded and dignified; natural light; " +
  "palette of warm gold (#b88a4a, #c9aa70), deep ink (#1f1a14) and warm neutrals (cream, stone, walnut); editorial photography " +
  "or refined minimal illustration; uncluttered composition with room for a headline. Avoid green as an accent, cheesy stock-photo " +
  "poses, money piles and clichés.";

const SAFETY =
  "Do not depict any real, identifiable person, public figure or celebrity; people shown must be fictional adults. " +
  "Do not add logos, watermarks or text unless the prompt asks for specific text.";

export function buildPrompt(prompt: string, opts: { brand: boolean; kind: string }): string {
  const parts = [prompt.trim()];
  if (opts.kind === "generate" && opts.brand) parts.push(BRAND_STYLE);
  parts.push(SAFETY);
  return parts.join("\n\n");
}
