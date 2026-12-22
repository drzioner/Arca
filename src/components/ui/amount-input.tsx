"use client";

import { cn } from "@/lib/utils";
import { MoneyTextInput } from "@/components/clear/money-input";
import type { ComponentProps } from "react";

// Kept for any older call site: the shared formatted money input with the amount style.
export function AmountInput({ className, value, onChange, ...props }: Omit<ComponentProps<typeof MoneyTextInput>, "onChange" | "value"> & { value?: string; onChange?: (value: string) => void }) {
  return (
    <MoneyTextInput
      {...props}
      value={value ?? ""}
      onChange={(v) => onChange?.(v)}
      className={cn("font-bold tracking-[-0.02em] tabular-nums", className)}
    />
  );
}
