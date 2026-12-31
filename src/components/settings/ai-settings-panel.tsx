"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import {
  IconCalendarStats,
  IconSpeakerphone,
  IconExternalLink,
  IconList,
  IconPlugConnected,
  IconReceipt,
  IconReportAnalytics,
  IconSparkles,
  IconTag,
} from "@tabler/icons-react";
import { ClearField, ClearInput } from "@/components/clear/field";
import { clearButtonVariants } from "@/components/clear/button-variants";
import { Segmented } from "@/components/clear/segmented";
import { ClearSelect } from "@/components/settings/accounts/clear-select";
import { SettingsNotice, SettingsSwitchRow } from "@/components/settings/settings-ui";
import { AnchoredTip } from "@/components/anchored-tip";
import {
  getAiSettingsAction,
  listAiModelsAction,
  saveAiSettingsAction,
  testAiConnectionAction,
} from "@/app/actions/ai";
import {
  AI_FEATURE_KEYS,
  AI_FEATURE_META,
  CLOUDFLARE_DEFAULT_MODEL,
  CLOUDFLARE_MODELS,
  cloudflareBaseUrl,
  isCloudflareAccountId,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_DEFAULT_MODEL,
  OPENCODE_GO_ZDR_MODEL_IDS,
  OPENCODE_GO_ZDR_MODELS,
  isRemoteHostUrl,
  isRemoteProvider,
  resolveAiFeatureEnabled,
  type AiFeatureKey,
  type AiProvider,
  type AiSettingsView,
} from "@/lib/ai-shared";

type Status = { tone: "success" | "error"; text: string } | null;

const FEATURE_ICON: Record<AiFeatureKey, React.ComponentType<{ stroke?: number }>> = {
  categories: IconTag,
  summary: IconReportAnalytics,
  monthlyReview: IconCalendarStats,
  phoneAds: IconSpeakerphone,
  receiptNames: IconReceipt,
};

/**
 * Settings › AI: pick ONE provider for the whole app — Google Gemini (a free API key from
 * Google AI Studio), OpenCode Go (remote cloud preset using only zero-data-retention
 * models), Cloudflare Workers AI (account ID and API token), or a local server that speaks the OpenAI API (Ollama, LM Studio, …) — switch
 * the AI features on individually, and test the connection. Saved keys never come back
 * to the browser, only their last four characters. Receipt scanning always uses the local
 * server's vision model, so photos never leave the server.
 * Admin-only to change (app-wide, and it makes the server call out): everyone else sees
 * the current provider and state with the controls disabled.
 */
