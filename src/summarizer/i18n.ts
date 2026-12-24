/**
 * Universal Multi-Language Support & Dynamic UI Localization for Video Summarizer.
 * Supports ANY target language (all 60+ VOT locales / subtitle languages / browser locales),
 * auto-detecting the source language of YandexGPT's summary and translating both
 * summary content and UI strings to the target language dynamically!
 */

import { localizationProvider } from "../localization/localizationProvider";
import { detect, translate } from "../utils/translateApis";
import type { SummaryResult } from "./cache";

export type SummaryLocaleStrings = {
  buttonLabel: string;
  buttonTooltip: string;
  drawerTitle: string;
  copyTitle: string;
  copiedToast: string;
  closeTitle: string;
  emptyPrompt: string;
  noTheses: string;
  loadingMain: string;
  loadingEta: (sec: number) => string;
  loadingDefault: string;
  overviewTitle: string;
  overviewBadge: string;
  overviewToggleTitle: string;
  overviewGenerating: string;
  chapterFallback: string;
  seekToTimecode: (tc: string) => string;
  retryButton: string;
  errorDefault: string;
  errorNoVideo: string;
  copyOverviewHeader: string;
  copyChaptersHeader: string;
};

type RawSummaryTemplateStrings = {
  buttonLabel: string;
  buttonTooltip: string;
  drawerTitle: string;
  copyTitle: string;
  copiedToast: string;
  closeTitle: string;
  emptyPrompt: string;
  noTheses: string;
  loadingMain: string;
  loadingEtaTemplate: string; // contains {0}
  loadingDefault: string;
  overviewTitle: string;
  overviewBadge: string;
  overviewToggleTitle: string;
  overviewGenerating: string;
  chapterFallback: string;
  seekToTimecodeTemplate: string; // contains {0}
  retryButton: string;
  errorDefault: string;
  errorNoVideo: string;
  copyOverviewHeader: string;
  copyChaptersHeader: string;
};

const TEMPLATE_EN: RawSummaryTemplateStrings = {
  buttonLabel: "Summary",
  buttonTooltip: "Get an AI video summary with key timestamps (YandexGPT)",
  drawerTitle: "Summary",
  copyTitle: "Copy summary",
  copiedToast: "Copied!",
  closeTitle: "Close panel",
  emptyPrompt:
    "Click “Summary” to generate key takeaways and clickable timestamps.",
  noTheses: "No summary or key takeaways are available for this video.",
  loadingMain: "AI is analyzing the audio track and key points",
  loadingEtaTemplate: "Estimated time: ~{0} sec.",
  loadingDefault: "Processing video with neural network...",
  overviewTitle: "Key Takeaways",
  overviewBadge: "TL;DR",
  overviewToggleTitle: "Collapse / expand overview",
  overviewGenerating: "YandexGPT is extracting key takeaways...",
  chapterFallback: "Chapter",
  seekToTimecodeTemplate: "Jump to {0}",
  retryButton: "Try again",
  errorDefault: "An error occurred while generating the summary",
  errorNoVideo: "Could not detect video on this page",
  copyOverviewHeader: "💡 KEY TAKEAWAYS (YandexGPT):",
  copyChaptersHeader: "⏱️ CHAPTER SUMMARY:",
};

