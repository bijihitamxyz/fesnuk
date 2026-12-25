"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  CornerDownRight,
  Image as ImageIcon,
  ListFilter,
  Loader2,
  MapPin,
  MessageSquare,
  PenSquare,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import type {
  AutoPostCaptionStyle,
  AutoPostCategory,
  AutoPostHistoryRow,
  AutoPostImageProvider,
  AutoPostImageStyle,
  AutoReplySource,
  RepliedCommentRow,
  RepliedCommentStatus,
} from "@/db/schema";
import {
  AUTO_POST_CAPTION_STYLE_OPTIONS,
  AUTO_POST_IMAGE_STYLE_OPTIONS,
  cloneDefaultAutoPostCategories,
  createCustomCategoryId,
  isDefaultAutoPostCategoryId,
  normalizeCategoryKeywords,
} from "@/lib/autopost-config";

interface AutoPostSettingsDto {
  autoPostEnabled: boolean;
  autoPostLocation: string;
  autoPostCategories: AutoPostCategory[];
  autoPostCaptionStyle: AutoPostCaptionStyle;
  autoPostImageStyle: AutoPostImageStyle;
  autoPostGroupUrls: string;
  autoPostCooldownMinHours: number;
  autoPostCooldownMaxHours: number;
  autoPostImageProvider: AutoPostImageProvider;
  hasImageApiKey: boolean;
  imageApiKeyMasked: string;
  autoPostImageBaseUrl: string;
  autoPostImageModel: string;
  autoPostNextRunAt: number | null;
  autoPostTriggerNow: boolean;
  autoReplyEnabled: boolean;
  autoReplySource: AutoReplySource;
  autoReplyMaxPostAgeHours: number;
  autoReplyPollMinMinutes: number;
  autoReplyPollMaxMinutes: number;
  autoReplyDelayMinMinutes: number;
  autoReplyDelayMaxMinutes: number;
  autoReplyMaxPerHour: number;
  autoReplyMaxPerDay: number;
  autoReplyLikeOnlyChance: number;
  autoReplyActiveStartHour: number;
  autoReplyActiveEndHour: number;
}

interface AutoReplyQuotaSummaryDto {
  repliedThisHour: number;
  repliedToday: number;
  queuedCount: number;
  hourlyLimit: number;
  dailyLimit: number;
}

interface AutoReplyListPayload {
  items: RepliedCommentRow[];
  repliedThisHour: number;
  repliedToday: number;
  queuedCount: number;
  summary?: AutoReplyQuotaSummaryDto;
  serverTimeIso: string;
}

type ActiveAutoPostTab = "post" | "reply";

interface ImageModelsFetchState {
  type: "ok" | "err";
  text: string;
}

interface ImageApiTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
  modelFound: boolean;
}

interface AutoPostPayload {
  settings: AutoPostSettingsDto;
  history: AutoPostHistoryRow[];
  serverTimeIso: string;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatCountdownLabel(
  nextRunAtMs: number | null,
  nowMs: number
): string | null {
  if (!nextRunAtMs || !Number.isFinite(nextRunAtMs)) return null;
  const diffMs = nextRunAtMs - nowMs;
  const targetClock = new Date(nextRunAtMs).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });

  if (diffMs <= 0) {
    return `${targetClock} (segera mulai)`;
  }

  const totalMin = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  const durationLabel =
    hours > 0 ? (mins > 0 ? `${hours}j ${mins}m` : `${hours}j`) : `${mins}m`;

  return `${targetClock} (±${durationLabel})`;
}

function formatHourWib(hour: number): string {
  const safe = Number.isFinite(hour)
    ? Math.max(0, Math.min(23, Math.floor(hour)))
    : 0;
  return `${String(safe).padStart(2, "0")}:00`;
}

function formatScheduledWibCountdown(
  scheduledIso: string | null,
  nowMs: number
): string | null {
  if (!scheduledIso) return null;
  const targetMs = Date.parse(scheduledIso);
  if (!Number.isFinite(targetMs)) return null;

  let clockLabel: string;
  try {
    clockLabel = new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .format(new Date(targetMs))
      .replace(".", ":");
  } catch {
    clockLabel = new Date(targetMs).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return `${clockLabel} WIB · segera`;
  }

  const totalMin = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  const durationLabel =
    hours > 0 ? (mins > 0 ? `${hours}j ${mins}m` : `${hours}j`) : `${mins}m`;

  return `${clockLabel} WIB · ±${durationLabel}`;
}

function getReplyStatusBadgeClass(status: RepliedCommentStatus): string {
  switch (status) {
    case "QUEUED":
      return "border-amber-200/80 bg-amber-50/70 text-amber-800";
    case "REPLIED":
      return "border-emerald-200/80 bg-emerald-50/70 text-emerald-700";
    case "LIKED_ONLY":
      return "border-zinc-200 bg-zinc-100/80 text-zinc-700";
    case "SKIPPED":
      return "border-zinc-200 bg-zinc-50 text-zinc-500";
    case "FAILED":
      return "border-rose-200/80 bg-rose-50/70 text-rose-700";
  }
}

function looksLikeTextOnlyModel(modelName: string): boolean {
  const trimmed = modelName.trim();
  if (!trimmed) return false;
  const hasTextCue = /(qwen|llama|deepseek|claude|-flash-free)/i.test(trimmed);
  if (!hasTextCue) return false;
  const hasImageCue =
    /(image|img|flux|dall|imagen|sdxl|stable-diffusion|midjourney|ideogram|recraft|seedream|kolors|cogview|kandinsky|photo|gambar)/i.test(
      trimmed
    );
  return !hasImageCue;
}

function summarizeAutoPostError(raw: string): {
  summary: string;
  hasDetail: boolean;
  formattedDetail: string;
} {
  const trimmed = raw.trim();
  const singleLine = trimmed.replace(/\s+/g, " ");
  let summary = singleLine;
  let formattedDetail = trimmed;
  let extractedFromJson = false;

  const jsonStart = trimmed.indexOf("{");
  if (jsonStart >= 0) {
    const prefix = trimmed.slice(0, jsonStart).replace(/[:\s-]+$/, "").trim();
    const jsonPart = trimmed.slice(jsonStart);
    try {
      const parsed = JSON.parse(jsonPart) as Record<string, unknown>;
      formattedDetail = prefix
        ? `${prefix}\n${JSON.stringify(parsed, null, 2)}`
        : JSON.stringify(parsed, null, 2);

      const errObj =
        parsed && typeof parsed.error === "object" && parsed.error !== null
          ? (parsed.error as Record<string, unknown>)
          : null;
      const msgCandidate =
        (errObj && typeof errObj.message === "string" && errObj.message) ||
        (typeof parsed.message === "string" && parsed.message) ||
        (typeof parsed.detail === "string" && parsed.detail) ||
        (typeof parsed.error === "string" && parsed.error) ||
        "";

      if (msgCandidate.trim()) {
        const cleanMsg = msgCandidate.replace(/\s+/g, " ").trim();
        summary = prefix ? `${prefix}: ${cleanMsg}` : cleanMsg;
        extractedFromJson = true;
      } else if (prefix) {
        summary = `${prefix} (respons error API)`;
        extractedFromJson = true;
      }
    } catch {
      if (prefix) {
        summary = `${prefix} (detail error tersedia)`;
        extractedFromJson = true;
      }
    }
  }

  const MAX_SUMMARY = 92;
  const truncated = summary.length > MAX_SUMMARY;
  if (truncated) {
    summary = `${summary.slice(0, MAX_SUMMARY - 1).trimEnd()}…`;
  }

  const hasDetail =
    extractedFromJson ||
    truncated ||
    trimmed.includes("\n") ||
    trimmed.length > MAX_SUMMARY;

  return { summary, hasDetail, formattedDetail };
}

