import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { BlockType } from "./schema";
import type { Subject } from "./eval";

// Trigger watchers: READ-ONLY polling of existing tables, so the canvas never needs
// hooks inside existing pages or automations. Each returns events newer than `since`
// (inclusive; the unique trigger_ref index stops repeats), oldest first.

export type TriggerEvent = {
  /** Stable id of the event, so the same event never enrols someone twice. */
  ref: string;
  at: string;
  subject: Subject;
  data: Record<string, unknown>;
};

type Watcher = (since: string, config: Record<string, unknown>, limit: number) => Promise<TriggerEvent[]>;

const db = () => createSupabaseAdminClient();

function splitName(name: string | null | undefined): { first_name: string | null; last_name: string | null } {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  return { first_name: parts[0] ?? null, last_name: parts.slice(1).join(" ") || null };
}

async function profilesById(ids: string[]) {
  const map = new Map<string, any>();
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return map;
  const { data } = await db().from("profiles").select("id,auth_user_id,email,first_name,last_name,full_name,phone,related_participant_id").or(`id.in.(${list.join(",")}),auth_user_id.in.(${list.join(",")})`);
  for (const p of data ?? []) { map.set(p.id, p); if (p.auth_user_id) map.set(p.auth_user_id, p); }
  return map;
}

function profileSubject(p: any): Subject {
  const fromFull = splitName(p?.full_name);
  return {
    email: p?.email ?? null,
    phone: p?.phone ?? null,
    first_name: p?.first_name || fromFull.first_name,
    last_name: p?.last_name || fromFull.last_name,
    profile_id: p?.id ?? null,
    participant_id: p?.related_participant_id ?? null,
  };
}

const checkIn = (assessment: string): Watcher => async (since, _c, limit) => {
  const { data, error } = await db()
    .from("check_in_submissions")
    .select("id,name,email,participant_id,profile_id,stage,total_score,strongest_layer,lowest_layer,lowest_pillar,chosen_pathway,created_at")
    .eq("assessment", assessment).gte("created_at", since).order("created_at").limit(limit);
  if (error) throw error;
  return (data ?? []).map((r) => ({
    ref: r.id, at: r.created_at,
    subject: { email: r.email, ...splitName(r.name), participant_id: r.participant_id, profile_id: r.profile_id },
    data: { stage: r.stage, total_score: r.total_score, strongest_layer: r.strongest_layer, lowest_layer: r.lowest_layer, lowest_pillar: r.lowest_pillar, chosen_pathway: r.chosen_pathway },
  }));
};