const BUILTIN_TEMPLATES: Record<string, RawSummaryTemplateStrings> = {
  en: TEMPLATE_EN,
  ru: {
    buttonLabel: "Пересказ",
    buttonTooltip:
      "Получить краткий пересказ видео с ключевыми таймкодами (YandexGPT)",
    drawerTitle: "Пересказ",
    copyTitle: "Скопировать пересказ",
    copiedToast: "Скопировано!",
    closeTitle: "Закрыть панель",
    emptyPrompt:
      "Нажмите «Пересказ», чтобы получить краткое содержание видео с таймкодами.",
    noTheses: "Пересказ для этого видео отсутствует или не содержит тезисов.",
    loadingMain: "ИИ анализирует аудиодорожку и тезисы",
    loadingEtaTemplate: "Примерное время: ~{0} сек.",
    loadingDefault: "Обработка видео нейросетью...",
    overviewTitle: "Главное из видео",
    overviewBadge: "ИТОГ",
    overviewToggleTitle: "Свернуть / развернуть итог",
    overviewGenerating: "Нейросеть YandexGPT выделяет главное...",
    chapterFallback: "Раздел",
    seekToTimecodeTemplate: "Перейти к {0}",
    retryButton: "Повторить попытку",
    errorDefault: "Произошла ошибка при получении пересказа",
    errorNoVideo: "Не удалось определить видео на странице",
    copyOverviewHeader: "💡 ГЛАВНОЕ ИЗ ВИДЕО (YandexGPT):",
    copyChaptersHeader: "⏱️ СОДЕРЖАНИЕ ПО ГЛАВАМ:",
  },
  kk: {
    buttonLabel: "Мазмұндама",
    buttonTooltip:
      "Бейненің негізгі таймкодтары бар қысқаша мазмұндамасын алу (YandexGPT)",
    drawerTitle: "Мазмұндама",
    copyTitle: "Мазмұндаманы көшіру",
    copiedToast: "Көшірілді!",
    closeTitle: "Панельді жабу",
    emptyPrompt:
      "Таймкодтары бар қысқаша мазмұн алу үшін «Мазмұндама» түймесін басыңыз.",
    noTheses: "Бұл бейне үшін мазмұндама жоқ немесе тезистер табылмады.",
    loadingMain: "ЖИ аудиожол мен тезистерді талдап жатыр",
    loadingEtaTemplate: "Шамамен уақыты: ~{0} сек.",
    loadingDefault: "Бейне нейрожелімен өңделуде...",
    overviewTitle: "Бейнедегі ең бастысы",
    overviewBadge: "ҚОРЫТЫНДЫ",
    overviewToggleTitle: "Қорытындыны жию / жаю",
    overviewGenerating: "YandexGPT нейрожелісі ең бастысын бөліп жатыр...",
    chapterFallback: "Бөлім",
    seekToTimecodeTemplate: "{0} уақытына өту",
    retryButton: "Қайталап көру",
    errorDefault: "Мазмұндаманы алу кезінде қате пайда болды",
    errorNoVideo: "Беттегі бейнені анықтау мүмкін болмады",
    copyOverviewHeader: "💡 БЕЙНЕДЕГІ ЕҢ БАСТЫСЫ (YandexGPT):",
    copyChaptersHeader: "⏱️ БӨЛІМДЕР БОЙЫНША МАЗМҰНЫ:",
  },
  uk: {
    buttonLabel: "Переказ",
    buttonTooltip:
      "Отримати стислий переказ відео з ключовими таймкодами (YandexGPT)",
    drawerTitle: "Переказ",
    copyTitle: "Скопіювати переказ",
    copiedToast: "Скопійовано!",
    closeTitle: "Закрити панель",
    emptyPrompt:
      "Натисніть «Переказ», щоб отримати стислий зміст відео з таймкодами.",
    noTheses: "Переказ для цього відео відсутній або не містить тез.",
    loadingMain: "ШІ аналізує аудіодоріжку та тези",
    loadingEtaTemplate: "Орієнтовний час: ~{0} сек.",
    loadingDefault: "Обробка відео нейромережею...",
    overviewTitle: "Головне з відео",
    overviewBadge: "ПІДСУМОК",
    overviewToggleTitle: "Згорнути / розгорнути підсумок",
    overviewGenerating: "Нейромережа YandexGPT виділяє головне...",
    chapterFallback: "Розділ",
    seekToTimecodeTemplate: "Перейти до {0}",
    retryButton: "Спробувати ще раз",
    errorDefault: "Сталася помилка під час отримання переказу",
    errorNoVideo: "Не вдалося визначити відео на сторінці",
    copyOverviewHeader: "💡 ГОЛОВНЕ З ВІДЕО (YandexGPT):",
    copyChaptersHeader: "⏱️ ЗМІСТ ЗА РОЗДІЛАМИ:",
  },
  de: {
    buttonLabel: "Zusammenfassung",
    buttonTooltip:
      "KI-Videozusammenfassung mit Zeitstempeln abrufen (YandexGPT)",
    drawerTitle: "Zusammenfassung",
    copyTitle: "Zusammenfassung kopieren",
    copiedToast: "Kopiert!",
    closeTitle: "Panel schließen",
    emptyPrompt:
      "Klicken Sie auf „Zusammenfassung“, um Kernaussagen und Zeitstempel zu erhalten.",
    noTheses: "Für dieses Video ist keine Zusammenfassung verfügbar.",
    loadingMain: "KI analysiert Tonspur und Kernaussagen",
    loadingEtaTemplate: "Geschätzte Dauer: ~{0} Sek.",
    loadingDefault: "Video wird vom neuronalen Netz verarbeitet...",
    overviewTitle: "Das Wichtigste",
    overviewBadge: "FAZIT",
    overviewToggleTitle: "Fazit ein-/ausklappen",
    overviewGenerating: "YandexGPT extrahiert die wichtigsten Punkte...",
    chapterFallback: "Kapitel",
    seekToTimecodeTemplate: "Springe zu {0}",
    retryButton: "Erneut versuchen",
    errorDefault: "Fehler beim Abrufen der Zusammenfassung",
    errorNoVideo: "Video auf dieser Seite konnte nicht erkannt werden",
    copyOverviewHeader: "💡 DAS WICHTIGSTE (YandexGPT):",
    copyChaptersHeader: "⏱️ KAPITELÜBERSICHT:",
  },
  es: {
    buttonLabel: "Resumen",
    buttonTooltip: "Obtener resumen del video con marcas de tiempo (YandexGPT)",
    drawerTitle: "Resumen",
    copyTitle: "Copiar resumen",
    copiedToast: "¡Copiado!",
    closeTitle: "Cerrar panel",
    emptyPrompt:
      "Haz clic en «Resumen» para obtener las ideas clave y marcas de tiempo.",
    noTheses: "No hay resumen disponible para este video.",
    loadingMain: "La IA está analizando el audio y los puntos clave",
    loadingEtaTemplate: "Tiempo estimado: ~{0} s",
    loadingDefault: "Procesando video con red neuronal...",
    overviewTitle: "Lo más importante",
    overviewBadge: "CLAVE",
    overviewToggleTitle: "Contraer / expandir resumen",
    overviewGenerating: "YandexGPT está extrayendo las ideas principales...",
    chapterFallback: "Capítulo",
    seekToTimecodeTemplate: "Ir a {0}",
    retryButton: "Reintentar",
    errorDefault: "Ocurrió un error al generar el resumen",
    errorNoVideo: "No se pudo detectar el video en la página",
    copyOverviewHeader: "💡 IDEAS CLAVE (YandexGPT):",
    copyChaptersHeader: "⏱️ RESUMEN POR CAPÍTULOS:",
  },
  fr: {
    buttonLabel: "Résumé",
    buttonTooltip:
      "Obtenir un résumé IA de la vidéo avec repères temporels (YandexGPT)",
    drawerTitle: "Résumé",
    copyTitle: "Copier le résumé",
    copiedToast: "Copié !",
    closeTitle: "Fermer le panneau",
    emptyPrompt:
      "Cliquez sur « Résumé » pour générer les points clés et les repères temporels.",
    noTheses: "Aucun résumé n'est disponible pour cette vidéo.",
    loadingMain: "L'IA analyse la piste audio et les points clés",
    loadingEtaTemplate: "Temps estimé : ~{0} s",
    loadingDefault: "Traitement de la vidéo par le réseau neuronal...",
    overviewTitle: "Points clés",
    overviewBadge: "ESSENTIEL",
    overviewToggleTitle: "Réduire / développer",
    overviewGenerating: "YandexGPT extrait les points essentiels...",
    chapterFallback: "Chapitre",
    seekToTimecodeTemplate: "Aller à {0}",
    retryButton: "Réessayer",
    errorDefault: "Une erreur est survenue lors de la génération du résumé",
    errorNoVideo: "Impossible de détecter la vidéo sur cette page",
    copyOverviewHeader: "💡 POINTS CLÉS (YandexGPT) :",
    copyChaptersHeader: "⏱️ RÉSUMÉ PAR CHAPITRES :",
  },
  it: {
    buttonLabel: "Riassunto",
    buttonTooltip:
      "Ottieni un riassunto IA del video con timestamp (YandexGPT)",
    drawerTitle: "Riassunto",
    copyTitle: "Copia riassunto",
    copiedToast: "Copiato!",
    closeTitle: "Chiudi pannello",
    emptyPrompt:
      "Fai clic su «Riassunto» per generare i punti chiave e i timestamp.",
    noTheses: "Nessun riassunto disponibile per questo video.",
    loadingMain: "L'IA sta analizzando l'audio e i punti principali",
    loadingEtaTemplate: "Tempo stimato: ~{0} sec.",
    loadingDefault: "Elaborazione del video tramite rete neurale...",
    overviewTitle: "Punti principali",
    overviewBadge: "SINTESI",
    overviewToggleTitle: "Comprimi / espandi sintesi",
    overviewGenerating: "YandexGPT sta estraendo i punti principali...",
    chapterFallback: "Capitolo",
    seekToTimecodeTemplate: "Vai a {0}",
    retryButton: "Riprova",
    errorDefault:
      "Si è verificato un errore durante la generazione del riassunto",
    errorNoVideo: "Impossibile rilevare il video nella pagina",
    copyOverviewHeader: "💡 PUNTI PRINCIPALI (YandexGPT):",
    copyChaptersHeader: "⏱️ RIASSUNTO PER CAPITOLI:",
  },
  pt: {
    buttonLabel: "Resumo",
    buttonTooltip:
      "Obter resumo do vídeo por IA com marcações de tempo (YandexGPT)",
    drawerTitle: "Resumo",
    copyTitle: "Copiar resumo",
    copiedToast: "Copiado!",
    closeTitle: "Fechar painel",
    emptyPrompt:
      "Clique em «Resumo» para gerar os principais pontos e marcações de tempo.",
    noTheses: "Nenhum resumo disponível para este vídeo.",
    loadingMain: "A IA está analisando o áudio e os tópicos principais",
    loadingEtaTemplate: "Tempo estimado: ~{0} s",
    loadingDefault: "Processando vídeo com rede neural...",
    overviewTitle: "Principais pontos",
    overviewBadge: "RESUMO",
    overviewToggleTitle: "Recolher / expandir resumo",
    overviewGenerating: "YandexGPT está destacando o essencial...",
    chapterFallback: "Capítulo",
    seekToTimecodeTemplate: "Ir para {0}",
    retryButton: "Tentar novamente",
    errorDefault: "Ocorreu um erro ao gerar o resumo",
    errorNoVideo: "Não foi possível detectar o vídeo nesta página",
    copyOverviewHeader: "💡 PRINCIPAIS PONTOS (YandexGPT):",
    copyChaptersHeader: "⏱️ RESUMO POR CAPÍTULOS:",
  },
  tr: {
    buttonLabel: "Özet",
    buttonTooltip: "Zaman damgalı yapay zeka video özeti al (YandexGPT)",
    drawerTitle: "Özet",
    copyTitle: "Özeti kopyala",
    copiedToast: "Kopyalandı!",
    closeTitle: "Paneli kapat",
    emptyPrompt:
      "Önemli noktaları ve zaman damgalarını görmek için «Özet» düğmesine tıklayın.",
    noTheses: "Bu video için özet bulunamadı.",
    loadingMain: "Yapay zeka ses parçasını ve ana fikirleri analiz ediyor",
    loadingEtaTemplate: "Tahmini süre: ~{0} sn.",
    loadingDefault: "Video sinir ağı tarafından işleniyor...",
    overviewTitle: "Videodan Öne Çıkanlar",
    overviewBadge: "ÖZET",
    overviewToggleTitle: "Özeti daralt / genişlet",
    overviewGenerating: "YandexGPT en önemli noktaları çıkarıyor...",
    chapterFallback: "Bölüm",
    seekToTimecodeTemplate: "{0} konumuna git",
    retryButton: "Tekrar dene",
    errorDefault: "Özet alınırken bir hata oluştu",
    errorNoVideo: "Sayfadaki video algılanamadı",
    copyOverviewHeader: "💡 ÖNE ÇIKANLAR (YandexGPT):",
    copyChaptersHeader: "⏱️ BÖLÜMLERE GÖRE ÖZET:",
  },
  pl: {
    buttonLabel: "Streszczenie",
    buttonTooltip:
      "Uzyskaj streszczenie wideo AI ze znacznikami czasu (YandexGPT)",
    drawerTitle: "Streszczenie",
    copyTitle: "Kopiuj streszczenie",
    copiedToast: "Skopiowano!",
    closeTitle: "Zamknij panel",
    emptyPrompt:
      "Kliknij „Streszczenie”, aby wygenerować kluczowe wnioski i znaczniki czasu.",
    noTheses: "Brak dostępnego streszczenia dla tego filmu.",
    loadingMain: "AI analizuje ścieżkę dźwiękową i kluczowe punkty",
    loadingEtaTemplate: "Szacowany czas: ~{0} s",
    loadingDefault: "Przetwarzanie wideo przez sieć neuronową...",
    overviewTitle: "Najważniejsze z filmu",
    overviewBadge: "SKRÓT",
    overviewToggleTitle: "Zwiń / rozwiń podsumowanie",
    overviewGenerating: "YandexGPT wyodrębnia najważniejsze punkty...",
    chapterFallback: "Rozdział",
    seekToTimecodeTemplate: "Przejdź do {0}",
    retryButton: "Spróbuj ponownie",
    errorDefault: "Wystąpił błąd podczas generowania streszczenia",
    errorNoVideo: "Nie udało się wykryć wideo na stronie",
    copyOverviewHeader: "💡 NAJWAŻNIEJSZE Z FILMU (YandexGPT):",
    copyChaptersHeader: "⏱️ STRESZCZENIE WEDŁUG ROZDZIAŁÓW:",
  },
  zh: {
    buttonLabel: "总结",
    buttonTooltip: "获取带时间戳的 AI 视频摘要 (YandexGPT)",
    drawerTitle: "视频总结",
    copyTitle: "复制总结",
    copiedToast: "已复制！",
    closeTitle: "关闭面板",
    emptyPrompt: "点击“总结”生成核心要点和可点击的时间戳。",
    noTheses: "该视频暂无可用的摘要。",
    loadingMain: "AI 正在分析音轨和关键要点",
    loadingEtaTemplate: "预计等待时间：约 {0} 秒",
    loadingDefault: "神经网络正在处理视频...",
    overviewTitle: "核心要点",
    overviewBadge: "摘要",
    overviewToggleTitle: "折叠 / 展开摘要",
    overviewGenerating: "YandexGPT 正在提炼核心要点...",
    chapterFallback: "章节",
    seekToTimecodeTemplate: "跳转到 {0}",
    retryButton: "重试",
    errorDefault: "生成视频总结时出错",
    errorNoVideo: "无法识别页面上的视频",
    copyOverviewHeader: "💡 核心要点 (YandexGPT)：",
    copyChaptersHeader: "⏱️ 章节摘要：",
  },
  ja: {
    buttonLabel: "要約",
    buttonTooltip: "タイムスタンプ付きの AI 動画要約を取得 (YandexGPT)",
    drawerTitle: "動画の要約",
    copyTitle: "要約をコピー",
    copiedToast: "コピーしました！",
    closeTitle: "パネルを閉じる",
    emptyPrompt: "「要約」をクリックして要点とタイムスタンプを生成します。",
    noTheses: "この動画の要約は利用できません。",
    loadingMain: "AI が音声トラックと要点を分析しています",
    loadingEtaTemplate: "推定時間: 約 {0} 秒",
    loadingDefault: "ニューラルネットワークで動画を処理中...",
    overviewTitle: "動画の要点",
    overviewBadge: "まとめ",
    overviewToggleTitle: "まとめを折りたたむ / 展開",
    overviewGenerating: "YandexGPT が要点を抽出しています...",
    chapterFallback: "チャプター",
    seekToTimecodeTemplate: "{0} に移動",
    retryButton: "再試行",
    errorDefault: "要約の生成中にエラーが発生しました",
    errorNoVideo: "ページ上の動画を検出できませんでした",
    copyOverviewHeader: "💡 動画の要点 (YandexGPT):",
    copyChaptersHeader: "⏱️ チャプター別要約:",
  },
  ko: {
    buttonLabel: "요약",
    buttonTooltip: "타임스탬프가 포함된 AI 동영상 요약 보기 (YandexGPT)",
    drawerTitle: "동영상 요약",
    copyTitle: "요약 복사",
    copiedToast: "복사됨!",
    closeTitle: "패널 닫기",
    emptyPrompt: "‘요약’을 클릭하여 핵심 요약과 타임스탬프를 확인하세요.",
    noTheses: "이 동영상에 대한 요약을 사용할 수 없습니다.",
    loadingMain: "AI가 오디오 트랙과 핵심 내용을 분석 중입니다",
    loadingEtaTemplate: "예상 시간: 약 {0}초",
    loadingDefault: "신경망이 동영상을 처리하는 중...",
    overviewTitle: "핵심 요약",
    overviewBadge: "요약",
    overviewToggleTitle: "요약 접기 / 펼치기",
    overviewGenerating: "YandexGPT가 핵심 내용을 추출하는 중...",
    chapterFallback: "챕터",
    seekToTimecodeTemplate: "{0}(으)로 이동",
    retryButton: "다시 시도",
    errorDefault: "요약을 가져오는 중 오류가 발생했습니다",
    errorNoVideo: "페이지에서 동영상을 찾을 수 없습니다",
    copyOverviewHeader: "💡 핵심 요약 (YandexGPT):",
    copyChaptersHeader: "⏱️ 챕터별 요약:",
  },
  ar: {
    buttonLabel: "ملخص",
    buttonTooltip: "احصل على ملخص ذكي للفيديو مع الطوابع الزمنية (YandexGPT)",
    drawerTitle: "ملخص الفيديو",
    copyTitle: "نسخ الملخص",
    copiedToast: "تم النسخ!",
    closeTitle: "إغلاق اللوحة",
    emptyPrompt: "انقر على «ملخص» لإنشاء أهم النقاط والطوابع الزمنية.",
    noTheses: "لا يتوفر ملخص لهذا الفيديو.",
    loadingMain: "يقوم الذكاء الاصطناعي بتحليل الصوت والنقاط الرئيسية",
    loadingEtaTemplate: "الوقت المقدر: ~{0} ثانية",
    loadingDefault: "جاري معالجة الفيديو بالشبكة العصبية...",
    overviewTitle: "أهم النقاط",
    overviewBadge: "الخلاصة",
    overviewToggleTitle: "طي / توسيع الخلاصة",
    overviewGenerating: "يقوم YandexGPT باستخراج أهم النقاط...",
    chapterFallback: "فصل",
    seekToTimecodeTemplate: "الانتقال إلى {0}",
    retryButton: "إعادة المحاولة",
    errorDefault: "حدث خطأ أثناء إنشاء الملخص",
    errorNoVideo: "تعذر العثور على الفيديو في الصفحة",
    copyOverviewHeader: "💡 أهم النقاط (YandexGPT):",
    copyChaptersHeader: "⏱️ ملخص الفصول:",
  },
};

