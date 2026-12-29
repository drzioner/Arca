"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { IconLink, IconShieldCheck } from "@tabler/icons-react";
import { ClearButton } from "@/components/clear/button";
import { ClearChip } from "@/components/clear/chip";
import { IconTile } from "@/components/clear/icon-tile";
import { SettingsNotice } from "@/components/settings/settings-ui";

interface OidcStatus {
  enabled: boolean;
  displayName: string;
  linked: boolean;
  linkedEmail: string | null;
  linkedAt: string | null;
}

const subscribeToLocation = () => () => {};
const readOidcNotice = () =>
  typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("oidc");
const readServerNotice = () => null;

const NOTICE_KEYS: Record<string, string> = {
  linked: "noticeLinked",
  already_linked: "noticeAlreadyLinked",
  expired: "noticeExpired",
  error: "noticeError",
  forbidden: "noticeForbidden",
};

/** Settings › Security: link or unlink the signed-in account with the configured OIDC
 *  provider. Renders nothing when OIDC is off, so Settings stays uncluttered. */
export function OidcSectionContent() {
  const t = useTranslations("settings.oidc");
  const [status, setStatus] = useState<OidcStatus | null>(null);
  const [busy, setBusy] = useState<"link" | "unlink" | null>(null);
  const [failed, setFailed] = useState<"link" | "unlink" | null>(null);
  const oidcNotice = useSyncExternalStore(subscribeToLocation, readOidcNotice, readServerNotice);

  useEffect(() => {
    let alive = true;
    fetch("/api/auth/oidc/status", { headers: { accept: "application/json" } })
      .then((response) => (response.ok ? (response.json() as Promise<OidcStatus>) : null))
      .then((body) => {
        if (alive) setStatus(body);
      })
      .catch(() => {
        if (alive) setStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!status || !status.enabled) return null;

  const provider = status.displayName;
  const noticeKey = oidcNotice ? NOTICE_KEYS[oidcNotice] : undefined;

  async function link() {
    setBusy("link");
    setFailed(null);
    try {
      const response = await fetch("/api/auth/oidc/link", { method: "POST" });
      if (!response.ok) throw new Error(`Link failed: ${response.status}`);
      const body = (await response.json()) as { url?: string };
      if (!body.url) throw new Error("Missing authorization URL");
      window.location.assign(body.url);
    } catch {
      setFailed("link");
      setBusy(null);
    }
  }

  async function unlink() {
    setBusy("unlink");
    setFailed(null);
    try {
      const response = await fetch("/api/auth/oidc/link", { method: "DELETE" });
      if (!response.ok) throw new Error(`Unlink failed: ${response.status}`);
      setStatus((previous) =>
        previous ? { ...previous, linked: false, linkedEmail: null, linkedAt: null } : previous,
      );
    } catch {
      setFailed("unlink");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="flex flex-col gap-3 font-clear text-clear-ink">
      <h3 className="m-0 text-[15px] font-bold">{t("title", { provider })}</h3>
      {noticeKey && (
        <SettingsNotice tone={oidcNotice === "linked" ? "success" : "error"}>
          {t(noticeKey, { provider })}
        </SettingsNotice>
      )}
      <div className="flex flex-col gap-3 rounded-clear-tile bg-clear-tile px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-3.5">
          <IconTile tone={status.linked ? "mint" : "neutral"}>
            <IconShieldCheck stroke={1.9} />
          </IconTile>
          <span className="flex min-w-0 flex-[1_1_10rem] flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-bold">{provider}</span>
              <ClearChip tone={status.linked ? "mint" : "neutral"}>
                {status.linked ? t("linked") : t("unlinked")}
              </ClearChip>
            </span>
            {status.linked && status.linkedEmail ? (
              <span className="truncate text-[13px] text-clear-muted">{status.linkedEmail}</span>
            ) : (
              !status.linked && <span className="text-[13px] text-clear-muted">{t("description")}</span>
            )}
          </span>
          {status.linked ? (
            <ClearButton size="sm" variant="surface" onClick={unlink} disabled={busy !== null}>
              {busy === "unlink" ? t("unlinking") : t("unlink")}
            </ClearButton>
          ) : (
            <ClearButton size="sm" variant="primary" onClick={link} disabled={busy !== null}>
              <IconLink aria-hidden stroke={2} />
              {busy === "link" ? t("linking") : t("link", { provider })}
            </ClearButton>
          )}
        </div>
        {failed && <SettingsNotice>{failed === "link" ? t("linkFailed") : t("unlinkFailed")}</SettingsNotice>}
      </div>
    </section>
  );
}