export const WATCHERS: Partial<Record<BlockType, Watcher>> = {
  "trigger.check_in_completed": checkIn("created-for-more"),
  "trigger.energy_audit_completed": checkIn("energy-audit"),

  "trigger.account_created": async (since, config, limit) => {
    const role = String(config.role ?? "any");
    let q = db().from("profiles").select("id,email,first_name,last_name,full_name,phone,role,related_participant_id,created_at").gte("created_at", since).order("created_at").limit(limit);
    q = role === "any" ? q.in("role", ["participant", "facilitator"]) : q.eq("role", role);
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map((p) => ({ ref: p.id, at: p.created_at, subject: profileSubject(p), data: { role: p.role } }));
  },

  "trigger.journey_joined": async (since, _c, limit) => {
    const { data, error } = await db().from("participants")
      .select("id,email,first_name,last_name,phone,source,wave,participant_type,created_at")
      .is("deleted_at", null).gte("created_at", since).order("created_at").limit(limit);
    if (error) throw error;
    return (data ?? []).map((p) => ({
      ref: p.id, at: p.created_at,
      subject: { email: p.email, phone: p.phone, first_name: p.first_name, last_name: p.last_name, participant_id: p.id },
      data: { source: p.source, wave: p.wave, participant_type: p.participant_type },
    }));
  },

  "trigger.form_submitted": async (since, config, limit) => {
    let q = db().from("form_submissions").select("id,form_type,email,phone,user_id,participant_id,subject,message,payload,created_at")
      .is("deleted_at", null).gte("created_at", since).order("created_at").limit(limit);
    if (config.formType) q = q.eq("form_type", String(config.formType));
    const { data, error } = await q;
    if (error) throw error;
    return (data ?? []).map((r) => {
      const payload = (r.payload ?? {}) as Record<string, unknown>;
      const name = splitName(String(payload.name ?? payload.full_name ?? ""));
      return {
        ref: r.id, at: r.created_at,
        subject: {
          email: r.email, phone: r.phone, participant_id: r.participant_id, profile_id: r.user_id,
          first_name: String(payload.first_name ?? payload.firstName ?? name.first_name ?? "") || null,
          last_name: String(payload.last_name ?? payload.lastName ?? name.last_name ?? "") || null,
        },
        data: { form_type: r.form_type, subject: r.subject, message: r.message, payload },
      };
    });
  },

  "trigger.book_waitlist_joined": async (since, _c, limit) => {
    const { data, error } = await db().from("book_waitlist_requests")
      .select("id,email,first_name,last_name,phone,profile_id,participant_id,interest,source,created_at")
      .gte("created_at", since).order("created_at").limit(limit);
    if (error) throw error;
    return (data ?? []).map((r) => ({
      ref: r.id, at: r.created_at,
      subject: { email: r.email, phone: r.phone, first_name: r.first_name, last_name: r.last_name, profile_id: r.profile_id, participant_id: r.participant_id },
      data: { interest: r.interest, source: r.source },
    }));
  },

  "trigger.newsletter_confirmed": async (since, _c, limit) => {
    const { data, error } = await db().from("contacts")
      .select("id,email,first_name,last_name,phone,newsletter_status_at,newsletter_source")
      .eq("newsletter_status", "subscribed").is("deleted_at", null).gte("newsletter_status_at", since).order("newsletter_status_at").limit(limit);
    if (error) throw error;
    return (data ?? []).map((c) => ({
      ref: `${c.id}:${c.newsletter_status_at}`, at: c.newsletter_status_at,
      subject: { email: c.email, phone: c.phone, first_name: c.first_name, last_name: c.last_name, contact_id: c.id },
      data: { source: c.newsletter_source },
    }));
  },

  "trigger.facilitator_application": async (since, _c, limit) => {
    const { data, error } = await db().from("facilitator_applications").select("id,profile_id,church_id,status,message,created_at")
      .gte("created_at", since).order("created_at").limit(limit);
    if (error) throw error;
    const people = await profilesById((data ?? []).map((r) => r.profile_id));
    return (data ?? []).map((r) => ({
      ref: r.id, at: r.created_at, subject: profileSubject(people.get(r.profile_id)),
      data: { church_id: r.church_id, status: r.status, message: r.message },
    }));
  },

  "trigger.purchase_completed": async (since, config, limit) => {
    let q = db().from("steward_orders").select("id,user_id,offer_key,amount_minor,currency,paid_at")
      .eq("status", "paid").not("paid_at", "is", null).gte("paid_at", since).order("paid_at").limit(limit);
    if (config.offerKey) q = q.eq("offer_key", String(config.offerKey));
    const { data, error } = await q;
    if (error) throw error;
    const people = await profilesById((data ?? []).map((r) => r.user_id));
    return (data ?? []).map((r) => ({
      ref: r.id, at: r.paid_at, subject: profileSubject(people.get(r.user_id)),
      data: { offer_key: r.offer_key, amount: (r.amount_minor ?? 0) / 100, currency: r.currency },
    }));
  },

  "trigger.tag_added": async (since, config, limit) => {
    const name = String(config.tag ?? "").trim();
    if (!name) return [];
    const { data: tag } = await db().from("tags").select("id,name").ilike("name", name).is("deleted_at", null).limit(1).maybeSingle();
    if (!tag) return [];
    const { data, error } = await db().from("participant_tags").select("participant_id,created_at").eq("tag_id", tag.id).gte("created_at", since).order("created_at").limit(limit);
    if (error) throw error;
    const ids = (data ?? []).map((r) => r.participant_id);
    const { data: people } = ids.length
      ? await db().from("participants").select("id,email,first_name,last_name,phone").in("id", ids).is("deleted_at", null)
      : { data: [] as any[] };
    const byId = new Map((people ?? []).map((p: any) => [p.id, p]));
    return (data ?? []).filter((r) => byId.has(r.participant_id)).map((r) => {
      const p: any = byId.get(r.participant_id);
      // Re-tagging re-creates the row; the ref (participant + tag) keeps it to one entry.
      return { ref: `${r.participant_id}:${tag.id}`, at: r.created_at, subject: { email: p.email, phone: p.phone, first_name: p.first_name, last_name: p.last_name, participant_id: p.id }, data: { tag: tag.name } };
    });
  },
};

/** How many people match a trigger right now (since a date), for the publish preview. */
export async function countTriggerSince(type: BlockType, config: Record<string, unknown>, since: string): Promise<number> {
  const watcher = WATCHERS[type];
  if (!watcher) return 0;
  return (await watcher(since, config, 500)).length;
}