const dynamicTemplateCache = new Map<string, RawSummaryTemplateStrings>();
const dynamicTemplatePromises = new Map<
  string,
  Promise<RawSummaryTemplateStrings>
>();

const TEMPLATE_KEYS: Array<keyof RawSummaryTemplateStrings> = [
  "buttonLabel",
  "buttonTooltip",
  "drawerTitle",
  "copyTitle",
  "copiedToast",
  "closeTitle",
  "emptyPrompt",
  "noTheses",
  "loadingMain",
  "loadingEtaTemplate",
  "loadingDefault",
  "overviewTitle",
  "overviewBadge",
  "overviewToggleTitle",
  "overviewGenerating",
  "chapterFallback",
  "seekToTimecodeTemplate",
  "retryButton",
  "errorDefault",
  "errorNoVideo",
  "copyOverviewHeader",
  "copyChaptersHeader",
];

function hydrateTemplate(raw: RawSummaryTemplateStrings): SummaryLocaleStrings {
  return {
    buttonLabel: raw.buttonLabel,
    buttonTooltip: raw.buttonTooltip,
    drawerTitle: raw.drawerTitle,
    copyTitle: raw.copyTitle,
    copiedToast: raw.copiedToast,
    closeTitle: raw.closeTitle,
    emptyPrompt: raw.emptyPrompt,
    noTheses: raw.noTheses,
    loadingMain: raw.loadingMain,
    loadingEta: (sec: number) =>
      raw.loadingEtaTemplate.replace("{0}", String(sec)),
    loadingDefault: raw.loadingDefault,
    overviewTitle: raw.overviewTitle,
    overviewBadge: raw.overviewBadge,
    overviewToggleTitle: raw.overviewToggleTitle,
    overviewGenerating: raw.overviewGenerating,
    chapterFallback: raw.chapterFallback,
    seekToTimecode: (tc: string) =>
      raw.seekToTimecodeTemplate.replace("{0}", tc),
    retryButton: raw.retryButton,
    errorDefault: raw.errorDefault,
    errorNoVideo: raw.errorNoVideo,
    copyOverviewHeader: raw.copyOverviewHeader,
    copyChaptersHeader: raw.copyChaptersHeader,
  };
}

