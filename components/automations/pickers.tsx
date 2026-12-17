"use client";

import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

// Theme-matched pickers for the Automation Canvas (no native <select> or <datalist>,
// whose popups ignore light/dark mode and use the browser's blue highlight).

export type ChoiceOption = { value: string; label: string };
export type ChoiceGroup = { label: string; options: ChoiceOption[] };

// Radix Select forbids "" as an item value; map it to a sentinel so "None" options work.
const EMPTY = "__none__";
const toItem = (v: string) => (v === "" ? EMPTY : v);

export function Choice({ value, onChange, options, groups, placeholder, className, ariaLabel, disabled }: {
  value: string; onChange: (v: string) => void; options?: ChoiceOption[]; groups?: ChoiceGroup[];
  placeholder?: string; className?: string; ariaLabel?: string; disabled?: boolean;
}) {
  const shownGroups = (groups ?? []).filter((g) => g.options.length);
  // "" with no "" option means nothing chosen yet: Radix shows the placeholder for value "".
  const hasEmpty = [...(options ?? []), ...shownGroups.flatMap((g) => g.options)].some((o) => o.value === "");
  return (
    <Select value={value === "" && !hasEmpty ? "" : toItem(value)} onValueChange={(v) => onChange(v === EMPTY ? "" : v)} disabled={disabled}>
      <SelectTrigger className={cn("bg-background", className)} aria-label={ariaLabel}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className="max-h-80">
        {(options ?? []).map((o) => <SelectItem key={o.value} value={toItem(o.value)}>{o.label}</SelectItem>)}
        {shownGroups.map((g, i) => (
          <SelectGroup key={g.label}>
            {i > 0 || options?.length ? <SelectSeparator /> : null}
            <SelectLabel className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{g.label}</SelectLabel>
            {g.options.map((o) => <SelectItem key={o.value} value={toItem(o.value)}>{o.label}</SelectItem>)}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A text input with theme-matched suggestions (free text is still allowed). */
export function SuggestInput({ value, onChange, suggestions, placeholder, className, ariaLabel }: {
  value: string; onChange: (v: string) => void; suggestions: string[]; placeholder?: string; className?: string; ariaLabel?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const q = value.trim().toLowerCase();
  const matches = suggestions.filter((s) => s.toLowerCase() !== q && (!q || s.toLowerCase().includes(q))).slice(0, 8);
  const show = open && matches.length > 0;

  function pick(s: string) {
    onChange(s);
    setOpen(false);
    setActive(-1);
  }

  return (
    <div className="relative">
      <Input
        value={value}
        placeholder={placeholder}
        className={className}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={show}
        aria-controls={id}
        aria-autocomplete="list"
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(-1); }}
        onKeyDown={(e) => {
          if (!show) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (a + 1) % matches.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (a <= 0 ? matches.length - 1 : a - 1)); }
          else if (e.key === "Enter" && active >= 0) { e.preventDefault(); pick(matches[active]); }
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {show ? (
        <ul id={id} role="listbox" className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {matches.map((s, i) => (
            <li key={s} role="option" aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); pick(s); }}
              onMouseEnter={() => setActive(i)}
              className={cn("cursor-default truncate rounded-sm px-2 py-1.5 text-sm", i === active && "bg-accent text-accent-foreground")}>
              {s}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
