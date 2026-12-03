import { ArrowDownRight, ArrowUpRight, type LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

// Number cards and panels shared by /dashboard/analytics and Steward Analytics.

type Kpi = { current: number; previous: number };

function Delta({ current, previous }: Kpi) {
  if (previous === 0 && current === 0) return <span className="text-xs text-muted-foreground">No change</span>;
  if (previous === 0) return <span className="text-xs text-muted-foreground">New this period</span>;
  const change = Math.round(((current - previous) / previous) * 100);
  const Icon = change >= 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {change >= 0 ? "+" : ""}
      {change}% vs previous
    </span>
  );
}

export function Stat({ label, kpi, icon: Icon, detail, format }: { label: string; kpi: Kpi; icon: LucideIcon; detail?: string; format?: (n: number) => string }) {
  return (
    <Card>
      <CardContent className="flex items-start justify-between p-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-muted-foreground">{label}</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">{format ? format(kpi.current) : kpi.current.toLocaleString()}</p>
          <p className="mt-1">
            <Delta {...kpi} />
          </p>
          {detail ? <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p> : null}
        </div>
        <div className="rounded-md bg-secondary p-2 text-primary">
          <Icon className="h-5 w-5" />
        </div>
      </CardContent>
    </Card>
  );
}

export function Panel({ title, description, children, className }: { title: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={cn("min-w-0", className)}>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{title}</CardTitle>
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