export function normalizeTargetSummaryLang(rawLang?: string | null): string {
  const cleaned = String(rawLang || "")
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned === "auto") return "en";
  if (cleaned === "zh-hans" || cleaned === "zh-hant") return cleaned;
  const base = cleaned.split(/[-_]/)[0] || "en";
  return base;
}

function getBaseLangKey(langCode: string): string {
  return langCode.split(/[-_]/)[0] || langCode;
}

/**
 * Synchronously returns UI strings for `targetLang` (using built-in templates,
 * dynamically cached translations, or bundled VOT locale hints).
 */
export function getSummaryLocaleStrings(
  targetLang?: string | null,
): SummaryLocaleStrings {
  const lang = normalizeTargetSummaryLang(targetLang);
  const base = getBaseLangKey(lang);

  const exactBuiltin = BUILTIN_TEMPLATES[lang] ?? BUILTIN_TEMPLATES[base];
  if (exactBuiltin) {
    return hydrateTemplate(exactBuiltin);
  }

  const cachedDynamic =
    dynamicTemplateCache.get(lang) ?? dynamicTemplateCache.get(base);
  if (cachedDynamic) {
    return hydrateTemplate(cachedDynamic);
  }

  // Immediate fallback while async translation warms up: use VOT's bundled
  // close/run strings if localizationProvider happens to be on the same language.
  const providerLang = normalizeTargetSummaryLang(localizationProvider.lang);
  if (providerLang === base) {
    const closePhrase = localizationProvider.get("VOTSummaryClose");
    return hydrateTemplate({
      ...TEMPLATE_EN,
      closeTitle: closePhrase || TEMPLATE_EN.closeTitle,
    });
  }

  return hydrateTemplate(TEMPLATE_EN);
}

