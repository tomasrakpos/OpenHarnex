// Reusable UI primitive segmented; adjust its default appearance and behavior here.
// A few exclusive options in a row (off / low / medium / high). It is the site's liquid tab bar, so it looks and
// moves like every other switcher: one glass pill, one bubble that springs to the chosen option.
import * as React from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
}

interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: SegmentedOption<T>[];
  size?: "sm" | "md";
  className?: string;
  "aria-label": string;
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = "sm",
  className,
  ...aria
}: SegmentedProps<T>) {
  return (
    <Tabs value={value} onValueChange={(next) => onChange(next as T)}>
      <TabsList
        aria-label={aria["aria-label"]}
        className={cn(size === "md" && "[&_[role=tab]]:min-h-8! [&_[role=tab]]:text-[13px]!", className)}
      >
        {options.map((opt) => (
          <TabsTrigger key={opt.value} value={opt.value}>
            {opt.icon}
            {opt.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
