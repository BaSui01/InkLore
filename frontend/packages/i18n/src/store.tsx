/**
 * @inklore/i18n - 国际化上下文与 Hook
 * 支持 React19，具备参数插值与安全降级能力
 */

import React, { createContext, useContext, useState, useCallback, useMemo, useEffect } from "react";
import { Locale, TranslationFunction, TranslationParamValue, TranslationParamMap, I18nContextValue } from "./types";
import { foundationZhCN } from "./locales/foundation-zh-CN";

const I18N_STORAGE_KEY = "inklore_locale";
const loadedEnCache = new WeakMap<() => Promise<Record<string, string>>, Record<string, string>>();

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  children: React.ReactNode;
  defaultLocale?: Locale;
  zhDict?: Record<string, string>;
  loadEnDict?: () => Promise<Record<string, string>>;
}

export function I18nProvider({
  children,
  defaultLocale,
  zhDict = foundationZhCN,
  loadEnDict,
}: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    if (defaultLocale) return defaultLocale;
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(I18N_STORAGE_KEY);
      if (saved === "zh-CN" || saved === "en-US") {
        return saved;
      }
    }
    if (typeof navigator !== "undefined" && navigator.language) {
      return navigator.language.startsWith("zh") ? "zh-CN" : "en-US";
    }
    return "zh-CN";
  });

  const [enDict, setEnDict] = useState<Record<string, string> | null>(() =>
    loadEnDict ? loadedEnCache.get(loadEnDict) ?? null : null
  );

  // 按需懒加载英文词库
  useEffect(() => {
    if (locale !== "en-US" || !loadEnDict) return;
    const cached = loadedEnCache.get(loadEnDict);
    if (cached) {
      setEnDict(cached);
      return;
    }
    let alive = true;
    void loadEnDict()
      .then((dict) => {
        loadedEnCache.set(loadEnDict, dict);
        if (alive) {
          setEnDict(dict);
        }
      })
      .catch(() => {
        // 加载失败时回退至默认中文词典，保持界面可用
      });
    return () => {
      alive = false;
    };
  }, [locale, loadEnDict]);

  // 同步文档 lang 属性以保证屏幕阅读器朗读与断词规则准确
  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  // 跨标签页同步语言设置
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== I18N_STORAGE_KEY) return;
      if (event.newValue === "zh-CN" || event.newValue === "en-US") {
        setLocaleState(event.newValue);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(I18N_STORAGE_KEY, newLocale);
      } catch {}
    }
  }, []);

  const t: TranslationFunction = useCallback(
    (key: string, ...args: (TranslationParamValue | TranslationParamMap)[]): string => {
      const dict = locale === "en-US" && enDict ? enDict : zhDict;
      let text = dict[key] || zhDict[key] || key;

      if (args.length === 0) return text;

      // 检查第一个参数是否为对象 map
      if (args.length === 1 && typeof args[0] === "object" && args[0] !== null && !Array.isArray(args[0])) {
        const params = args[0] as TranslationParamMap;
        Object.entries(params).forEach(([k, v]) => {
          text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
        });
        return text;
      }

      // 如果第一个参数是数组
      if (args.length === 1 && Array.isArray(args[0])) {
        const arr = args[0] as TranslationParamValue[];
        arr.forEach((val, idx) => {
          text = text.replace(new RegExp(`\\{${idx}\\}`, "g"), String(val));
        });
        return text;
      }

      // 展开参数列表 t("key", arg0, arg1, ...)
      args.forEach((val, idx) => {
        text = text.replace(new RegExp(`\\{${idx}\\}`, "g"), String(val));
      });

      return text;
    },
    [locale, enDict, zhDict]
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    const tFallback: TranslationFunction = (k, ...args) => {
      let text = foundationZhCN[k] || k;
      args.forEach((val, idx) => {
        text = text.replace(new RegExp(`\\{${idx}\\}`, "g"), String(val));
      });
      return text;
    };
    return {
      locale: "zh-CN",
      setLocale: () => {},
      t: tFallback,
    };
  }
  return ctx;
}

export function useTranslation() {
  const { t, locale, setLocale } = useI18n();
  return { t, locale, setLocale };
}
