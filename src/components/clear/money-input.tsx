"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { CLEAR_INPUT_CLASS } from "@/components/clear/field";
import { currencySymbol, formatEur } from "@/lib/format";
import { formatMoneyInputWithCaret, hasMoneyExpression, parseMoneyInput, type MoneyInputOptions } from "@/lib/money-input";
import { MoneyText } from "@/components/clear/money";

const FIELD_BOX =
  "flex h-12 items-center gap-1.5 rounded-clear-row border-[1.5px] border-transparent bg-clear-tile px-4 transition-colors focus-within:border-clear-ink";
const FIELD_INPUT =
  "min-w-0 w-full flex-1 border-none bg-transparent p-0 font-clear text-[15px] font-extrabold tabular-nums text-clear-ink outline-none placeholder:font-semibold placeholder:text-clear-placeholder";

type MoneyTextInputProps = Omit<React.ComponentPropsWithRef<"input">, "type" | "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
  allowExpressions?: boolean;
  allowNegative?: boolean;
  maxDecimals?: number;
  canonicalOperators?: boolean;
  decimalCommaOnly?: boolean;
};

/**
 * A bare formatted money input for use inside a field shell (the Clear `MoneyInput` below
 * or any custom one). While typing in COP it groups thousands with dots and takes a
 * comma as the decimal separator; other currencies keep their old behaviour. The
 * stored state is the formatted text, which `parseMoneyInput` reads back.
 */
export function MoneyTextInput({
  value,
  onChange,
  allowExpressions = false,
  allowNegative = false,
  maxDecimals = 2,
  canonicalOperators = false,
  decimalCommaOnly = false,
  inputMode = "decimal",
  ...props
}: MoneyTextInputProps) {
  const formatOptions: MoneyInputOptions = { allowExpressions, allowNegative, maxDecimals, canonicalOperators, decimalCommaOnly };
  const displayValue = formatMoneyInputWithCaret(value, null, formatOptions).value;

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    const caret = e.target.selectionStart ?? raw.length;
    const { value: next, caret: nextCaret } = formatMoneyInputWithCaret(raw, caret, {
      ...formatOptions,
      previous: displayValue,
    });
    if (nextCaret != null) {
      e.target.value = next;
      if (document.activeElement === e.target) e.target.setSelectionRange(nextCaret, nextCaret);
    }
    if (next !== displayValue) onChange(next);
  }

  return (
    <input
      {...props}
      type="text"
      inputMode={inputMode}
      autoComplete="off"
      value={displayValue}
      onChange={handleChange}
    />
  );
}

/** `ClearInput` with the shared money formatting (the same visual shell as ClearInput). */
export function MoneyClearInput({ className, ...props }: MoneyTextInputProps) {
  return <MoneyTextInput className={cn(CLEAR_INPUT_CLASS, className)} {...props} />;
}

/**
 * The shared money field: currency sign, the formatted amount (sums and a leading minus
 * allowed) and, while a sum is being typed, what it comes to.
 */
export function MoneyInput({
  id,
  value,
  onChange,
  trailing,
  describedBy,
  className,
  allowExpressions = true,
  allowNegative = true,
  placeholder = "0,00",
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  trailing?: React.ReactNode;
  describedBy?: string;
  className?: string;
  allowExpressions?: boolean;
  allowNegative?: boolean;
  placeholder?: string;
}) {
  const result = hasMoneyExpression(value) ? parseMoneyInput(value, { allowExpressions, allowNegative }) : null;
  return (
    <div className={cn(FIELD_BOX, className)}>
      <span aria-hidden className="text-[15px] font-bold text-clear-muted">{currencySymbol()}</span>
      <MoneyTextInput
        id={id}
        value={value}
        onChange={onChange}
        allowExpressions={allowExpressions}
        allowNegative={allowNegative}
        placeholder={placeholder}
        aria-describedby={describedBy}
        className={FIELD_INPUT}
      />
      {result != null && <span className="shrink-0 text-[13px] font-semibold whitespace-nowrap text-clear-muted">= <MoneyText>{formatEur(result)}</MoneyText></span>}
      {trailing}
    </div>
  );
}