/**
 * Asynchronously ensures UI strings exist for ANY language (e.g. "uz", "az",
 * "hi", "vi", "cs", "fi", "nl", "id", "fa", "he", etc.) by translating the UI
 * template once via VOT's translation API and caching it in memory.
 */
export async function ensureSummaryLocaleStrings(
  targetLang?: string | null,
): Promise<SummaryLocaleStrings> {
  const lang = normalizeTargetSummaryLang(targetLang);
  const base = getBaseLangKey(lang);

  if (BUILTIN_TEMPLATES[lang] || BUILTIN_TEMPLATES[base]) {
    return getSummaryLocaleStrings(lang);
  }
  if (dynamicTemplateCache.has(lang)) {
    return hydrateTemplate(dynamicTemplateCache.get(lang)!);
  }

  let pending = dynamicTemplatePromises.get(lang);
  if (!pending) {
    pending = (async (): Promise<RawSummaryTemplateStrings> => {
      try {
        const sourceValues = TEMPLATE_KEYS.map((k) => TEMPLATE_EN[k]);
        const translated = await translate(sourceValues, "en", lang);
        if (
          Array.isArray(translated) &&
          translated.length === TEMPLATE_KEYS.length
        ) {
          const built = { ...TEMPLATE_EN };
          for (let i = 0; i < TEMPLATE_KEYS.length; i += 1) {
            const key = TEMPLATE_KEYS[i];
            const val = translated[i];
            if (typeof val === "string" && val.trim()) {
              built[key] = val.trim();
            }
          }
          // Ensure {0} placeholders survived machine translation
          if (!built.loadingEtaTemplate.includes("{0}")) {
            built.loadingEtaTemplate = `${built.loadingEtaTemplate} (~{0}s)`;
          }
          if (!built.seekToTimecodeTemplate.includes("{0}")) {
            built.seekToTimecodeTemplate = `${built.seekToTimecodeTemplate} {0}`;
          }
          dynamicTemplateCache.set(lang, built);
          dynamicTemplateCache.set(base, built);
          return built;
        }
      } catch {
        // Fallback to English template on network error.
      }
      return TEMPLATE_EN;
    })().finally(() => {
      dynamicTemplatePromises.delete(lang);
    });
    dynamicTemplatePromises.set(lang, pending);
  }

  return hydrateTemplate(await pending);
}