export function AiSettingsPanel({ canManage }: { canManage: boolean }) {
  const t = useTranslations("aiSettings");
  const ids = useId();
  const [saved, setSaved] = useState<AiSettingsView | null>(null);
  const [provider, setProvider] = useState<AiProvider>("gemini");
  const [enabled, setEnabled] = useState(false);
  // Gemini
  const [keyInput, setKeyInput] = useState("");
  const [model, setModel] = useState<string>("");
  const [models, setModels] = useState<string[]>([]);
  // OpenCode Go
  const [opencodeKeyInput, setOpencodeKeyInput] = useState("");
  const [opencodeModel, setOpencodeModel] = useState<string>(OPENCODE_GO_DEFAULT_MODEL);
  // Cloudflare Workers AI
  const [accountId, setAccountId] = useState("");
  const [cloudflareKeyInput, setCloudflareKeyInput] = useState("");
  const [cloudflareModelId, setCloudflareModelId] = useState(CLOUDFLARE_DEFAULT_MODEL);
  // Local server
  const [baseUrl, setBaseUrl] = useState("");
  const [localModel, setLocalModel] = useState("");
  const [visionModel, setVisionModel] = useState("");
  const [localKeyInput, setLocalKeyInput] = useState("");
  const [localModels, setLocalModels] = useState<string[] | null>(null);
  // Per-feature switches: null follows the current provider's default (merchant-sending
  // features are OFF by default on remote providers).
  const [featureOverrides, setFeatureOverrides] = useState<Record<AiFeatureKey, boolean | null>>({
    categories: null,
    summary: null,
    monthlyReview: null,
    phoneAds: null,
    receiptNames: null,
  });
  const [busy, setBusy] = useState<"save" | "test" | "models" | null>(null);
  const [status, setStatus] = useState<Status>(null);

  const errorText = (error: string, on: AiProvider = provider) => {
    if (on === "opencode" && t.has(`opencode.errors.${error}`)) return t(`opencode.errors.${error}`);
    if (on === "cloudflare" && t.has(`cloudflare.errors.${error}`)) return t(`cloudflare.errors.${error}`);
    if (on === "local" && t.has(`local.errors.${error}`)) return t(`local.errors.${error}`);
    return t.has(`errors.${error}`) ? t(`errors.${error}`) : t("errors.unavailable");
  };

  async function loadModels(apiKey?: string) {
    setBusy("models");
    const result = await listAiModelsAction({ provider: "gemini", apiKey }).catch(() => ({ error: "unavailable" as const }));
    setBusy(null);
    if ("models" in result) setModels(result.models);
    else setStatus({ tone: "error", text: errorText(result.error, "gemini") });
  }

  async function loadLocalModels(input?: { baseUrl: string; apiKey: string }) {
    setBusy("models");
    setStatus(null);
    const result = await listAiModelsAction({ provider: "local", ...input }).catch(() => ({ error: "unavailable" as const }));
    setBusy(null);
    if ("models" in result) {
      setLocalModels(result.models);
      if (result.models.length === 0) setStatus({ tone: "error", text: t("local.noModels") });
    } else {
      // The typed fallback takes over: the fields stay plain text inputs.
      setLocalModels(null);
      setStatus({ tone: "error", text: errorText(result.error, "local") });
    }
  }

  useEffect(() => {
    let cancelled = false;
    getAiSettingsAction().then((view) => {
      if (cancelled || "error" in view) return;
      setSaved(view);
      setProvider(view.provider);
      setEnabled(view.enabled);
      setModel(view.gemini.model ?? "");
      setBaseUrl(view.local.baseUrl ?? "");
      setLocalModel(view.local.model ?? "");
      setVisionModel(view.local.visionModel ?? "");
      setOpencodeModel(view.opencode.model || OPENCODE_GO_DEFAULT_MODEL);
      setAccountId(view.cloudflare.accountId ?? "");
      setCloudflareModelId(view.cloudflare.model);
      setFeatureOverrides(view.featureOverrides);
      // Listing models calls out, which only an admin may make the server do.
      if (!canManage) return;
      if (view.provider === "gemini" && view.gemini.hasKey) void loadModels();
      if (view.provider === "local" && view.local.baseUrl) void loadLocalModels();
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on open
  }, []);

  const typedKey = keyInput.trim();
  const typedLocalKey = localKeyInput.trim();
  const typedOpencodeKey = opencodeKeyInput.trim();
  const hasKey = !!typedKey || !!saved?.gemini.hasKey;
  const hasOpencodeKey = !!typedOpencodeKey || !!saved?.opencode.hasKey;
  const typedCloudflareKey = cloudflareKeyInput.trim();
  const typedAccountId = accountId.trim();
  const badAccountId = !!typedAccountId && !isCloudflareAccountId(typedAccountId);
  const cloudflareReady = isCloudflareAccountId(typedAccountId) && (!!typedCloudflareKey || !!saved?.cloudflare.hasKey);
  const localReady = !!baseUrl.trim() && !!localModel.trim();
  const ready = provider === "local" ? localReady : provider === "opencode" ? hasOpencodeKey && !!opencodeModel.trim() : provider === "cloudflare" ? cloudflareReady : hasKey;
  const isRemote = isRemoteProvider(provider) || (provider === "local" && isRemoteHostUrl(baseUrl.trim()));
  // The current form, for "Load models" and "Test connection" before it is saved.
  const localInput = { baseUrl: baseUrl.trim(), apiKey: typedLocalKey };

  const effectiveFeature = (key: AiFeatureKey) => {
    const override = featureOverrides[key];
    const stored = override === true ? "1" : override === false ? "0" : null;
    return resolveAiFeatureEnabled(key, stored, isRemote);
  };

  function switchProvider(next: AiProvider) {
    const nextRemote = isRemoteProvider(next) || (next === "local" && isRemoteHostUrl(baseUrl.trim()));
    if ((!isRemote && nextRemote) || (next === "cloudflare" && saved?.provider !== "cloudflare")) {
      setFeatureOverrides((prev) => {
        const updated = { ...prev };
        for (const key of AI_FEATURE_KEYS) {
          if (AI_FEATURE_META[key].sendsMerchantNames) updated[key] = null;
        }
        return updated;
      });
    }
    setProvider(next);
    setStatus(null);
    if (next === "local" && localModels === null && baseUrl.trim()) void loadLocalModels(localInput);
    if (next === "gemini" && models.length === 0 && hasKey) void loadModels(typedKey || undefined);
  }

  async function save(next?: { removeKey: AiProvider }) {
    setBusy("save");
    setStatus(null);
    const removeGemini = next?.removeKey === "gemini";
    const removeLocal = next?.removeKey === "local";
    const removeOpencode = next?.removeKey === "opencode";
    const removeCloudflare = next?.removeKey === "cloudflare";
    const result = await saveAiSettingsAction({
      provider,
      enabled: enabled && !(removeGemini && provider === "gemini") && !(removeOpencode && provider === "opencode") && !(removeCloudflare && provider === "cloudflare") && ready,
      gemini: { apiKey: removeGemini ? null : typedKey || undefined, model: model || null },
      local: {
        baseUrl: baseUrl.trim() || null,
        model: localModel.trim() || null,
        visionModel: visionModel.trim() || null,
        apiKey: removeLocal ? null : typedLocalKey || undefined,
      },
      opencode: {
        apiKey: removeOpencode ? null : typedOpencodeKey || undefined,
        model: opencodeModel || OPENCODE_GO_DEFAULT_MODEL,
      },
      cloudflare: {
        // Saving another provider must not trip over a half-typed account ID.
        accountId: badAccountId && provider !== "cloudflare" ? undefined : typedAccountId || null,
        apiKey: removeCloudflare ? null : typedCloudflareKey || undefined,
        model: cloudflareModelId,
      },
      features: featureOverrides,
    }).catch(() => ({ error: "unavailable" as const }));
    setBusy(null);
    if ("error" in result) {
      setStatus({ tone: "error", text: errorText(result.error) });
      return;
    }
    setSaved(result);
    setEnabled(result.enabled);
    setBaseUrl(result.local.baseUrl ?? "");
    setOpencodeModel(result.opencode.model || OPENCODE_GO_DEFAULT_MODEL);
    setFeatureOverrides(result.featureOverrides);
    setAccountId(result.cloudflare.accountId ?? "");
    setCloudflareModelId(result.cloudflare.model);
    setCloudflareKeyInput("");
    setKeyInput("");
    setLocalKeyInput("");
    setOpencodeKeyInput("");
    if (removeGemini) setModels([]);
    setStatus({
      tone: "success",
      text: removeGemini ? t("keyRemoved") : removeLocal ? t("local.keyRemoved") : removeOpencode ? t("opencode.keyRemoved") : removeCloudflare ? t("cloudflare.keyRemoved") : t("saved"),
    });
  }

  async function test() {
    setBusy("test");
    setStatus(null);
    const result = await testAiConnectionAction(
      provider === "local"
        ? { provider: "local", ...localInput, model: localModel.trim() || null }
        : provider === "opencode"
          ? { provider: "opencode", apiKey: typedOpencodeKey || undefined, model: opencodeModel || OPENCODE_GO_DEFAULT_MODEL }
          : provider === "cloudflare"
            ? { provider: "cloudflare", accountId: typedAccountId || undefined, apiKey: typedCloudflareKey || undefined, model: cloudflareModelId }
            : { provider: "gemini", apiKey: typedKey || undefined, model: model || null },
    ).catch(() => ({ error: "unavailable" as const }));
    setBusy(null);
    if (!("ok" in result)) {
      setStatus({ tone: "error", text: errorText(result.error) });
      return;
    }
    const text = result.model
      ? t("testOkModel", { model: result.model })
      : result.modelCount != null
        ? t("local.testOkList", { count: result.modelCount })
        : t("testOk");
    setStatus({ tone: "success", text });
    if (provider === "local" && localModels === null) void loadLocalModels(localInput);
  }

  if (!saved) return <p role="status" className="px-4 pt-4 font-clear text-sm text-clear-muted">{t("loading")}</p>;

  /** A model field: a list once the server sent one, a typed name otherwise. */
  const modelField = (field: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void; empty: string }) => (
    <div className="flex flex-col gap-1.5">
      {localModels && localModels.length > 0 ? (
        <>
          <span id={field.id} className="text-[13px] font-bold text-clear-ink-2">{field.label}</span>
          <ClearSelect
            value={field.value}
            onChange={field.onChange}
            ariaLabelledBy={field.id}
            options={[
              { value: "", label: field.empty },
              ...(field.value && !localModels.includes(field.value) ? [{ value: field.value, label: field.value }] : []),
              ...localModels.map((m) => ({ value: m, label: m })),
            ]}
          />
        </>
      ) : (
        <>
          <label htmlFor={field.id} className="text-[13px] font-bold text-clear-ink-2">{field.label}</label>
          <ClearInput
            id={field.id}
            autoComplete="off"
            spellCheck={false}
            value={field.value}
            onChange={(e) => field.onChange(e.target.value)}
            placeholder={t("local.modelPlaceholder")}
            className="font-semibold"
          />
        </>
      )}
      <span className="text-[13px] text-clear-muted">{field.hint}</span>
    </div>
  );

  const canTest = provider === "local" ? !!baseUrl.trim() : provider === "opencode" ? hasOpencodeKey : provider === "cloudflare" ? cloudflareReady : hasKey;
  const opencodeOptions = [
    ...(opencodeModel && !OPENCODE_GO_ZDR_MODEL_IDS.includes(opencodeModel)
      ? [{ value: opencodeModel, label: t("opencode.customSavedModel", { model: opencodeModel }) }]
      : []),
    ...OPENCODE_GO_ZDR_MODELS.map((m) => ({ value: m.id, label: t(`opencode.models.${m.noteKey}`) })),
  ];

  return (
    // A disabled fieldset turns off every input and button inside for non-admins.
    <fieldset disabled={!canManage} className="m-0 flex min-w-0 flex-col gap-5 border-0 px-4 pt-2 pb-2 font-clear text-clear-ink">
      {!canManage && <SettingsNotice tone="info">{t("adminOnly")}</SettingsNotice>}
      <div data-tip-anchor="aiProvider" className="self-start">
        <Segmented<AiProvider>
          label={t("provider")}
          surface="tile"
          // Four names never fit one line in the dialog: two by two.
          className="grid w-full grid-cols-2 rounded-clear-tile [&>*]:h-auto [&>*]:min-h-11 [&>*]:rounded-clear-row [&>*]:px-2 [&>*]:py-1.5 [&>*]:text-center [&>*]:leading-tight [&>*]:min-w-0 [&>*]:whitespace-normal [&>*]:break-words"
          value={provider}
          onChange={switchProvider}
          items={[
            { value: "gemini", label: t("providers.gemini") },
            { value: "opencode", label: t("providers.opencode") },
            { value: "cloudflare", label: t("providers.cloudflare") },
            { value: "local", label: t("providers.local") },
          ]}
        />
      </div>
      <AnchoredTip id="aiProvider" anchor="aiProvider" active={canManage} />

      <SettingsSwitchRow
        icon={<IconSparkles stroke={2} />}
        label={t("enable")}
        hint={
          ready
            ? t("enableHint")
            : provider === "local"
              ? t("local.enableNeedsServer")
              : provider === "opencode"
                ? t("opencode.enableNeedsKey")
                : provider === "cloudflare"
                  ? t("cloudflare.enableNeedsKey")
                  : t("enableNeedsKey")
        }
        checked={enabled && ready}
        onCheckedChange={setEnabled}
        disabled={!ready}
      />

      {provider === "gemini" && (
        <>
          <ClearField
            label={t("key")}
            htmlFor={`${ids}-key`}
            hint={
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-clear-ink-2 underline">
                {t("keyHelp")}
                <IconExternalLink aria-hidden size={14} stroke={2} />
              </a>
            }
          >
            <div className="flex gap-2">
              <ClearInput
                id={`${ids}-key`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                onBlur={() => typedKey && void loadModels(typedKey)}
                placeholder={saved.gemini.hasKey ? t("keySaved", { last: saved.gemini.keyHint ?? "" }) : t("keyPlaceholder")}
                className="min-w-0 flex-1 font-semibold"
              />
              {saved.gemini.hasKey && !typedKey && (
                <button type="button" onClick={() => void save({ removeKey: "gemini" })} disabled={busy != null} className={clearButtonVariants({ variant: "secondary", size: "lg" })}>
                  {t("removeKey")}
                </button>
              )}
            </div>
          </ClearField>

          <div className="flex flex-col gap-1.5">
            <span id={`${ids}-model`} className="text-[13px] font-bold text-clear-ink-2">{t("model")}</span>
            <ClearSelect
              value={model}
              onChange={setModel}
              ariaLabelledBy={`${ids}-model`}
              options={[
                { value: "", label: t("modelAuto") },
                ...(model && !models.includes(model) ? [{ value: model, label: model }] : []),
                ...models.map((m) => ({ value: m, label: m })),
              ]}
            />
            <span className="text-[13px] text-clear-muted">{busy === "models" ? t("modelsLoading") : t("modelHint")}</span>
          </div>

          <SettingsNotice tone="warning">{t("privacy")}</SettingsNotice>
          <p className="m-0 text-[13px] text-clear-muted">{t("receiptsOnLocal")}</p>
        </>
      )}

      {provider === "opencode" && (
        <>
          <ClearField label={t("opencode.endpoint")} htmlFor={`${ids}-opencode-url`} hint={t("opencode.endpointHint")}>
            <ClearInput
              id={`${ids}-opencode-url`}
              readOnly
              value={OPENCODE_GO_BASE_URL}
              className="font-mono text-[13px] font-semibold text-clear-ink-2"
            />
          </ClearField>

          <ClearField label={t("opencode.key")} htmlFor={`${ids}-opencode-key`} hint={t("opencode.keyHint")}>
            <div className="flex gap-2">
              <ClearInput
                id={`${ids}-opencode-key`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={opencodeKeyInput}
                onChange={(e) => setOpencodeKeyInput(e.target.value)}
                placeholder={saved.opencode.hasKey ? t("keySaved", { last: saved.opencode.keyHint ?? "" }) : t("opencode.keyPlaceholder")}
                className="min-w-0 flex-1 font-semibold"
              />
              {saved.opencode.hasKey && !typedOpencodeKey && (
                <button type="button" onClick={() => void save({ removeKey: "opencode" })} disabled={busy != null} className={clearButtonVariants({ variant: "secondary", size: "lg" })}>
                  {t("removeKey")}
                </button>
              )}
            </div>
          </ClearField>

          <div className="flex flex-col gap-1.5">
            <span id={`${ids}-opencode-model`} className="text-[13px] font-bold text-clear-ink-2">{t("model")}</span>
            <ClearSelect
              value={opencodeModel}
              onChange={setOpencodeModel}
              ariaLabelledBy={`${ids}-opencode-model`}
              options={opencodeOptions}
            />
            <span className="text-[13px] text-clear-muted">{t("opencode.zdrHint")}</span>
          </div>

          <SettingsNotice tone="warning">{t("opencode.privacy")}</SettingsNotice>
          <p className="m-0 text-[13px] text-clear-muted">{t("receiptsOnLocal")}</p>
        </>
      )}

      {provider === "cloudflare" && (
        <>
          <ClearField
            label={t("cloudflare.accountId")}
            htmlFor={`${ids}-cloudflare-account`}
            hint={badAccountId ? <span role="alert" className="text-clear-negative">{t("cloudflare.errors.badAccountId")}</span> : t("cloudflare.accountIdHint")}
          >
            <ClearInput
              id={`${ids}-cloudflare-account`}
              autoComplete="off"
              spellCheck={false}
              maxLength={32}
              aria-invalid={badAccountId}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="font-mono text-[13px] font-semibold"
            />
          </ClearField>

          <ClearField
            label={t("cloudflare.key")}
            htmlFor={`${ids}-cloudflare-key`}
            hint={
              <>
                {t("cloudflare.keyHint")}{" "}
                <a href="https://dash.cloudflare.com/?to=/:account/ai/workers-ai" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-clear-ink-2 underline">
                  {t("cloudflare.dashboard")}
                  <IconExternalLink aria-hidden size={14} stroke={2} />
                </a>
              </>
            }
          >
            <div className="flex gap-2">
              <ClearInput
                id={`${ids}-cloudflare-key`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={cloudflareKeyInput}
                onChange={(e) => setCloudflareKeyInput(e.target.value)}
                placeholder={saved.cloudflare.hasKey ? t("keySaved", { last: saved.cloudflare.keyHint ?? "" }) : t("cloudflare.keyPlaceholder")}
                className="min-w-0 flex-1 font-semibold"
              />
              {saved.cloudflare.hasKey && !typedCloudflareKey && (
                <button type="button" onClick={() => void save({ removeKey: "cloudflare" })} disabled={busy != null} className={clearButtonVariants({ variant: "secondary", size: "lg" })}>
                  {t("removeKey")}
                </button>
              )}
            </div>
          </ClearField>

          <ClearField label={t("cloudflare.endpoint")} htmlFor={`${ids}-cloudflare-url`} hint={t("cloudflare.endpointHint")}>
            <ClearInput
              id={`${ids}-cloudflare-url`}
              readOnly
              value={cloudflareBaseUrl(isCloudflareAccountId(typedAccountId) ? typedAccountId : "{accountId}")}
              className="font-mono text-[13px] font-semibold text-clear-ink-2"
            />
          </ClearField>

          <div className="flex flex-col gap-1.5">
            <span id={`${ids}-cloudflare-model`} className="text-[13px] font-bold text-clear-ink-2">{t("model")}</span>
            <ClearSelect
              value={cloudflareModelId}
              onChange={setCloudflareModelId}
              ariaLabelledBy={`${ids}-cloudflare-model`}
              options={CLOUDFLARE_MODELS.map((m) => ({ value: m.id, label: t(`cloudflare.models.${m.noteKey}`) }))}
            />
          </div>

          <SettingsNotice tone="warning">{t("cloudflare.privacy")}</SettingsNotice>
          <p className="m-0 text-[13px] text-clear-muted">{t("receiptsOnLocal")}</p>
        </>
      )}

      {provider === "local" && (
        <>
          <ClearField label={t("local.address")} htmlFor={`${ids}-address`} hint={t("local.addressHint")}>
            <div className="flex gap-2">
              <ClearInput
                id={`${ids}-address`}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={t("local.addressPlaceholder")}
                className="min-w-0 flex-1 font-semibold"
              />
              <button
                type="button"
                onClick={() => void loadLocalModels(localInput)}
                disabled={!baseUrl.trim() || busy != null}
                className={clearButtonVariants({ variant: "secondary", size: "lg" })}
              >
                <IconList aria-hidden />
                {busy === "models" ? t("local.loadingModels") : t("local.loadModels")}
              </button>
            </div>
          </ClearField>

          {modelField({
            id: `${ids}-local-model`,
            label: t("model"),
            hint: localModels && localModels.length > 0 ? t("local.modelHint") : t("local.modelTypedHint"),
            value: localModel,
            onChange: setLocalModel,
            empty: t("local.modelChoose"),
          })}

          {modelField({
            id: `${ids}-vision-model`,
            label: t("local.visionModel"),
            hint: t("local.visionModelHint"),
            value: visionModel,
            onChange: setVisionModel,
            empty: t("local.visionModelNone"),
          })}

          <ClearField label={t("local.key")} htmlFor={`${ids}-local-key`} hint={t("local.keyHint")}>
            <div className="flex gap-2">
              <ClearInput
                id={`${ids}-local-key`}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={localKeyInput}
                onChange={(e) => setLocalKeyInput(e.target.value)}
                placeholder={saved.local.hasKey ? t("keySaved", { last: saved.local.keyHint ?? "" }) : t("local.keyPlaceholder")}
                className="min-w-0 flex-1 font-semibold"
              />
              {saved.local.hasKey && !typedLocalKey && (
                <button type="button" onClick={() => void save({ removeKey: "local" })} disabled={busy != null} className={clearButtonVariants({ variant: "secondary", size: "lg" })}>
                  {t("removeKey")}
                </button>
              )}
            </div>
          </ClearField>

          <SettingsNotice tone={isRemote ? "warning" : "info"}>
            {isRemote ? t("local.privacyRemote") : t("local.privacy")}
          </SettingsNotice>
        </>
      )}

      <div className="flex flex-col gap-2.5 border-t border-clear-line pt-4">
        <div className="flex flex-col gap-0.5">
          <h3 className="m-0 text-[15px] font-bold">{t("features.title")}</h3>
          <p className="m-0 text-[13px] text-clear-muted">
            {isRemote ? t("features.subtitleRemote") : t("features.subtitleLocal")}
          </p>
        </div>
        {AI_FEATURE_KEYS.map((key) => {
          const Icon = FEATURE_ICON[key];
          const sendsMerchants = AI_FEATURE_META[key].sendsMerchantNames;
          return (
            <SettingsSwitchRow
              key={key}
              icon={<Icon stroke={2} />}
              label={t(`features.${key}.label`)}
              hint={
                isRemote && sendsMerchants
                  ? `${t(`features.${key}.sends`)} ${t("features.remoteDefaultOff")}`
                  : t(`features.${key}.sends`)
              }
              checked={effectiveFeature(key)}
              onCheckedChange={(checked) => setFeatureOverrides((prev) => ({ ...prev, [key]: checked }))}
              disabled={!enabled || !ready}
            />
          );
        })}
      </div>

      {status && <SettingsNotice tone={status.tone}>{status.text}</SettingsNotice>}

      <div className="flex flex-wrap justify-end gap-2.5">
        <button
          type="button"
          onClick={test}
          disabled={!canTest || busy != null}
          className={clearButtonVariants({ variant: "secondary" })}
        >
          <IconPlugConnected aria-hidden />
          {busy === "test" ? t("testing") : t("test")}
        </button>
        <button type="button" onClick={() => void save()} disabled={busy != null} className={clearButtonVariants()}>
          {busy === "save" ? t("saving") : t("save")}
        </button>
      </div>
    </fieldset>
  );
}