export default function AutoPostPage() {
  const [activeTab, setActiveTab] = useState<ActiveAutoPostTab>("post");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingReply, setSavingReply] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [location, setLocation] = useState("Pusakanagara, Subang");
  const [categories, setCategories] = useState<AutoPostCategory[]>(() =>
    cloneDefaultAutoPostCategories()
  );
  const [customCategoryInput, setCustomCategoryInput] = useState("");
  const [captionStyle, setCaptionStyle] =
    useState<AutoPostCaptionStyle>("santai_warga");
  const [imageStyle, setImageStyle] =
    useState<AutoPostImageStyle>("hp_candid");
  const [groupUrls, setGroupUrls] = useState("");
  const [cooldownMinHours, setCooldownMinHours] = useState(3);
  const [cooldownMaxHours, setCooldownMaxHours] = useState(5);
  const [imageProvider, setImageProvider] =
    useState<AutoPostImageProvider>("pollinations");
  const [hasImageApiKey, setHasImageApiKey] = useState(false);
  const [imageApiKey, setImageApiKey] = useState("");
  const [clearImageApiKey, setClearImageApiKey] = useState(false);
  const [imageBaseUrl, setImageBaseUrl] = useState("");
  const [imageModel, setImageModel] = useState("gpt-image-1");
  const [nextRunAt, setNextRunAt] = useState<number | null>(null);
  const [triggerNow, setTriggerNow] = useState(false);

  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedImageModels, setFetchedImageModels] = useState<string[]>([]);
  const [fetchedOtherModels, setFetchedOtherModels] = useState<string[]>([]);
  const [modelsFeedback, setModelsFeedback] =
    useState<ImageModelsFetchState | null>(null);

  const [testingImageApi, setTestingImageApi] = useState(false);
  const [imageApiTestResult, setImageApiTestResult] =
    useState<ImageApiTestResult | null>(null);

  const [history, setHistory] = useState<AutoPostHistoryRow[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [previewItem, setPreviewItem] = useState<AutoPostHistoryRow | null>(
    null
  );
  const [expandedErrorIds, setExpandedErrorIds] = useState<
    Record<number, boolean>
  >({});
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  // Auto-Respon Komentar state
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [autoReplySource, setAutoReplySource] =
    useState<AutoReplySource>("autopost_only");
  const [autoReplyMaxPostAgeHours, setAutoReplyMaxPostAgeHours] = useState(48);
  const [autoReplyPollMinMinutes, setAutoReplyPollMinMinutes] = useState(15);
  const [autoReplyPollMaxMinutes, setAutoReplyPollMaxMinutes] = useState(35);
  const [autoReplyDelayMinMinutes, setAutoReplyDelayMinMinutes] = useState(3);
  const [autoReplyDelayMaxMinutes, setAutoReplyDelayMaxMinutes] = useState(18);
  const [autoReplyMaxPerHour, setAutoReplyMaxPerHour] = useState(12);
  const [autoReplyMaxPerDay, setAutoReplyMaxPerDay] = useState(40);
  const [autoReplyLikeOnlyChance, setAutoReplyLikeOnlyChance] = useState(20);
  const [autoReplyActiveStartHour, setAutoReplyActiveStartHour] = useState(7);
  const [autoReplyActiveEndHour, setAutoReplyActiveEndHour] = useState(23);
  const [replyHistory, setReplyHistory] = useState<RepliedCommentRow[]>([]);
  const [replySummary, setReplySummary] = useState<AutoReplyQuotaSummaryDto>({
    repliedThisHour: 0,
    repliedToday: 0,
    queuedCount: 0,
    hourlyLimit: 12,
    dailyLimit: 40,
  });
  const [expandedReplyErrorIds, setExpandedReplyErrorIds] = useState<
    Record<number, boolean>
  >({});
  const [replyFeedback, setReplyFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const loadData = useCallback(async (silent = false, hydrateForm = false) => {
    if (!silent) setRefreshing(true);
    try {
      const [postRes, repliesRes] = await Promise.all([
        fetch("/api/autopost?limit=25", { cache: "no-store" }),
        fetch("/api/autopost/replies?limit=30", { cache: "no-store" }),
      ]);

      if (postRes.ok) {
        const json = (await postRes.json()) as AutoPostPayload;
        const s = json.settings;

        setHistory(json.history ?? []);
        setNextRunAt(s.autoPostNextRunAt);
        setTriggerNow(s.autoPostTriggerNow);
        setHasImageApiKey(s.hasImageApiKey);

        if (hydrateForm) {
          setEnabled(s.autoPostEnabled);
          setLocation(s.autoPostLocation);
          setCategories(
            Array.isArray(s.autoPostCategories) &&
              s.autoPostCategories.length > 0
              ? s.autoPostCategories
              : cloneDefaultAutoPostCategories()
          );
          setCaptionStyle(s.autoPostCaptionStyle || "santai_warga");
          setImageStyle(s.autoPostImageStyle || "hp_candid");
          setGroupUrls(s.autoPostGroupUrls);
          setCooldownMinHours(s.autoPostCooldownMinHours);
          setCooldownMaxHours(s.autoPostCooldownMaxHours);
          setImageProvider(s.autoPostImageProvider);
          setImageBaseUrl(s.autoPostImageBaseUrl);
          setImageModel(s.autoPostImageModel || "gpt-image-1");
          setImageApiKey("");
          setClearImageApiKey(false);

          setAutoReplyEnabled(Boolean(s.autoReplyEnabled));
          setAutoReplySource(s.autoReplySource || "autopost_only");
          setAutoReplyMaxPostAgeHours(s.autoReplyMaxPostAgeHours ?? 48);
          setAutoReplyPollMinMinutes(s.autoReplyPollMinMinutes ?? 15);
          setAutoReplyPollMaxMinutes(s.autoReplyPollMaxMinutes ?? 35);
          setAutoReplyDelayMinMinutes(s.autoReplyDelayMinMinutes ?? 3);
          setAutoReplyDelayMaxMinutes(s.autoReplyDelayMaxMinutes ?? 18);
          setAutoReplyMaxPerHour(s.autoReplyMaxPerHour ?? 12);
          setAutoReplyMaxPerDay(s.autoReplyMaxPerDay ?? 40);
          setAutoReplyLikeOnlyChance(s.autoReplyLikeOnlyChance ?? 20);
          setAutoReplyActiveStartHour(s.autoReplyActiveStartHour ?? 7);
          setAutoReplyActiveEndHour(s.autoReplyActiveEndHour ?? 23);
        }
      }

      if (repliesRes.ok) {
        const repliesJson = (await repliesRes.json()) as AutoReplyListPayload;
        setReplyHistory(repliesJson.items ?? []);
        setReplySummary((prev) => ({
          repliedThisHour:
            repliesJson.summary?.repliedThisHour ??
            repliesJson.repliedThisHour ??
            0,
          repliedToday:
            repliesJson.summary?.repliedToday ?? repliesJson.repliedToday ?? 0,
          queuedCount:
            repliesJson.summary?.queuedCount ?? repliesJson.queuedCount ?? 0,
          hourlyLimit: repliesJson.summary?.hourlyLimit ?? prev.hourlyLimit,
          dailyLimit: repliesJson.summary?.dailyLimit ?? prev.dailyLimit,
        }));
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false, true);
    const poll = setInterval(() => {
      void loadData(true, false);
    }, 15_000);
    const ticker = setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    return () => {
      clearInterval(poll);
      clearInterval(ticker);
    };
  }, [loadData]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);

    try {
      const res = await fetch("/api/autopost", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoPostEnabled: enabled,
          autoPostLocation: location,
          autoPostCategories: categories,
          autoPostCaptionStyle: captionStyle,
          autoPostImageStyle: imageStyle,
          autoPostGroupUrls: groupUrls,
          autoPostCooldownMinHours: Number(cooldownMinHours),
          autoPostCooldownMaxHours: Number(cooldownMaxHours),
          autoPostImageProvider: imageProvider,
          autoPostImageApiKey: imageApiKey.trim() || undefined,
          clearImageApiKey,
          autoPostImageBaseUrl: imageBaseUrl.trim() || null,
          autoPostImageModel: imageModel.trim() || "gpt-image-1",
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        settings?: AutoPostSettingsDto;
      };

      if (!res.ok || !data.ok) {
        setFeedback({
          type: "err",
          text: data.error || "Gagal menyimpan pengaturan Auto-Post.",
        });
        return;
      }

      if (data.settings) {
        setEnabled(data.settings.autoPostEnabled);
        setLocation(data.settings.autoPostLocation);
        setCategories(
          Array.isArray(data.settings.autoPostCategories) &&
            data.settings.autoPostCategories.length > 0
            ? data.settings.autoPostCategories
            : cloneDefaultAutoPostCategories()
        );
        setCaptionStyle(data.settings.autoPostCaptionStyle || "santai_warga");
        setImageStyle(data.settings.autoPostImageStyle || "hp_candid");
        setGroupUrls(data.settings.autoPostGroupUrls);
        setCooldownMinHours(data.settings.autoPostCooldownMinHours);
        setCooldownMaxHours(data.settings.autoPostCooldownMaxHours);
        setImageProvider(data.settings.autoPostImageProvider);
        setHasImageApiKey(data.settings.hasImageApiKey);
        setImageBaseUrl(data.settings.autoPostImageBaseUrl);
        setImageModel(data.settings.autoPostImageModel || "gpt-image-1");
        setNextRunAt(data.settings.autoPostNextRunAt);
        setImageApiKey("");
        setClearImageApiKey(false);
      }

      setFeedback({
        type: "ok",
        text: "Pengaturan Auto-Post lokal berhasil disimpan.",
      });
    } catch {
      setFeedback({
        type: "err",
        text: "Gagal menghubungi server saat menyimpan pengaturan.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveAutoReply(e: FormEvent) {
    e.preventDefault();
    setReplyFeedback(null);
    setSavingReply(true);

    try {
      const res = await fetch("/api/autopost", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoReplyEnabled,
          autoReplySource,
          autoReplyMaxPostAgeHours: Number(autoReplyMaxPostAgeHours),
          autoReplyPollMinMinutes: Number(autoReplyPollMinMinutes),
          autoReplyPollMaxMinutes: Number(autoReplyPollMaxMinutes),
          autoReplyDelayMinMinutes: Number(autoReplyDelayMinMinutes),
          autoReplyDelayMaxMinutes: Number(autoReplyDelayMaxMinutes),
          autoReplyMaxPerHour: Number(autoReplyMaxPerHour),
          autoReplyMaxPerDay: Number(autoReplyMaxPerDay),
          autoReplyLikeOnlyChance: Number(autoReplyLikeOnlyChance),
          autoReplyActiveStartHour: Number(autoReplyActiveStartHour),
          autoReplyActiveEndHour: Number(autoReplyActiveEndHour),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        settings?: AutoPostSettingsDto;
      };

      if (!res.ok || !data.ok) {
        setReplyFeedback({
          type: "err",
          text: data.error || "Gagal menyimpan pengaturan Auto-Respon Komentar.",
        });
        return;
      }

      if (data.settings) {
        const s = data.settings;
        setAutoReplyEnabled(Boolean(s.autoReplyEnabled));
        setAutoReplySource(s.autoReplySource || "autopost_only");
        setAutoReplyMaxPostAgeHours(s.autoReplyMaxPostAgeHours);
        setAutoReplyPollMinMinutes(s.autoReplyPollMinMinutes);
        setAutoReplyPollMaxMinutes(s.autoReplyPollMaxMinutes);
        setAutoReplyDelayMinMinutes(s.autoReplyDelayMinMinutes);
        setAutoReplyDelayMaxMinutes(s.autoReplyDelayMaxMinutes);
        setAutoReplyMaxPerHour(s.autoReplyMaxPerHour);
        setAutoReplyMaxPerDay(s.autoReplyMaxPerDay);
        setAutoReplyLikeOnlyChance(s.autoReplyLikeOnlyChance);
        setAutoReplyActiveStartHour(s.autoReplyActiveStartHour);
        setAutoReplyActiveEndHour(s.autoReplyActiveEndHour);
        setReplySummary((prev) => ({
          ...prev,
          hourlyLimit: s.autoReplyMaxPerHour,
          dailyLimit: s.autoReplyMaxPerDay,
        }));
      }

      setReplyFeedback({
        type: "ok",
        text: "Pengaturan Auto-Respon Komentar berhasil disimpan.",
      });
    } catch {
      setReplyFeedback({
        type: "err",
        text: "Gagal menghubungi server saat menyimpan pengaturan.",
      });
    } finally {
      setSavingReply(false);
    }
  }

  async function handleTriggerNow() {
    setFeedback(null);
    setTriggering(true);
    try {
      const res = await fetch("/api/autopost/trigger", {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };

      if (!res.ok || !data.ok) {
        setFeedback({
          type: "err",
          text: data.error || "Gagal memicu Auto-Post manual.",
        });
        return;
      }

      setTriggerNow(true);
      setFeedback({
        type: "ok",
        text:
          data.message ||
          "Tes Posting 1x dijadwalkan. Worker akan mengeksekusinya secara bergantian.",
      });
    } catch {
      setFeedback({
        type: "err",
        text: "Gagal menghubungi endpoint pemicu Auto-Post.",
      });
    } finally {
      setTriggering(false);
    }
  }

  function resetByokDiagnostics() {
    setFetchedImageModels([]);
    setFetchedOtherModels([]);
    setModelsFeedback(null);
    setImageApiTestResult(null);
  }

  async function handleFetchImageModels() {
    setModelsFeedback(null);
    setFetchingModels(true);
    try {
      const res = await fetch("/api/autopost/image-models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: imageProvider,
          endpointUrl: imageBaseUrl.trim() || null,
          apiKey: imageApiKey.trim() || undefined,
          ignoreSavedKey: clearImageApiKey,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        models?: string[];
        imageModels?: string[];
        otherModels?: string[];
        total?: number;
        imageCount?: number;
        latencyMs?: number;
      };

      if (!res.ok || !data.ok) {
        setModelsFeedback({
          type: "err",
          text: data.error || "Gagal mengambil daftar model dari API.",
        });
        return;
      }

      const imgList = Array.isArray(data.imageModels) ? data.imageModels : [];
      const otherList = Array.isArray(data.otherModels)
        ? data.otherModels
        : [];
      const allList = Array.isArray(data.models)
        ? data.models
        : [...imgList, ...otherList];

      setFetchedImageModels(imgList);
      setFetchedOtherModels(otherList);

      if (!imageModel.trim() && allList.length > 0) {
        setImageModel(allList[0]);
      }

      const total = data.total ?? allList.length;
      const imageCount = data.imageCount ?? imgList.length;
      const latencySuffix =
        typeof data.latencyMs === "number" ? ` · ${data.latencyMs} ms` : "";

      setModelsFeedback({
        type: "ok",
        text:
          total === 0
            ? `Endpoint merespons tanpa daftar model${latencySuffix}.`
            : imageCount > 0
              ? `${total} model ditemukan (${imageCount} model gambar diprioritaskan)${latencySuffix}.`
              : `${total} model ditemukan${latencySuffix}.`,
      });
    } catch {
      setModelsFeedback({
        type: "err",
        text: "Gagal menghubungi server saat mengambil daftar model.",
      });
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleTestImageApi() {
    setImageApiTestResult(null);
    setTestingImageApi(true);
    try {
      const res = await fetch("/api/autopost/test-image-api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: imageProvider,
          endpointUrl: imageBaseUrl.trim() || null,
          apiKey: imageApiKey.trim() || undefined,
          model: imageModel.trim() || undefined,
          ignoreSavedKey: clearImageApiKey,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as Partial<
        ImageApiTestResult & { error?: string }
      >;

      setImageApiTestResult({
        ok: Boolean(data.ok),
        message:
          data.message ||
          data.error ||
          (res.ok
            ? "Koneksi API gambar valid."
            : "Tes koneksi API gambar gagal."),
        latencyMs: typeof data.latencyMs === "number" ? data.latencyMs : 0,
        modelFound: Boolean(data.modelFound),
      });
    } catch {
      setImageApiTestResult({
        ok: false,
        message: "Gagal menghubungi server saat melakukan tes koneksi.",
        latencyMs: 0,
        modelFound: false,
      });
    } finally {
      setTestingImageApi(false);
    }
  }

  function handleToggleCategory(id: string) {
    setCategories((prev) =>
      prev.map((cat) =>
        cat.id === id ? { ...cat, enabled: !cat.enabled } : cat
      )
    );
  }

  function handleAddCustomCategory() {
    const trimmed = customCategoryInput.trim();
    if (!trimmed) return;

    setCategories((prev) => {
      if (prev.length >= 30) return prev;
      const existingMatch = prev.find(
        (cat) => cat.label.toLowerCase() === trimmed.toLowerCase()
      );
      if (existingMatch) {
        return prev.map((cat) =>
          cat.id === existingMatch.id ? { ...cat, enabled: true } : cat
        );
      }

      const id = createCustomCategoryId(
        trimmed,
        prev.map((cat) => cat.id)
      );
      return [
        ...prev,
        {
          id,
          label: trimmed.slice(0, 60),
          keywords: normalizeCategoryKeywords(trimmed, trimmed).slice(0, 200),
          enabled: true,
        },
      ];
    });
    setCustomCategoryInput("");
  }

  function handleRemoveCustomCategory(id: string) {
    if (isDefaultAutoPostCategoryId(id)) return;
    setCategories((prev) => prev.filter((cat) => cat.id !== id));
  }

  const isByok = imageProvider !== "pollinations";
  const allFetchedModels = [...fetchedImageModels, ...fetchedOtherModels];
  const countdown = enabled ? formatCountdownLabel(nextRunAt, nowMs) : null;
  const activeCategoriesCount = categories.filter((c) => c.enabled).length;

  if (loading) {
    return (
      <div className="space-y-5 pb-24 md:pb-0">
        <div className="flex items-center justify-between">
          <div className="h-9 w-44 animate-pulse rounded-xl bg-zinc-200/80" />
          <div className="h-9 w-9 animate-pulse rounded-xl bg-zinc-200/80" />
        </div>
        <div className="h-11 animate-pulse rounded-xl border border-zinc-200 bg-white" />
        <div className="h-14 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="h-96 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="h-52 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-24 md:pb-0">
      {/* Header */}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">
            {activeTab === "post"
              ? "Auto-Post Konten Lokal"
              : "Auto-Respon Komentar"}
          </h1>
          <p className="mt-0.5 text-xs text-zinc-500">
            {activeTab === "post"
              ? "Scrape tren daerah, kurasi AI, buat 1 foto, dan posting otomatis dengan gelombang acak."
              : "Pantau komentar masuk, jadwalkan balasan AI natural, atau beri Like otomatis."}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData(false, false)}
          disabled={refreshing}
          aria-label="Muat ulang Auto-Post"
          title="Muat ulang"
          className="btn-icon"
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            strokeWidth={1.65}
          />
        </button>
      </header>

      {/* Segmented Control */}
      <div
        role="tablist"
        aria-label="Mode Auto-Post"
        className="grid grid-cols-2 gap-1 rounded-2xl border border-zinc-200 bg-white p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "post"}
          onClick={() => setActiveTab("post")}
          className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
            activeTab === "post"
              ? "bg-[#0a0a0a] text-white"
              : "text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
          }`}
        >
          <PenSquare className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span>Buat Post</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "reply"}
          onClick={() => setActiveTab("reply")}
          className={`flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors sm:text-sm ${
            activeTab === "reply"
              ? "bg-[#0a0a0a] text-white"
              : "text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950"
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span>Balas Komentar</span>
          {replySummary.queuedCount > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                activeTab === "reply"
                  ? "bg-white/20 text-white"
                  : "bg-zinc-100 text-zinc-700"
              }`}
            >
              {replySummary.queuedCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === "post" && (
        <>
          {/* Live Status Strip */}
      <div className="card-surface flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-xs sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium ${
              enabled
                ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-700"
                : "border-zinc-200 bg-zinc-100/80 text-zinc-600"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                enabled ? "bg-emerald-500" : "bg-zinc-400"
              }`}
            />
            {enabled ? "ACTIVE" : "NONAKTIF"}
          </span>
          <span className="inline-flex min-w-0 items-center gap-1 text-zinc-600">
            <MapPin
              className="h-3.5 w-3.5 shrink-0 text-zinc-400"
              strokeWidth={1.5}
            />
            <span className="truncate font-medium text-zinc-900">
              {location}
            </span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {triggerNow && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#0a0a0a] bg-[#0a0a0a] px-2.5 py-0.5 font-mono text-[11px] font-medium text-white">
              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.75} />
              <span>Antrean Tes 1x</span>
            </span>
          )}
          {enabled && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-600">
              <Clock className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.5} />
              <span>
                {countdown ? `Berikutnya ${countdown}` : "Menunggu giliran..."}
              </span>
            </span>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-start gap-2.5 rounded-2xl border px-4 py-3 text-xs sm:text-sm ${
            feedback.type === "ok"
              ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-800"
              : "border-rose-200/80 bg-rose-50/70 text-rose-800"
          }`}
        >
          {feedback.type === "ok" ? (
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
              strokeWidth={1.65}
            />
          ) : (
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
              strokeWidth={1.65}
            />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Settings Form — Single Flat Card with Hairline Dividers */}
      <form
        onSubmit={handleSave}
        className="card-surface divide-y divide-zinc-100"
      >
        {/* 1. Sakelar Aktif */}
        <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-zinc-950">
              Aktifkan Auto-Post Lokal
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">
              Jalan bergantian dengan Like/Komen tanpa membuka 2 browser
              sekaligus.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            onClick={() => setEnabled((prev) => !prev)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
              enabled ? "bg-[#0a0a0a]" : "bg-zinc-200"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                enabled ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        {/* 2. Lokasi Target */}
        <div className="p-4 sm:p-5">
          <label htmlFor="autopost-location" className="label-base">
            Lokasi Target
          </label>
          <input
            id="autopost-location"
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Contoh: Pusakanagara, Subang"
            className="input-base"
            required
          />
          <p className="helper-text">
            Dipakai untuk pencarian postingan terbaru Facebook dan Google News
            RSS daerah setempat.
          </p>
        </div>

        {/* 3. Kategori Scrape */}
        <div className="space-y-3 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="label-base !mb-0">Kategori Scrape</span>
            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
              {activeCategoriesCount > 0
                ? `${activeCategoriesCount} aktif`
                : "Topik umum"}
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {categories.map((cat) => {
              const isCustom = !isDefaultAutoPostCategoryId(cat.id);

              if (!isCustom) {
                return (
                  <button
                    key={cat.id}
                    type="button"
                    aria-pressed={cat.enabled}
                    onClick={() => handleToggleCategory(cat.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                      cat.enabled
                        ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                        : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
                    }`}
                  >
                    {cat.enabled && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={2}
                      />
                    )}
                    <span>{cat.label}</span>
                  </button>
                );
              }

              return (
                <span
                  key={cat.id}
                  className={`inline-flex items-center rounded-full border text-xs font-medium transition-colors ${
                    cat.enabled
                      ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                      : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950"
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={cat.enabled}
                    onClick={() => handleToggleCategory(cat.id)}
                    className="inline-flex items-center gap-1.5 py-1.5 pl-3 pr-1.5"
                  >
                    {cat.enabled && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={2}
                      />
                    )}
                    <span>{cat.label}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveCustomCategory(cat.id)}
                    aria-label={`Hapus kategori ${cat.label}`}
                    title="Hapus kategori kustom"
                    className={`mr-1 inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                      cat.enabled
                        ? "text-zinc-300 hover:bg-white/15 hover:text-white"
                        : "text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-900"
                    }`}
                  >
                    <X className="h-3 w-3" strokeWidth={2} />
                  </button>
                </span>
              );
            })}
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <input
              type="text"
              value={customCategoryInput}
              onChange={(e) => setCustomCategoryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAddCustomCategory();
                }
              }}
              placeholder="Tambah kategori kustom (mis. Mancing, Kopi Senja)"
              maxLength={60}
              className="input-base flex-1 py-2 text-xs"
            />
            <button
              type="button"
              onClick={handleAddCustomCategory}
              disabled={!customCategoryInput.trim() || categories.length >= 30}
              className="btn-secondary shrink-0 px-3 py-2 text-xs font-medium"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Tambah</span>
            </button>
          </div>

          <p className="helper-text !mt-1">
            Jika semua kategori dimatikan, scrape otomatis mencari topik umum di
            lokasi tersebut.
          </p>
        </div>

        {/* 4. Gaya Caption & Gaya Foto */}
        <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 sm:p-5">
          <div>
            <label htmlFor="autopost-caption-style" className="label-base">
              Gaya Caption
            </label>
            <select
              id="autopost-caption-style"
              value={captionStyle}
              onChange={(e) =>
                setCaptionStyle(e.target.value as AutoPostCaptionStyle)
              }
              className="input-base text-xs sm:text-sm"
            >
              {AUTO_POST_CAPTION_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="autopost-image-style" className="label-base">
              Gaya Foto
            </label>
            <select
              id="autopost-image-style"
              value={imageStyle}
              onChange={(e) =>
                setImageStyle(e.target.value as AutoPostImageStyle)
              }
              className="input-base text-xs sm:text-sm"
            >
              {AUTO_POST_IMAGE_STYLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* 5. URL Grup Lokal (Opsional) */}
        <div className="p-4 sm:p-5">
          <label htmlFor="autopost-groups" className="label-base">
            URL Grup Lokal{" "}
            <span className="font-normal text-zinc-400">(opsional)</span>
          </label>
          <textarea
            id="autopost-groups"
            rows={3}
            value={groupUrls}
            onChange={(e) => setGroupUrls(e.target.value)}
            placeholder={
              "https://www.facebook.com/groups/wargapusakanagara\nhttps://www.facebook.com/groups/infosubang"
            }
            className="input-base font-mono text-xs leading-relaxed"
          />
          <p className="helper-text">
            Isi 1 URL grup Facebook per baris agar tren lokal warga ikut
            dipantau (maks. 4 grup discrape per gelombang).
          </p>
        </div>

        {/* 6. Jeda Gelombang Acak (Jam) */}
        <div className="p-4 sm:p-5">
          <span className="label-base">Jeda Gelombang Acak (Jam)</span>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="autopost-min-hours"
                className="mb-1 block text-[11px] font-medium text-zinc-500"
              >
                Min (Jam)
              </label>
              <input
                id="autopost-min-hours"
                type="number"
                min={1}
                max={48}
                value={cooldownMinHours}
                onChange={(e) =>
                  setCooldownMinHours(Math.max(1, Number(e.target.value) || 1))
                }
                className="input-base font-mono tabular-nums"
              />
            </div>
            <div>
              <label
                htmlFor="autopost-max-hours"
                className="mb-1 block text-[11px] font-medium text-zinc-500"
              >
                Max (Jam)
              </label>
              <input
                id="autopost-max-hours"
                type="number"
                min={1}
                max={72}
                value={cooldownMaxHours}
                onChange={(e) =>
                  setCooldownMaxHours(Math.max(1, Number(e.target.value) || 1))
                }
                className="input-base font-mono tabular-nums"
              />
            </div>
          </div>
          <p className="helper-text">
            Tanpa jadwal tetap: setiap selesai 1 postingan, worker mengacak jeda
            dalam satuan menit antara{" "}
            <span className="font-mono tabular-nums text-zinc-700">
              {cooldownMinHours}–{cooldownMaxHours}
            </span>{" "}
            jam.
          </p>
        </div>

        {/* 7. Generator Foto */}
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
            <Sparkles className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.65} />
            <span>Generator Foto</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setImageProvider("pollinations")}
              className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                !isByok
                  ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
              }`}
            >
              <div className="text-xs font-semibold">
                Pollinations.ai (Gratis)
              </div>
              <div
                className={`mt-0.5 text-[11px] ${
                  !isByok ? "text-zinc-300" : "text-zinc-500"
                }`}
              >
                Tanpa API Key
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!isByok) setImageProvider("openai");
              }}
              className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                isByok
                  ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
              }`}
            >
              <div className="text-xs font-semibold">BYOK (API Key)</div>
              <div
                className={`mt-0.5 text-[11px] ${
                  isByok ? "text-zinc-300" : "text-zinc-500"
                }`}
              >
                OpenAI / Custom
              </div>
            </button>
          </div>

          {isByok && (
            <div className="space-y-4 border-t border-zinc-100 pt-4">
              <div>
                <label htmlFor="autopost-byok-mode" className="label-base">
                  Provider BYOK
                </label>
                <select
                  id="autopost-byok-mode"
                  value={imageProvider}
                  onChange={(e) => {
                    setImageProvider(e.target.value as AutoPostImageProvider);
                    resetByokDiagnostics();
                  }}
                  className="input-base"
                >
                  <option value="openai">
                    OpenAI Images (gpt-image-1 / DALL-E)
                  </option>
                  <option value="custom">
                    Custom Endpoint (OpenAI-compatible / URL {"{prompt}"})
                  </option>
                </select>
              </div>

              {imageProvider === "custom" && (
                <div>
                  <label htmlFor="autopost-image-baseurl" className="label-base">
                    URL Endpoint Gambar Kustom
                  </label>
                  <input
                    id="autopost-image-baseurl"
                    type="url"
                    value={imageBaseUrl}
                    onChange={(e) => {
                      setImageBaseUrl(e.target.value);
                      resetByokDiagnostics();
                    }}
                    placeholder="https://api.inferway.ai/v1 atau https://host/gen?p={prompt}"
                    className="input-base font-mono text-xs"
                  />
                  <p className="helper-text">
                    Isi base URL seperti{" "}
                    <span className="font-mono text-zinc-700">
                      https://api.inferway.ai/v1
                    </span>{" "}
                    atau langsung{" "}
                    <span className="font-mono text-zinc-700">
                      .../images/generations
                    </span>
                    .
                  </p>
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="autopost-image-apikey"
                    className="text-xs font-medium text-zinc-700"
                  >
                    API Key Generator Foto
                  </label>
                  {hasImageApiKey && !clearImageApiKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setClearImageApiKey(true);
                        setImageApiKey("");
                        setImageApiTestResult(null);
                      }}
                      className="text-[11px] font-medium text-rose-600 hover:underline"
                    >
                      Hapus key tersimpan
                    </button>
                  )}
                </div>
                <input
                  id="autopost-image-apikey"
                  type="password"
                  value={imageApiKey}
                  onChange={(e) => {
                    setImageApiKey(e.target.value);
                    if (clearImageApiKey) setClearImageApiKey(false);
                    setImageApiTestResult(null);
                  }}
                  placeholder={
                    hasImageApiKey && !clearImageApiKey
                      ? "•••••••••••••••• (tersimpan terenkripsi — kosongkan jika tetap)"
                      : "Masukkan API Key (dienkripsi AES-256-GCM)"
                  }
                  className="input-base font-mono text-xs"
                  autoComplete="off"
                />
              </div>

              {/* Model Generator Foto */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="autopost-image-model"
                    className="text-xs font-medium text-zinc-700"
                  >
                    Model Generator Foto
                  </label>
                  {allFetchedModels.length > 0 && (
                    <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                      {allFetchedModels.length} model siap dipilih
                    </span>
                  )}
                </div>

                <input
                  id="autopost-image-model"
                  type="text"
                  list="autopost-image-model-options"
                  value={imageModel}
                  onChange={(e) => {
                    setImageModel(e.target.value);
                    setImageApiTestResult(null);
                  }}
                  placeholder="gpt-image-1"
                  className="input-base font-mono text-xs"
                  autoComplete="off"
                />

                {looksLikeTextOnlyModel(imageModel) && (
                  <div className="flex items-start gap-2 rounded-xl bg-amber-50/70 px-3 py-2 text-xs leading-relaxed text-amber-800">
                    <AlertTriangle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600"
                      strokeWidth={1.65}
                    />
                    <span>
                      Model{" "}
                      <span className="font-mono font-medium">
                        {imageModel.trim()}
                      </span>{" "}
                      tampak seperti model teks, bukan generator gambar. Tetap
                      bisa disimpan, namun pastikan endpoint mendukung pembuatan
                      gambar untuk model ini.
                    </span>
                  </div>
                )}

                {allFetchedModels.length > 0 && (
                  <>
                    <datalist id="autopost-image-model-options">
                      {allFetchedModels.map((id) => (
                        <option key={id} value={id} />
                      ))}
                    </datalist>

                    <select
                      aria-label="Pilih model dari hasil ambil daftar model"
                      value={
                        allFetchedModels.includes(imageModel) ? imageModel : ""
                      }
                      onChange={(e) => {
                        if (e.target.value) {
                          setImageModel(e.target.value);
                          setImageApiTestResult(null);
                        }
                      }}
                      className="input-base font-mono text-xs"
                    >
                      <option value="">
                        — Pilih dari {allFetchedModels.length} model hasil fetch —
                      </option>
                      {fetchedImageModels.length > 0 && (
                        <optgroup
                          label={`Model Gambar (${fetchedImageModels.length})`}
                        >
                          {fetchedImageModels.map((id) => (
                            <option key={`img-${id}`} value={id}>
                              {id}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {fetchedOtherModels.length > 0 && (
                        <optgroup
                          label={`Model Lainnya (${fetchedOtherModels.length})`}
                        >
                          {fetchedOtherModels.map((id) => (
                            <option key={`other-${id}`} value={id}>
                              {id}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </>
                )}
              </div>

              {/* Compact action buttons: Ambil Model & Tes Koneksi */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleFetchImageModels()}
                  disabled={fetchingModels || testingImageApi}
                  className="btn-secondary px-3 py-2 text-xs font-medium"
                >
                  {fetchingModels ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Mengambil...</span>
                    </>
                  ) : (
                    <>
                      <ListFilter className="h-3.5 w-3.5" strokeWidth={1.65} />
                      <span>Ambil Model</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => void handleTestImageApi()}
                  disabled={testingImageApi || fetchingModels}
                  className="btn-secondary px-3 py-2 text-xs font-medium"
                >
                  {testingImageApi ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Menguji...</span>
                    </>
                  ) : (
                    <>
                      <PlugZap className="h-3.5 w-3.5" strokeWidth={1.65} />
                      <span>Tes Koneksi</span>
                    </>
                  )}
                </button>
              </div>

              {/* Fetch Models Status */}
              {modelsFeedback && (
                <div
                  className={`flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed ${
                    modelsFeedback.type === "ok"
                      ? "bg-zinc-50 text-zinc-700"
                      : "bg-rose-50/70 text-rose-800"
                  }`}
                >
                  {modelsFeedback.type === "ok" ? (
                    <CheckCircle2
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-600"
                      strokeWidth={1.65}
                    />
                  ) : (
                    <AlertCircle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600"
                      strokeWidth={1.65}
                    />
                  )}
                  <span className="font-mono tabular-nums">
                    {modelsFeedback.text}
                  </span>
                </div>
              )}

              {/* Connection Test Inline Result */}
              {imageApiTestResult && (
                <div
                  className={`flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed ${
                    imageApiTestResult.ok
                      ? "bg-emerald-50/70 text-emerald-800"
                      : "bg-rose-50/70 text-rose-800"
                  }`}
                >
                  {imageApiTestResult.ok ? (
                    <CheckCircle2
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600"
                      strokeWidth={1.65}
                    />
                  ) : (
                    <AlertCircle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600"
                      strokeWidth={1.65}
                    />
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">
                        {imageApiTestResult.ok ? "Valid" : "Gagal"}
                      </span>
                      {imageApiTestResult.latencyMs > 0 && (
                        <span className="font-mono text-[11px] tabular-nums text-zinc-600">
                          {imageApiTestResult.latencyMs} ms
                        </span>
                      )}
                      {imageApiTestResult.ok && imageModel.trim() && (
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                            imageApiTestResult.modelFound
                              ? "bg-emerald-100/80 text-emerald-800"
                              : "bg-amber-100/80 text-amber-800"
                          }`}
                        >
                          {imageApiTestResult.modelFound
                            ? "Model tersedia"
                            : "Model tidak di /models"}
                        </span>
                      )}
                    </div>
                    <p className="break-words">{imageApiTestResult.message}</p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 8. Action Buttons */}
        <div className="flex flex-col gap-2.5 p-4 sm:flex-row sm:p-5">
          <button
            type="submit"
            disabled={saving}
            className="btn-primary flex-1 py-2.5 font-semibold"
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Menyimpan...</span>
              </>
            ) : (
              <>
                <Save className="h-4 w-4" strokeWidth={1.65} />
                <span>Simpan</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleTriggerNow()}
            disabled={triggering || saving}
            className="btn-secondary flex-1 py-2.5 font-semibold"
          >
            {triggering ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Mengirim Pemicu...</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" strokeWidth={1.65} />
                <span>Tes Posting 1x Sekarang</span>
              </>
            )}
          </button>
        </div>
      </form>

      {/* Auto-Post History List */}
      <section className="card-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2">
            <PenSquare className="h-4 w-4 text-zinc-400" strokeWidth={1.5} />
            <h2 className="text-sm font-semibold text-zinc-950">
              Riwayat Postingan
            </h2>
          </div>
          <span className="font-mono text-xs tabular-nums text-zinc-400">
            {history.length} terbaru
          </span>
        </div>

        {history.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-zinc-500">
            Belum ada riwayat Auto-Post. Aktifkan sakelar atau tekan{" "}
            <strong className="font-medium text-zinc-800">
              Tes Posting 1x Sekarang
            </strong>
            .
          </div>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {history.map((item) => {
              const imageUrl = item.imageFilename
                ? `/api/autopost-images/${encodeURIComponent(item.imageFilename)}`
                : null;
              const isPosted = item.status === "POSTED";

              return (
                <li key={item.id} className="p-4 sm:px-5">
                  <div className="flex gap-3.5">
                    {/* Thumbnail */}
                    {imageUrl ? (
                      <button
                        type="button"
                        onClick={() => setPreviewItem(item)}
                        className="group relative h-20 w-20 shrink-0 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100 focus:outline-none focus:ring-2 focus:ring-zinc-900"
                        title="Lihat foto penuh"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={imageUrl}
                          alt={item.topic}
                          className="h-full w-full object-cover transition-transform group-hover:scale-105"
                          loading="lazy"
                        />
                      </button>
                    ) : (
                      <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-400">
                        <ImageIcon className="h-5 w-5" strokeWidth={1.5} />
                      </div>
                    )}

                    {/* Details */}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${
                              isPosted
                                ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-700"
                                : "border-rose-200/80 bg-rose-50/70 text-rose-700"
                            }`}
                          >
                            {item.status}
                          </span>
                          <span className="truncate text-[11px] text-zinc-500">
                            {item.location}
                          </span>
                        </div>
                        <time className="font-mono text-[11px] tabular-nums text-zinc-400">
                          {formatDateTime(item.createdAt)}
                        </time>
                      </div>

                      <div className="text-xs font-semibold text-zinc-950 sm:text-sm">
                        {item.topic}
                      </div>

                      {item.caption && (
                        <p className="whitespace-pre-line text-xs leading-relaxed text-zinc-600">
                          {item.caption}
                        </p>
                      )}

                      {item.errorMessage && (() => {
                        const errInfo = summarizeAutoPostError(
                          item.errorMessage
                        );
                        const isExpanded = Boolean(expandedErrorIds[item.id]);

                        return (
                          <div className="rounded-lg bg-rose-50/70 px-2.5 py-1.5 text-[11px] text-rose-700">
                            <div className="flex items-center justify-between gap-2">
                              <p className="min-w-0 truncate leading-snug">
                                {errInfo.summary}
                              </p>
                              {errInfo.hasDetail && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedErrorIds((prev) => ({
                                      ...prev,
                                      [item.id]: !prev[item.id],
                                    }))
                                  }
                                  className="shrink-0 font-medium text-rose-800 underline decoration-rose-300 underline-offset-2 hover:text-rose-950"
                                >
                                  {isExpanded ? "Tutup" : "Detail"}
                                </button>
                              )}
                            </div>

                            {isExpanded && (
                              <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-all border-t border-rose-200/70 pt-2 font-mono text-[10.5px] leading-relaxed text-rose-800">
                                {errInfo.formattedDetail}
                              </pre>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Lightbox Image Preview Modal */}
      {previewItem && previewItem.imageFilename && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 p-4 backdrop-blur-[2px]"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-200 bg-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-zinc-950">
                  {previewItem.topic}
                </div>
                <div className="text-[11px] text-zinc-500">
                  {previewItem.location} ·{" "}
                  <span className="font-mono tabular-nums">
                    {formatDateTime(previewItem.createdAt)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="Tutup pratinjau"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950"
              >
                <X className="h-4 w-4" strokeWidth={1.65} />
              </button>
            </div>
            <div className="bg-[#f8f8f8]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/autopost-images/${encodeURIComponent(previewItem.imageFilename)}`}
                alt={previewItem.topic}
                className="max-h-[65vh] w-full object-contain"
              />
            </div>
            {previewItem.caption && (
              <div className="border-t border-zinc-100 px-4 py-3 text-xs leading-relaxed text-zinc-700">
                {previewItem.caption}
              </div>
            )}
          </div>
        </div>
      )}
        </>
      )}

      {activeTab === "reply" && (
        <>
          {/* Ringkasan Kuota Singkat */}
          <section
            aria-label="Ringkasan kuota Auto-Respon"
            className="card-surface grid grid-cols-3 divide-x divide-zinc-100"
          >
            <div className="px-3.5 py-3.5 sm:px-5">
              <div className="text-[11px] font-medium text-zinc-500">
                Terkirim Jam Ini
              </div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="font-mono text-xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-2xl">
                  {replySummary.repliedThisHour}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                  /{replySummary.hourlyLimit}
                </span>
              </div>
            </div>

            <div className="px-3.5 py-3.5 sm:px-5">
              <div className="text-[11px] font-medium text-zinc-500">
                Hari Ini
              </div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="font-mono text-xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-2xl">
                  {replySummary.repliedToday}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                  /{replySummary.dailyLimit}
                </span>
              </div>
            </div>

            <div className="px-3.5 py-3.5 sm:px-5">
              <div className="text-[11px] font-medium text-zinc-500">
                Antrean
              </div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="font-mono text-xl font-semibold tabular-nums tracking-tight text-zinc-950 sm:text-2xl">
                  {replySummary.queuedCount}
                </span>
              </div>
            </div>
          </section>

          {/* Reply Feedback Banner */}
          {replyFeedback && (
            <div
              className={`flex items-start gap-2.5 rounded-2xl border px-4 py-3 text-xs sm:text-sm ${
                replyFeedback.type === "ok"
                  ? "border-emerald-200/80 bg-emerald-50/70 text-emerald-800"
                  : "border-rose-200/80 bg-rose-50/70 text-rose-800"
              }`}
            >
              {replyFeedback.type === "ok" ? (
                <CheckCircle2
                  className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                  strokeWidth={1.65}
                />
              ) : (
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                  strokeWidth={1.65}
                />
              )}
              <span>{replyFeedback.text}</span>
            </div>
          )}

          {/* Kartu Pengaturan Auto-Respon Satu Kolom (Hairline Dividers) */}
          <form
            onSubmit={handleSaveAutoReply}
            className="card-surface divide-y divide-zinc-100"
          >
            {/* 1. Sakelar Auto-Respon Komentar */}
            <div className="flex items-center justify-between gap-4 p-4 sm:p-5">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-zinc-950">
                  Auto-Respon Komentar
                </div>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">
                  Balas komentar baru secara bergantian dengan jeda natural di
                  browser yang sama.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoReplyEnabled}
                onClick={() => setAutoReplyEnabled((prev) => !prev)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  autoReplyEnabled ? "bg-[#0a0a0a]" : "bg-zinc-200"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    autoReplyEnabled ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            </div>

            {/* 2. Pilihan Sumber */}
            <div className="p-4 sm:p-5">
              <span className="label-base">Sumber Postingan</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={autoReplySource === "autopost_only"}
                  onClick={() => setAutoReplySource("autopost_only")}
                  className={`rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                    autoReplySource === "autopost_only"
                      ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
                  }`}
                >
                  Auto-Post saja
                </button>
                <button
                  type="button"
                  aria-pressed={autoReplySource === "autopost_and_profile"}
                  onClick={() => setAutoReplySource("autopost_and_profile")}
                  className={`rounded-xl border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                    autoReplySource === "autopost_and_profile"
                      ? "border-[#0a0a0a] bg-[#0a0a0a] text-white"
                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 hover:bg-zinc-50"
                  }`}
                >
                  Auto-Post + Profil terbaru
                </button>
              </div>
              <p className="helper-text">
                {autoReplySource === "autopost_only"
                  ? "Hanya memantau komentar pada postingan yang dibuat oleh Auto-Post."
                  : "Memantau postingan Auto-Post ditambah 3–5 postingan terbaru di profil Anda."}
              </p>
            </div>

            {/* 3. Batas Umur Postingan (jam) */}
            <div className="p-4 sm:p-5">
              <label htmlFor="autoreply-max-age" className="label-base">
                Batas Umur Postingan (jam)
              </label>
              <input
                id="autoreply-max-age"
                type="number"
                min={1}
                max={336}
                step={1}
                value={autoReplyMaxPostAgeHours}
                onChange={(e) =>
                  setAutoReplyMaxPostAgeHours(Number(e.target.value))
                }
                className="input-base font-mono tabular-nums"
                required
              />
              <p className="helper-text">
                Postingan lebih lama dari batas ini tidak lagi dipindai.
              </p>
            </div>

            {/* 4. Polling Min–Maks (menit) */}
            <div className="p-4 sm:p-5">
              <span className="label-base">Interval Polling (menit)</span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="autoreply-poll-min"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Minimum
                  </label>
                  <input
                    id="autoreply-poll-min"
                    type="number"
                    min={1}
                    max={720}
                    step={1}
                    value={autoReplyPollMinMinutes}
                    onChange={(e) =>
                      setAutoReplyPollMinMinutes(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="autoreply-poll-max"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Maksimum
                  </label>
                  <input
                    id="autoreply-poll-max"
                    type="number"
                    min={1}
                    max={1440}
                    step={1}
                    value={autoReplyPollMaxMinutes}
                    onChange={(e) =>
                      setAutoReplyPollMaxMinutes(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
              </div>
              <p className="helper-text">
                Rentang waktu acak antar pemindaian komentar baru.
              </p>
            </div>

            {/* 5. Tunda Balas Min–Maks (menit) */}
            <div className="p-4 sm:p-5">
              <span className="label-base">Tunda Balas (menit)</span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="autoreply-delay-min"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Minimum
                  </label>
                  <input
                    id="autoreply-delay-min"
                    type="number"
                    min={0}
                    max={360}
                    step={1}
                    value={autoReplyDelayMinMinutes}
                    onChange={(e) =>
                      setAutoReplyDelayMinMinutes(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="autoreply-delay-max"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Maksimum
                  </label>
                  <input
                    id="autoreply-delay-max"
                    type="number"
                    min={0}
                    max={720}
                    step={1}
                    value={autoReplyDelayMaxMinutes}
                    onChange={(e) =>
                      setAutoReplyDelayMaxMinutes(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
              </div>
              <p className="helper-text">
                Jeda antrean acak sebelum balasan dikirim agar tidak instan.
              </p>
            </div>

            {/* 6. Kuota per Jam / Harian */}
            <div className="p-4 sm:p-5">
              <span className="label-base">Kuota Balasan</span>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="autoreply-max-hour"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Per Jam
                  </label>
                  <input
                    id="autoreply-max-hour"
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    value={autoReplyMaxPerHour}
                    onChange={(e) =>
                      setAutoReplyMaxPerHour(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="autoreply-max-day"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Per Hari (WIB)
                  </label>
                  <input
                    id="autoreply-max-day"
                    type="number"
                    min={1}
                    max={500}
                    step={1}
                    value={autoReplyMaxPerDay}
                    onChange={(e) =>
                      setAutoReplyMaxPerDay(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
              </div>
              <p className="helper-text">
                Mencakup balasan teks maupun reaksi Like-only.
              </p>
            </div>

            {/* 7. Peluang Like-only (%) */}
            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="autoreply-like-only"
                  className="label-base !mb-0"
                >
                  Peluang Like-only (%)
                </label>
                <span className="font-mono text-xs tabular-nums text-zinc-500">
                  {Math.max(0, Math.min(100, Number(autoReplyLikeOnlyChance) || 0))}%
                </span>
              </div>
              <div className="mt-1.5">
                <input
                  id="autoreply-like-only"
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={autoReplyLikeOnlyChance}
                  onChange={(e) =>
                    setAutoReplyLikeOnlyChance(Number(e.target.value))
                  }
                  className="input-base font-mono tabular-nums"
                  required
                />
              </div>
              <p className="helper-text">
                Persentase komentar pendek non-pertanyaan yang cukup diberi Like
                tanpa balasan teks.
              </p>
            </div>

            {/* 8. Jam Aktif WIB (mulai–selesai) */}
            <div className="p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="label-base !mb-0">Jam Aktif (WIB)</span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                  {autoReplyActiveStartHour === autoReplyActiveEndHour
                    ? "24 jam"
                    : `${formatHourWib(autoReplyActiveStartHour)}–${formatHourWib(autoReplyActiveEndHour)} WIB`}
                </span>
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="autoreply-start-hour"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Mulai (0–23)
                  </label>
                  <input
                    id="autoreply-start-hour"
                    type="number"
                    min={0}
                    max={23}
                    step={1}
                    value={autoReplyActiveStartHour}
                    onChange={(e) =>
                      setAutoReplyActiveStartHour(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="autoreply-end-hour"
                    className="mb-1 block text-[11px] text-zinc-500"
                  >
                    Selesai (0–23)
                  </label>
                  <input
                    id="autoreply-end-hour"
                    type="number"
                    min={0}
                    max={23}
                    step={1}
                    value={autoReplyActiveEndHour}
                    onChange={(e) =>
                      setAutoReplyActiveEndHour(Number(e.target.value))
                    }
                    className="input-base font-mono tabular-nums"
                    required
                  />
                </div>
              </div>
              <p className="helper-text">
                Di luar jam aktif, antrean ditunda otomatis ke jam mulai WIB
                berikutnya.
              </p>
            </div>

            {/* 9. Tombol Simpan */}
            <div className="p-4 sm:p-5">
              <button
                type="submit"
                disabled={savingReply}
                className="btn-primary w-full py-2.5 font-semibold"
              >
                {savingReply ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Menyimpan...</span>
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4" strokeWidth={1.65} />
                    <span>Simpan</span>
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Riwayat Balasan */}
          <section className="card-surface overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3.5 sm:px-5">
              <div className="flex items-center gap-2">
                <MessageSquare
                  className="h-4 w-4 text-zinc-400"
                  strokeWidth={1.5}
                />
                <h2 className="text-sm font-semibold text-zinc-950">
                  Riwayat Balasan
                </h2>
              </div>
              <span className="font-mono text-xs tabular-nums text-zinc-400">
                {replyHistory.length} terbaru
              </span>
            </div>

            {replyHistory.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-zinc-500">
                Belum ada riwayat komentar. Aktifkan sakelar{" "}
                <strong className="font-medium text-zinc-800">
                  Auto-Respon Komentar
                </strong>{" "}
                untuk mulai memantau komentar masuk.
              </div>
            ) : (
              <ul className="divide-y divide-zinc-100">
                {replyHistory.map((item) => {
                  const isQueued = item.status === "QUEUED";
                  const isPendingLikeOnly =
                    item.status === "LIKED_ONLY" && !item.repliedAt;
                  const scheduledLabel =
                    isQueued || isPendingLikeOnly
                      ? formatScheduledWibCountdown(
                          item.scheduledReplyAt,
                          nowMs
                        )
                      : null;
                  const timestampIso = item.repliedAt || item.createdAt;

                  return (
                    <li key={item.id} className="space-y-2 p-4 sm:px-5">
                      {/* Baris Meta: Badge + Countdown + Penulis + Waktu */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase ${getReplyStatusBadgeClass(
                              item.status
                            )}`}
                          >
                            {item.status}
                          </span>

                          {scheduledLabel && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-zinc-500">
                              <Clock
                                className="h-3 w-3 shrink-0 text-zinc-400"
                                strokeWidth={1.5}
                              />
                              <span>{scheduledLabel}</span>
                            </span>
                          )}

                          <span className="truncate text-xs font-medium text-zinc-900">
                            {item.authorName}
                          </span>
                        </div>

                        <time className="font-mono text-[11px] tabular-nums text-zinc-400">
                          {formatDateTime(timestampIso)}
                        </time>
                      </div>

                      {/* Potongan Komentar Target */}
                      <p className="line-clamp-2 text-xs leading-relaxed text-zinc-600">
                        {item.commentText}
                      </p>

                      {/* Potongan Balasan Kita */}
                      {item.replyText && (
                        <div className="flex items-start gap-1.5 border-l-2 border-zinc-200 pl-2.5 text-xs leading-relaxed text-zinc-900">
                          <CornerDownRight
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400"
                            strokeWidth={1.65}
                          />
                          <p className="line-clamp-3 min-w-0 flex-1">
                            {item.replyText}
                          </p>
                        </div>
                      )}

                      {!item.replyText && item.status === "LIKED_ONLY" && (
                        <div className="text-[11px] text-zinc-500">
                          {isPendingLikeOnly
                            ? "Dijadwalkan reaksi Like saja."
                            : "Diberi reaksi Like saja."}
                        </div>
                      )}

                      {item.status === "SKIPPED" && item.errorMessage && (
                        <p className="truncate text-[11px] text-zinc-500">
                          {item.errorMessage}
                        </p>
                      )}

                      {/* FAILED: 1 baris ringkas + detail lengkap di balik toggle Detail */}
                      {item.status === "FAILED" && item.errorMessage && (() => {
                        const errInfo = summarizeAutoPostError(
                          item.errorMessage
                        );
                        const isExpanded = Boolean(
                          expandedReplyErrorIds[item.id]
                        );

                        return (
                          <div className="rounded-lg bg-rose-50/70 px-2.5 py-1.5 text-[11px] text-rose-700">
                            <div className="flex items-center justify-between gap-2">
                              <p className="min-w-0 truncate leading-snug">
                                {errInfo.summary}
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedReplyErrorIds((prev) => ({
                                    ...prev,
                                    [item.id]: !prev[item.id],
                                  }))
                                }
                                className="shrink-0 font-medium text-rose-800 underline decoration-rose-300 underline-offset-2 hover:text-rose-950"
                              >
                                {isExpanded ? "Tutup" : "Detail"}
                              </button>
                            </div>

                            {isExpanded && (
                              <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-all border-t border-rose-200/70 pt-2 font-mono text-[10.5px] leading-relaxed text-rose-800">
                                {errInfo.formattedDetail}
                              </pre>
                            )}
                          </div>
                        );
                      })()}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