/**
 * Returns the full list of languages available in VOT's localization catalog
 * so the user can also pick ANY summary language directly in the drawer header.
 */
export function getAvailableSummaryLanguages(): Array<{
  code: string;
  label: string;
}> {
  const priority = [
    "ru",
    "en",
    "kk",
    "uk",
    "de",
    "es",
    "fr",
    "it",
    "pt",
    "tr",
    "pl",
    "zh",
    "ja",
    "ko",
    "ar",
    "uz",
    "az",
    "be",
    "cs",
    "nl",
    "hi",
    "id",
    "vi",
  ];

  const allCodes = new Set<string>(priority);
  for (const loc of localizationProvider.getAvailableLangs()) {
    if (loc && loc !== "auto") {
      allCodes.add(loc);
    }
  }

  return Array.from(allCodes).map((code) => ({
    code,
    label: `${localizationProvider.getLangLabel(code)} (${code.toUpperCase()})`,
  }));
}

/**
 * Fast heuristic + fallback API detection of the language YandexGPT actually
 * returned (instead of assuming it is always Russian!).
 */
export async function detectSummarySourceLanguage(
  sampleText: string,
): Promise<string> {
  const clean = sampleText.trim().slice(0, 800);
  if (!clean) return "";

  const cyrillicMatches = clean.match(/[\u0400-\u04FF]/g)?.length ?? 0;
  const latinMatches = clean.match(/[A-Za-z]/g)?.length ?? 0;

  // Kazakh-specific Cyrillic letters: Ә, Ғ, Қ, Ң, Ө, Ұ, Ү, Һ, І
  if (
    /[\u04D8\u04D9\u0492\u0493\u049A\u049B\u04A2\u04A3\u04E8\u04E9\u04B0\u04B1\u04AE\u04AF\u04BA\u04BB]/u.test(
      clean,
    )
  ) {
    return "kk";
  }
  // Ukrainian-specific Cyrillic letters: Ї, Є, Ґ
  if (/[\u0407\u0457\u0404\u0454\u0490\u0491]/u.test(clean)) {
    return "uk";
  }

  // Overwhelmingly Russian Cyrillic (300.ya.ru's default output language)
  if (cyrillicMatches > 12 && cyrillicMatches > latinMatches * 2) {
    return "ru";
  }

  try {
    const detected = await detect(clean);
    if (typeof detected === "string" && detected.trim()) {
      return normalizeTargetSummaryLang(detected);
    }
  } catch {
    // Ignore detection error; empty sourceLang lets translate API auto-detect!
  }

  return "";
}

