"use client";

import { useEffect, useId, useRef, useState } from "react";
import { IconEye, IconEyeOff, IconLoader2 } from "@tabler/icons-react";
import { ClearButton } from "@/components/clear/button";
import { ClearField, ClearInput } from "@/components/clear/field";
import { cn } from "@/lib/utils";

export interface PdfPasswordLabels {
  title: string;
  body: string;
  label: string;
  show: string;
  hide: string;
  submit: string;
  submitting: string;
  cancel: string;
  wrong: string;
}

/**
 * The small form that asks for a protected PDF's password. The value lives only in
 * this input while the form is open and is cleared before the request is sent; the
 * caller owns the pending File and sends it again in the multipart body.
 */
export function PdfPasswordForm({
  fileName,
  wrong,
  busy,
  labels,
  onSubmit,
  onCancel,
  className,
}: {
  fileName: string;
  wrong: boolean;
  busy: boolean;
  labels: PdfPasswordLabels;
  onSubmit: (password: string) => void | Promise<void>;
  onCancel: () => void;
  className?: string;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, [wrong]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!password || busy) return;
    const value = password;
    setPassword("");
    setShow(false);
    await onSubmit(value);
  }

  function handleCancel() {
    setPassword("");
    setShow(false);
    onCancel();
  }

  const titleId = `${id}-title`;
  const inputId = `${id}-password`;

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      aria-labelledby={titleId}
      className={cn("flex flex-col gap-4 font-clear text-clear-ink", className)}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={titleId} className="m-0 text-lg font-bold">{labels.title}</h2>
        <p className="m-0 text-sm leading-relaxed text-clear-ink-2">{labels.body}</p>
        {fileName && <p className="m-0 truncate text-[13px] font-semibold text-clear-muted">{fileName}</p>}
      </div>

      <ClearField label={labels.label} htmlFor={inputId} error={wrong ? labels.wrong : undefined}>
        <div className="relative">
          <ClearInput
            ref={inputRef}
            id={inputId}
            name="password"
            type={show ? "text" : "password"}
            autoComplete="off"
            required
            value={password}
            disabled={busy}
            aria-invalid={wrong || undefined}
            onChange={(e) => setPassword(e.target.value)}
            className="pr-[52px]"
          />
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            disabled={busy}
            aria-label={show ? labels.hide : labels.show}
            aria-pressed={show}
            className="absolute top-1 right-1 inline-flex size-10 cursor-pointer items-center justify-center rounded-full text-clear-ink-2 transition-colors hover:bg-clear-line hover:text-clear-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            {show ? <IconEyeOff size={18} stroke={1.9} aria-hidden /> : <IconEye size={18} stroke={1.9} aria-hidden />}
          </button>
        </div>
      </ClearField>

      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <ClearButton type="button" variant="secondary" onClick={handleCancel} disabled={busy}>
          {labels.cancel}
        </ClearButton>
        <ClearButton type="submit" disabled={!password || busy}>
          {busy && <IconLoader2 className="animate-spin" aria-hidden />}
          {busy ? labels.submitting : labels.submit}
        </ClearButton>
      </div>
    </form>
  );
}
