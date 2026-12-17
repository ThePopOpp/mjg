import {
  AlarmClock, BatteryCharging, Bell, BookOpen, ClipboardCheck, FileInput, Flag, Hand, HandHeart, Hourglass, Mail, MailCheck,
  MessageSquare, Route, ShoppingBag, Split, Tag, UserPlus, Workflow, type LucideIcon,
} from "lucide-react";
import { blockDef, type BlockType } from "@/lib/automations/schema";

const ICONS: Record<string, LucideIcon> = {
  "clipboard-check": ClipboardCheck, "battery-charging": BatteryCharging, "user-plus": UserPlus, route: Route, "file-input": FileInput,
  "book-open": BookOpen, "mail-check": MailCheck, "hand-heart": HandHeart, "shopping-bag": ShoppingBag, tag: Tag, hand: Hand,
  mail: Mail, "message-square": MessageSquare, bell: Bell, hourglass: Hourglass, "alarm-clock": AlarmClock, split: Split, flag: Flag,
};

export function BlockIcon({ type, className }: { type: BlockType; className?: string }) {
  const Icon = ICONS[blockDef(type).icon] ?? Workflow;
  return <Icon className={className} aria-hidden />;
}