const MAX_BATCH_CHARS = 8_000;

/**
 * Translates an array of non-empty strings from `sourceLang` (or auto-detected
 * when `""`) into `targetLang` using VOT's translation API.
 */
export async function translateStringsBatch(
  items: string[],
  targetLang: string,
  options: {
    sourceLang?: string;
    signal?: AbortSignal;
  } = {},
): Promise<string[]> {
  const toLang = normalizeTargetSummaryLang(targetLang);
  if (items.length === 0) {
    return items;
  }

  const nonEmptyIndices: number[] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (items[i]?.trim()) {
      nonEmptyIndices.push(i);
    }
  }
  if (nonEmptyIndices.length === 0) {
    return items;
  }

  let fromLang = options.sourceLang
    ? normalizeTargetSummaryLang(options.sourceLang)
    : "";
  if (!fromLang) {
    const sample = nonEmptyIndices
      .slice(0, 6)
      .map((idx) => items[idx])
      .join(". ");
    fromLang = await detectSummarySourceLanguage(sample);
  }

  if (
    fromLang &&
    (fromLang === toLang || getBaseLangKey(fromLang) === getBaseLangKey(toLang))
  ) {
    return items;
  }

  const output = [...items];
  let cursor = 0;

  while (cursor < nonEmptyIndices.length) {
    if (options.signal?.aborted) {
      return output;
    }

    const batchIndices: number[] = [];
    const batchTexts: string[] = [];
    let charCount = 0;

    while (cursor < nonEmptyIndices.length) {
      const idx = nonEmptyIndices[cursor];
      const text = items[idx];
      if (batchTexts.length > 0 && charCount + text.length > MAX_BATCH_CHARS) {
        break;
      }
      batchIndices.push(idx);
      batchTexts.push(text);
      charCount += text.length + 4;
      cursor += 1;
    }

    try {
      const translated = await translate(batchTexts, fromLang, toLang);
      if (
        Array.isArray(translated) &&
        translated.length === batchIndices.length
      ) {
        for (let j = 0; j < batchIndices.length; j += 1) {
          const candidate = translated[j];
          if (typeof candidate === "string" && candidate.trim()) {
            output[batchIndices[j]] = candidate.trim();
          }
        }
      }
    } catch {
      // Keep original strings if translation API is unreachable.
    }
  }

  return output;
}

