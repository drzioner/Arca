import { getTranslations } from "next-intl/server";
import { IconHome } from "@tabler/icons-react";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { ReceiptIllustration, StatusCard } from "@/components/clear/status-card";

export default async function NotFound() {
  const t = await getTranslations("statusPages.notFound");

  return (
    <StatusCard
      illustration={<ReceiptIllustration badge="question" />}
      title={t("title")}
      body={t("body")}
      actions={
        // Not a Link: this page can be under a public path, whose layout has neither the
        // app's messages nor its onboarding check. A full load brings both.
        // oxlint-disable-next-line next/no-html-link-for-pages
        <a href="/" className={clearButtonVariants({ variant: "primary", size: "lg" })}>
          <IconHome stroke={2} aria-hidden />
          {t("backHome")}
        </a>
      }
    />
  );
}