/**
 * Translates a `SummaryResult` into ANY `targetLang`, auto-detecting the
 * source language of YandexGPT's output rather than hardcoding Russian!
 */
export async function translateSummaryResult(
  summary: SummaryResult,
  targetLang: string,
  signal?: AbortSignal,
): Promise<SummaryResult> {
  const toLang = normalizeTargetSummaryLang(targetLang);

  const flatStrings: string[] = [];
  const hasTitle = Boolean(summary.title?.trim());
  if (hasTitle) {
    flatStrings.push(summary.title);
  }

  const kpMeta: Array<{ titleIdx: number; thesisIndices: number[] }> = [];
  for (const kp of summary.keypoints) {
    const titleIdx = kp.title?.trim() ? flatStrings.push(kp.title) - 1 : -1;
    const thesisIndices: number[] = [];
    for (const th of kp.theses) {
      if (th?.trim()) {
        thesisIndices.push(flatStrings.push(th) - 1);
      } else {
        thesisIndices.push(-1);
      }
    }
    kpMeta.push({ titleIdx, thesisIndices });
  }

  const overallIndices: number[] = [];
  for (const th of summary.overallTheses) {
    if (th?.trim()) {
      overallIndices.push(flatStrings.push(th) - 1);
    } else {
      overallIndices.push(-1);
    }
  }

  if (flatStrings.length === 0) {
    return {
      ...summary,
      summaryLanguage: toLang,
    };
  }

  const knownSourceLang = summary.summaryLanguage
    ? normalizeTargetSummaryLang(summary.summaryLanguage)
    : await detectSummarySourceLanguage(flatStrings.slice(0, 8).join(". "));

  if (
    knownSourceLang &&
    (knownSourceLang === toLang ||
      getBaseLangKey(knownSourceLang) === getBaseLangKey(toLang))
  ) {
    return {
      ...summary,
      summaryLanguage: toLang,
    };
  }

  const translatedFlat = await translateStringsBatch(flatStrings, toLang, {
    sourceLang: knownSourceLang,
    signal,
  });

  const translatedTitle = hasTitle ? translatedFlat[0] : summary.title;
  const translatedKeypoints = summary.keypoints.map((kp, idx) => {
    const meta = kpMeta[idx];
    return {
      ...kp,
      title: meta.titleIdx >= 0 ? translatedFlat[meta.titleIdx] : kp.title,
      theses: kp.theses.map((th, thIdx) => {
        const flatIdx = meta.thesisIndices[thIdx];
        return flatIdx >= 0 ? translatedFlat[flatIdx] : th;
      }),
    };
  });

  const translatedOverall = summary.overallTheses.map((th, idx) => {
    const flatIdx = overallIndices[idx];
    return flatIdx >= 0 ? translatedFlat[flatIdx] : th;
  });

  return {
    ...summary,
    title: translatedTitle,
    keypoints: translatedKeypoints,
    overallTheses: translatedOverall,
    summaryLanguage: toLang,
  };
}
