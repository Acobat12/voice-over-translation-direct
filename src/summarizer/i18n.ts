/**
 * Universal Multi-Language Support & Dynamic UI Localization for Video Summarizer.
 * Supports ANY target language (all 60+ VOT locales / subtitle languages / browser locales),
 * auto-detecting the source language of the generated summary and translating both
 * summary content and UI strings to the target language dynamically!
 */

import { localizationProvider } from "../localization/localizationProvider";
import { detect, translate } from "../utils/translateApis";
import { sanitizeAiBrief } from "./briefSummary";
import { SUMMARY_TRANSLATION_CACHE_VERSION, type SummaryResult } from "./cache";
import type {
  ResolvedEntityGlossary,
  SummaryEntityContext,
} from "./entityGlossary";
import {
  SummaryTranslationError,
  type TranslationProviderId,
  translateOverviewWithContext,
  translateStringsMultiTier,
  translateSummaryContextual,
} from "./translationEngine";

export { SummaryTranslationError };

export type SummaryLocaleStrings = {
  buttonLabel: string;
  buttonTooltip: string;
  drawerTitle: string;
  copyTitle: string;
  copiedToast: string;
  closeTitle: string;
  closeOnSeek: string;
  emptyPrompt: string;
  noTheses: string;
  incompleteSummary: string;
  truncatedSummary: string;
  summaryMayBeIncomplete: string;
  loadingMain: string;
  loadingEta: (sec: number) => string;
  loadingDefault: string;
  overviewTitle: string;
  overviewAmountNeedsReview: string;
  briefTitle: string;
  overviewBadge: string;
  overviewFromChapters: string;
  overviewToggleTitle: string;
  overviewGenerating: string;
  chapterFallback: string;
  seekToTimecode: (tc: string) => string;
  retryButton: string;
  errorDefault: string;
  errorTranslation: string;
  errorNoVideo: string;
  errorNoSubtitles: string;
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
  closeOnSeek: string;
  emptyPrompt: string;
  noTheses: string;
  incompleteSummary: string;
  truncatedSummary: string;
  summaryMayBeIncomplete: string;
  loadingMain: string;
  loadingEtaTemplate: string; // contains {0}
  loadingDefault: string;
  overviewTitle: string;
  overviewAmountNeedsReview: string;
  briefTitle: string;
  overviewBadge: string;
  overviewFromChapters: string;
  overviewToggleTitle: string;
  overviewGenerating: string;
  chapterFallback: string;
  seekToTimecodeTemplate: string; // contains {0}
  retryButton: string;
  errorDefault: string;
  errorTranslation: string;
  errorNoVideo: string;
  errorNoSubtitles: string;
  copyOverviewHeader: string;
  copyChaptersHeader: string;
};

const TEMPLATE_EN: RawSummaryTemplateStrings = {
  truncatedSummary: "AI summarized only part of the captions.",
  overviewAmountNeedsReview: "Check this amount against the captions",
  closeOnSeek: "Close when jumping to a timestamp",
  buttonLabel: "Summary",
  buttonTooltip: "Get an AI video summary with key timestamps",
  drawerTitle: "Summary",
  copyTitle: "Copy summary",
  copiedToast: "Copied!",
  closeTitle: "Close panel",
  emptyPrompt:
    "Click “Summary” to generate key takeaways and clickable timestamps.",
  noTheses: "No summary or key takeaways are available for this video.",
  incompleteSummary:
    "AI returned an incomplete summary. The available sections are shown below.",
  summaryMayBeIncomplete: "AI indicated that some details may be missing.",
  loadingMain: "AI is analyzing the video",
  loadingEtaTemplate: "Estimated time: ~{0} sec.",
  loadingDefault: "Processing video with neural network...",
  overviewTitle: "Key Takeaways",
  briefTitle: "In brief",
  overviewBadge: "TL;DR",
  overviewFromChapters: "From chapters",
  overviewToggleTitle: "Collapse / expand overview",
  overviewGenerating: "AI is extracting key takeaways...",
  chapterFallback: "Chapter",
  seekToTimecodeTemplate: "Jump to {0}",
  retryButton: "Try again",
  errorDefault: "An error occurred while generating the summary",
  errorTranslation:
    "Failed to translate the summary into the selected language. Please try again.",
  errorNoSubtitles: "No usable subtitles were found for this video.",
  errorNoVideo: "Could not detect video on this page",
  copyOverviewHeader: "✦ KEY TAKEAWAYS:",
  copyChaptersHeader: "⏱️ CHAPTER SUMMARY:",
};

const BUILTIN_TEMPLATES: Record<string, RawSummaryTemplateStrings> = {
  en: TEMPLATE_EN,
  ru: {
    truncatedSummary: "AI пересказал только часть субтитров.",
    overviewAmountNeedsReview: "Сумма требует сверки с субтитрами",
    closeOnSeek: "Закрывать при переходе к таймкоду",
    buttonLabel: "Пересказ",
    buttonTooltip: "Получить краткий пересказ видео с ключевыми таймкодами",
    drawerTitle: "Пересказ",
    copyTitle: "Скопировать пересказ",
    copiedToast: "Скопировано!",
    closeTitle: "Закрыть панель",
    emptyPrompt:
      "Нажмите «Пересказ», чтобы получить краткое содержание видео с таймкодами.",
    noTheses: "Пересказ для этого видео отсутствует или не содержит тезисов.",
    incompleteSummary:
      "AI вернул неполный пересказ. Ниже показаны доступные главы.",
    summaryMayBeIncomplete:
      "AI сообщил о возможном пропуске некоторых деталей.",
    loadingMain: "AI анализирует видео",
    loadingEtaTemplate: "Примерное время: ~{0} сек.",
    loadingDefault: "Обработка видео нейросетью...",
    overviewTitle: "Главное из видео",
    briefTitle: "Если коротко",
    overviewBadge: "ИТОГ",
    overviewFromChapters: "Из глав",
    overviewToggleTitle: "Свернуть / развернуть итог",
    overviewGenerating: "AI выделяет главное...",
    chapterFallback: "Раздел",
    seekToTimecodeTemplate: "Перейти к {0}",
    retryButton: "Повторить попытку",
    errorDefault: "Произошла ошибка при получении пересказа",
    errorTranslation:
      "Не удалось перевести пересказ на выбранный язык. Попробуйте ещё раз.",
    errorNoSubtitles: "Не удалось найти доступные субтитры для этого видео.",
    errorNoVideo: "Не удалось определить видео на странице",
    copyOverviewHeader: "✦ ГЛАВНОЕ ИЗ ВИДЕО:",
    copyChaptersHeader: "⏱️ СОДЕРЖАНИЕ ПО ГЛАВАМ:",
  },
  kk: {
    truncatedSummary: "AI субтитрлердің бір бөлігін ғана мазмұндады.",
    overviewAmountNeedsReview: "Соманы субтитрлермен салыстырыңыз",
    closeOnSeek: "Уақыт белгісіне өткенде жабу",
    buttonLabel: "Мазмұндама",
    buttonTooltip: "Бейненің негізгі таймкодтары бар қысқаша мазмұндамасын алу",
    drawerTitle: "Мазмұндама",
    copyTitle: "Мазмұндаманы көшіру",
    copiedToast: "Көшірілді!",
    closeTitle: "Панельді жабу",
    emptyPrompt:
      "Таймкодтары бар қысқаша мазмұн алу үшін «Мазмұндама» түймесін басыңыз.",
    noTheses: "Бұл бейне үшін мазмұндама жоқ немесе тезистер табылмады.",
    incompleteSummary:
      "AI толық емес мазмұндама қайтарды. Төменде қолжетімді бөлімдер көрсетілген.",
    summaryMayBeIncomplete:
      "AI кейбір мәліметтер түсіп қалуы мүмкін екенін хабарлады.",
    loadingMain: "ЖИ бейнені талдап жатыр",
    loadingEtaTemplate: "Шамамен уақыты: ~{0} сек.",
    loadingDefault: "Бейне нейрожелімен өңделуде...",
    overviewTitle: "Бейнедегі ең бастысы",
    briefTitle: "Қысқаша",
    overviewBadge: "ҚОРЫТЫНДЫ",
    overviewFromChapters: "Бөлімдерден",
    overviewToggleTitle: "Қорытындыны жию / жаю",
    overviewGenerating: "AI ең бастысын бөліп жатыр...",
    chapterFallback: "Бөлім",
    seekToTimecodeTemplate: "{0} уақытына өту",
    retryButton: "Қайталап көру",
    errorDefault: "Мазмұндаманы алу кезінде қате пайда болды",
    errorTranslation:
      "Мазмұндаманы таңдалған тілге аудару мүмкін болмады. Қайталап көріңіз.",
    errorNoSubtitles: "Бұл бейненің қолжетімді субтитрлері табылмады.",
    errorNoVideo: "Беттегі бейнені анықтау мүмкін болмады",
    copyOverviewHeader: "✦ БЕЙНЕДЕГІ ЕҢ БАСТЫСЫ:",
    copyChaptersHeader: "⏱️ БӨЛІМДЕР БОЙЫНША МАЗМҰНЫ:",
  },
  uk: {
    truncatedSummary: "AI переказав лише частину субтитрів.",
    overviewAmountNeedsReview: "Суму слід звірити із субтитрами",
    closeOnSeek: "Закривати під час переходу до таймкоду",
    buttonLabel: "Переказ",
    buttonTooltip: "Отримати стислий переказ відео з ключовими таймкодами",
    drawerTitle: "Переказ",
    copyTitle: "Скопіювати переказ",
    copiedToast: "Скопійовано!",
    closeTitle: "Закрити панель",
    emptyPrompt:
      "Натисніть «Переказ», щоб отримати стислий зміст відео з таймкодами.",
    noTheses: "Переказ для цього відео відсутній або не містить тез.",
    incompleteSummary:
      "AI повернув неповний переказ. Нижче показані доступні розділи.",
    summaryMayBeIncomplete:
      "AI повідомив, що деякі деталі могли бути пропущені.",
    loadingMain: "ШІ аналізує відео",
    loadingEtaTemplate: "Орієнтовний час: ~{0} сек.",
    loadingDefault: "Обробка відео нейромережею...",
    overviewTitle: "Головне з відео",
    briefTitle: "Якщо коротко",
    overviewBadge: "ПІДСУМОК",
    overviewFromChapters: "З розділів",
    overviewToggleTitle: "Згорнути / розгорнути підсумок",
    overviewGenerating: "AI виділяє головне...",
    chapterFallback: "Розділ",
    seekToTimecodeTemplate: "Перейти до {0}",
    retryButton: "Спробувати ще раз",
    errorDefault: "Сталася помилка під час отримання переказу",
    errorTranslation:
      "Не вдалося перекласти переказ вибраною мовою. Спробуйте ще раз.",
    errorNoSubtitles: "Для цього відео не знайдено доступних субтитрів.",
    errorNoVideo: "Не вдалося визначити відео на сторінці",
    copyOverviewHeader: "✦ ГОЛОВНЕ З ВІДЕО:",
    copyChaptersHeader: "⏱️ ЗМІСТ ЗА РОЗДІЛАМИ:",
  },
  de: {
    truncatedSummary:
      "Die KI hat nur einen Teil der Untertitel zusammengefasst.",
    overviewAmountNeedsReview: "Betrag mit den Untertiteln abgleichen",
    closeOnSeek: "Beim Sprung zur Zeitmarke schließen",
    buttonLabel: "Zusammenfassung",
    buttonTooltip: "KI-Videozusammenfassung mit Zeitstempeln abrufen",
    drawerTitle: "Zusammenfassung",
    copyTitle: "Zusammenfassung kopieren",
    copiedToast: "Kopiert!",
    closeTitle: "Panel schließen",
    emptyPrompt:
      "Klicken Sie auf „Zusammenfassung“, um Kernaussagen und Zeitstempel zu erhalten.",
    noTheses: "Für dieses Video ist keine Zusammenfassung verfügbar.",
    incompleteSummary:
      "Die KI hat eine unvollständige Zusammenfassung geliefert. Die verfügbaren Kapitel werden unten angezeigt.",
    summaryMayBeIncomplete:
      "Die KI meldet, dass einige Details möglicherweise fehlen.",
    loadingMain: "KI analysiert das Video",
    loadingEtaTemplate: "Geschätzte Dauer: ~{0} Sek.",
    loadingDefault: "Video wird vom neuronalen Netz verarbeitet...",
    overviewTitle: "Das Wichtigste",
    briefTitle: "Kurz gesagt",
    overviewBadge: "FAZIT",
    overviewFromChapters: "Aus Kapiteln",
    overviewToggleTitle: "Fazit ein-/ausklappen",
    overviewGenerating: "Die KI extrahiert die wichtigsten Punkte...",
    chapterFallback: "Kapitel",
    seekToTimecodeTemplate: "Springe zu {0}",
    retryButton: "Erneut versuchen",
    errorDefault: "Fehler beim Abrufen der Zusammenfassung",
    errorTranslation:
      "Die Zusammenfassung konnte nicht in die gewählte Sprache übersetzt werden.",
    errorNoSubtitles: "Für dieses Video sind keine Untertitel verfügbar.",
    errorNoVideo: "Video auf dieser Seite konnte nicht erkannt werden",
    copyOverviewHeader: "✦ DAS WICHTIGSTE:",
    copyChaptersHeader: "⏱️ KAPITELÜBERSICHT:",
  },
  es: {
    truncatedSummary: "La IA solo resumió una parte de los subtítulos.",
    overviewAmountNeedsReview: "Comprueba el importe en los subtítulos",
    closeOnSeek: "Cerrar al saltar a una marca de tiempo",
    buttonLabel: "Resumen",
    buttonTooltip: "Obtener resumen del video con marcas de tiempo",
    drawerTitle: "Resumen",
    copyTitle: "Copiar resumen",
    copiedToast: "¡Copiado!",
    closeTitle: "Cerrar panel",
    emptyPrompt:
      "Haz clic en «Resumen» para obtener las ideas clave y marcas de tiempo.",
    noTheses: "No hay resumen disponible para este video.",
    incompleteSummary:
      "La IA devolvió un resumen incompleto. A continuación se muestran los capítulos disponibles.",
    summaryMayBeIncomplete: "La IA indicó que podrían faltar algunos detalles.",
    loadingMain: "La IA está analizando el video",
    loadingEtaTemplate: "Tiempo estimado: ~{0} s",
    loadingDefault: "Procesando video con red neuronal...",
    overviewTitle: "Lo más importante",
    briefTitle: "En pocas palabras",
    overviewBadge: "CLAVE",
    overviewFromChapters: "De los capítulos",
    overviewToggleTitle: "Contraer / expandir resumen",
    overviewGenerating: "La IA está extrayendo las ideas principales...",
    chapterFallback: "Capítulo",
    seekToTimecodeTemplate: "Ir a {0}",
    retryButton: "Reintentar",
    errorDefault: "Ocurrió un error al generar el resumen",
    errorTranslation:
      "No se pudo traducir el resumen al idioma seleccionado. Inténtalo de nuevo.",
    errorNoSubtitles:
      "No se encontraron subtítulos disponibles para este video.",
    errorNoVideo: "No se pudo detectar el video en la página",
    copyOverviewHeader: "✦ IDEAS CLAVE:",
    copyChaptersHeader: "⏱️ RESUMEN POR CAPÍTULOS:",
  },
  fr: {
    truncatedSummary: "L'IA a résumé seulement une partie des sous-titres.",
    overviewAmountNeedsReview: "Montant à vérifier dans les sous-titres",
    closeOnSeek: "Fermer après un saut au repère",
    buttonLabel: "Résumé",
    buttonTooltip: "Obtenir un résumé IA de la vidéo avec repères temporels",
    drawerTitle: "Résumé",
    copyTitle: "Copier le résumé",
    copiedToast: "Copié !",
    closeTitle: "Fermer le panneau",
    emptyPrompt:
      "Cliquez sur « Résumé » pour générer les points clés et les repères temporels.",
    noTheses: "Aucun résumé n'est disponible pour cette vidéo.",
    incompleteSummary:
      "L'IA a renvoyé un résumé incomplet. Les chapitres disponibles sont affichés ci-dessous.",
    summaryMayBeIncomplete:
      "L'IA a indiqué que certains détails pourraient manquer.",
    loadingMain: "L'IA analyse la vidéo",
    loadingEtaTemplate: "Temps estimé : ~{0} s",
    loadingDefault: "Traitement de la vidéo par le réseau neuronal...",
    overviewTitle: "Points clés",
    briefTitle: "En bref",
    overviewBadge: "ESSENTIEL",
    overviewFromChapters: "Des chapitres",
    overviewToggleTitle: "Réduire / développer",
    overviewGenerating: "L'IA extrait les points essentiels...",
    chapterFallback: "Chapitre",
    seekToTimecodeTemplate: "Aller à {0}",
    retryButton: "Réessayer",
    errorDefault: "Une erreur est survenue lors de la génération du résumé",
    errorTranslation:
      "Impossible de traduire le résumé dans la langue sélectionnée. Veuillez réessayer.",
    errorNoSubtitles: "Aucun sous-titre disponible pour cette vidéo.",
    errorNoVideo: "Impossible de détecter la vidéo sur cette page",
    copyOverviewHeader: "✦ POINTS CLÉS :",
    copyChaptersHeader: "⏱️ RÉSUMÉ PAR CHAPITRES :",
  },
  it: {
    truncatedSummary: "L'IA ha riassunto solo una parte dei sottotitoli.",
    overviewAmountNeedsReview: "Importo da verificare nei sottotitoli",
    closeOnSeek: "Chiudi quando salti a un timestamp",
    buttonLabel: "Riassunto",
    buttonTooltip: "Ottieni un riassunto IA del video con timestamp",
    drawerTitle: "Riassunto",
    copyTitle: "Copia riassunto",
    copiedToast: "Copiato!",
    closeTitle: "Chiudi pannello",
    emptyPrompt:
      "Fai clic su «Riassunto» per generare i punti chiave e i timestamp.",
    noTheses: "Nessun riassunto disponibile per questo video.",
    incompleteSummary:
      "L'IA ha restituito un riepilogo incompleto. Di seguito sono mostrati i capitoli disponibili.",
    summaryMayBeIncomplete:
      "L'IA ha segnalato che alcuni dettagli potrebbero mancare.",
    loadingMain: "L'IA sta analizzando il video",
    loadingEtaTemplate: "Tempo stimato: ~{0} sec.",
    loadingDefault: "Elaborazione del video tramite rete neurale...",
    overviewTitle: "Punti principali",
    briefTitle: "In breve",
    overviewBadge: "SINTESI",
    overviewFromChapters: "Dai capitoli",
    overviewToggleTitle: "Comprimi / espandi sintesi",
    overviewGenerating: "L'IA sta estraendo i punti principali...",
    chapterFallback: "Capitolo",
    seekToTimecodeTemplate: "Vai a {0}",
    retryButton: "Riprova",
    errorDefault:
      "Si è verificato un errore durante la generazione del riassunto",
    errorTranslation:
      "Impossibile tradurre il riassunto nella lingua selezionata. Riprova.",
    errorNoSubtitles: "Non sono disponibili sottotitoli per questo video.",
    errorNoVideo: "Impossibile rilevare il video nella pagina",
    copyOverviewHeader: "✦ PUNTI PRINCIPALI:",
    copyChaptersHeader: "⏱️ RIASSUNTO PER CAPITOLI:",
  },
  pt: {
    truncatedSummary: "A IA resumiu apenas parte das legendas.",
    overviewAmountNeedsReview: "Valor a conferir nas legendas",
    closeOnSeek: "Fechar ao saltar para um marcador de tempo",
    buttonLabel: "Resumo",
    buttonTooltip: "Obter resumo do vídeo por IA com marcações de tempo",
    drawerTitle: "Resumo",
    copyTitle: "Copiar resumo",
    copiedToast: "Copiado!",
    closeTitle: "Fechar painel",
    emptyPrompt:
      "Clique em «Resumo» para gerar os principais pontos e marcações de tempo.",
    noTheses: "Nenhum resumo disponível para este vídeo.",
    incompleteSummary:
      "A IA retornou um resumo incompleto. Os capítulos disponíveis são apresentados abaixo.",
    summaryMayBeIncomplete:
      "A IA indicou que alguns detalhes podem estar ausentes.",
    loadingMain: "A IA está analisando o vídeo",
    loadingEtaTemplate: "Tempo estimado: ~{0} s",
    loadingDefault: "Processando vídeo com rede neural...",
    overviewTitle: "Principais pontos",
    briefTitle: "Em resumo",
    overviewBadge: "RESUMO",
    overviewFromChapters: "Dos capítulos",
    overviewToggleTitle: "Recolher / expandir resumo",
    overviewGenerating: "A IA está destacando o essencial...",
    chapterFallback: "Capítulo",
    seekToTimecodeTemplate: "Ir para {0}",
    retryButton: "Tentar novamente",
    errorDefault: "Ocorreu um erro ao gerar o resumo",
    errorTranslation:
      "Não foi possível traduzir o resumo para o idioma selecionado. Tente novamente.",
    errorNoSubtitles:
      "Não foram encontradas legendas disponíveis para este vídeo.",
    errorNoVideo: "Não foi possível detectar o vídeo nesta página",
    copyOverviewHeader: "✦ PRINCIPAIS PONTOS:",
    copyChaptersHeader: "⏱️ RESUMO POR CAPÍTULOS:",
  },
  tr: {
    truncatedSummary: "AI altyazıların yalnızca bir bölümünü özetledi.",
    overviewAmountNeedsReview: "Tutarı altyazılardan doğrulayın",
    closeOnSeek: "Zaman damgasına atlayınca kapat",
    buttonLabel: "Özet",
    buttonTooltip: "Zaman damgalı yapay zeka video özeti al",
    drawerTitle: "Özet",
    copyTitle: "Özeti kopyala",
    copiedToast: "Kopyalandı!",
    closeTitle: "Paneli kapat",
    emptyPrompt:
      "Önemli noktaları ve zaman damgalarını görmek için «Özet» düğmesine tıklayın.",
    noTheses: "Bu video için özet bulunamadı.",
    incompleteSummary:
      "AI eksik bir özet döndürdü. Mevcut bölümler aşağıda gösterilmektedir.",
    summaryMayBeIncomplete:
      "AI bazı ayrıntıların eksik olabileceğini bildirdi.",
    loadingMain: "Yapay zeka videoyu analiz ediyor",
    loadingEtaTemplate: "Tahmini süre: ~{0} sn.",
    loadingDefault: "Video sinir ağı tarafından işleniyor...",
    overviewTitle: "Videodan Öne Çıkanlar",
    briefTitle: "Kısaca",
    overviewBadge: "ÖZET",
    overviewFromChapters: "Bölümlerden",
    overviewToggleTitle: "Özeti daralt / genişlet",
    overviewGenerating: "AI en önemli noktaları çıkarıyor...",
    chapterFallback: "Bölüm",
    seekToTimecodeTemplate: "{0} konumuna git",
    retryButton: "Tekrar dene",
    errorDefault: "Özet alınırken bir hata oluştu",
    errorTranslation: "Özet seçilen dile çevrilemedi. Lütfen tekrar deneyin.",
    errorNoSubtitles: "Bu video için kullanılabilir altyazı bulunamadı.",
    errorNoVideo: "Sayfadaki video algılanamadı",
    copyOverviewHeader: "✦ ÖNE ÇIKANLAR:",
    copyChaptersHeader: "⏱️ BÖLÜMLERE GÖRE ÖZET:",
  },
  pl: {
    truncatedSummary: "AI streściła tylko część napisów.",
    overviewAmountNeedsReview: "Sprawdź kwotę w napisach",
    closeOnSeek: "Zamykaj po przejściu do znacznika czasu",
    buttonLabel: "Streszczenie",
    buttonTooltip: "Uzyskaj streszczenie wideo AI ze znacznikami czasu",
    drawerTitle: "Streszczenie",
    copyTitle: "Kopiuj streszczenie",
    copiedToast: "Skopiowano!",
    closeTitle: "Zamknij panel",
    emptyPrompt:
      "Kliknij „Streszczenie”, aby wygenerować kluczowe wnioski i znaczniki czasu.",
    noTheses: "Brak dostępnego streszczenia dla tego filmu.",
    incompleteSummary:
      "AI zwróciła niepełne streszczenie. Dostępne rozdziały są wyświetlone poniżej.",
    summaryMayBeIncomplete:
      "AI poinformowała, że niektóre szczegóły mogą być pominięte.",
    loadingMain: "AI analizuje wideo",
    loadingEtaTemplate: "Szacowany czas: ~{0} s",
    loadingDefault: "Przetwarzanie wideo przez sieć neuronową...",
    overviewTitle: "Najważniejsze z filmu",
    briefTitle: "W skrócie",
    overviewBadge: "SKRÓT",
    overviewFromChapters: "Z rozdziałów",
    overviewToggleTitle: "Zwiń / rozwiń podsumowanie",
    overviewGenerating: "AI wyodrębnia najważniejsze punkty...",
    chapterFallback: "Rozdział",
    seekToTimecodeTemplate: "Przejdź do {0}",
    retryButton: "Spróbuj ponownie",
    errorDefault: "Wystąpił błąd podczas generowania streszczenia",
    errorTranslation:
      "Nie udało się przetłumaczyć streszczenia na wybrany język. Spróbuj ponownie.",
    errorNoSubtitles: "Nie znaleziono dostępnych napisów do tego filmu.",
    errorNoVideo: "Nie udało się wykryć wideo na stronie",
    copyOverviewHeader: "✦ NAJWAŻNIEJSZE Z FILMU:",
    copyChaptersHeader: "⏱️ STRESZCZENIE WEDŁUG ROZDZIAŁÓW:",
  },
  zh: {
    truncatedSummary: "AI 只总结了部分字幕。",
    overviewAmountNeedsReview: "请对照字幕核实金额",
    closeOnSeek: "跳转到时间点后关闭",
    buttonLabel: "总结",
    buttonTooltip: "获取带时间戳的 AI 视频摘要",
    drawerTitle: "视频总结",
    copyTitle: "复制总结",
    copiedToast: "已复制！",
    closeTitle: "关闭面板",
    emptyPrompt: "点击“总结”生成核心要点和可点击的时间戳。",
    noTheses: "该视频暂无可用的摘要。",
    incompleteSummary: "AI 返回了不完整的摘要。以下显示可用章节。",
    summaryMayBeIncomplete: "AI 提示可能遗漏了某些细节。",
    loadingMain: "AI 正在分析视频",
    loadingEtaTemplate: "预计等待时间：约 {0} 秒",
    loadingDefault: "神经网络正在处理视频...",
    overviewTitle: "核心要点",
    briefTitle: "简要概述",
    overviewBadge: "摘要",
    overviewFromChapters: "来自章节",
    overviewToggleTitle: "折叠 / 展开摘要",
    overviewGenerating: "AI 正在提炼核心要点...",
    chapterFallback: "章节",
    seekToTimecodeTemplate: "跳转到 {0}",
    retryButton: "重试",
    errorDefault: "生成视频总结时出错",
    errorTranslation: "无法将视频总结翻译为所选语言，请重试。",
    errorNoSubtitles: "未找到此视频的可用字幕。",
    errorNoVideo: "无法识别页面上的视频",
    copyOverviewHeader: "✦ 核心要点：",
    copyChaptersHeader: "⏱️ 章节摘要：",
  },
  ja: {
    truncatedSummary: "AI は字幕の一部のみを要約しました。",
    overviewAmountNeedsReview: "金額は字幕で確認してください",
    closeOnSeek: "タイムコードに移動したら閉じる",
    buttonLabel: "要約",
    buttonTooltip: "タイムスタンプ付きの AI 動画要約を取得",
    drawerTitle: "動画の要約",
    copyTitle: "要約をコピー",
    copiedToast: "コピーしました！",
    closeTitle: "パネルを閉じる",
    emptyPrompt: "「要約」をクリックして要点とタイムスタンプを生成します。",
    noTheses: "この動画の要約は利用できません。",
    incompleteSummary:
      "AI が不完全な要約を返しました。利用できる章を以下に表示します。",
    summaryMayBeIncomplete:
      "AI は一部の詳細が省略されている可能性があると報告しました。",
    loadingMain: "AI が動画を分析しています",
    loadingEtaTemplate: "推定時間: 約 {0} 秒",
    loadingDefault: "ニューラルネットワークで動画を処理中...",
    overviewTitle: "動画の要点",
    briefTitle: "ひとことで言うと",
    overviewBadge: "まとめ",
    overviewFromChapters: "章から",
    overviewToggleTitle: "まとめを折りたたむ / 展開",
    overviewGenerating: "AI が要点を抽出しています...",
    chapterFallback: "チャプター",
    seekToTimecodeTemplate: "{0} に移動",
    retryButton: "再試行",
    errorDefault: "要約の生成中にエラーが発生しました",
    errorTranslation:
      "選択した言語に要約を翻訳できませんでした。再試行してください。",
    errorNoSubtitles: "この動画で利用できる字幕が見つかりませんでした。",
    errorNoVideo: "ページ上の動画を検出できませんでした",
    copyOverviewHeader: "✦ 動画の要点:",
    copyChaptersHeader: "⏱️ チャプター別要約:",
  },
  ko: {
    truncatedSummary: "AI가 자막의 일부만 요약했습니다.",
    overviewAmountNeedsReview: "금액은 자막에서 확인하세요",
    closeOnSeek: "타임코드로 이동하면 닫기",
    buttonLabel: "요약",
    buttonTooltip: "타임스탬프가 포함된 AI 동영상 요약 보기",
    drawerTitle: "동영상 요약",
    copyTitle: "요약 복사",
    copiedToast: "복사됨!",
    closeTitle: "패널 닫기",
    emptyPrompt: "‘요약’을 클릭하여 핵심 요약과 타임스탬프를 확인하세요.",
    noTheses: "이 동영상에 대한 요약을 사용할 수 없습니다.",
    incompleteSummary:
      "AI가 불완전한 요약을 반환했습니다. 아래에 제공된 장을 표시합니다.",
    summaryMayBeIncomplete:
      "AI에서 일부 세부 정보가 누락되었을 수 있다고 알렸습니다.",
    loadingMain: "AI가 영상을 분석 중입니다",
    loadingEtaTemplate: "예상 시간: 약 {0}초",
    loadingDefault: "신경망이 동영상을 처리하는 중...",
    overviewTitle: "핵심 요약",
    briefTitle: "간단히 말하면",
    overviewBadge: "요약",
    overviewFromChapters: "챕터에서",
    overviewToggleTitle: "요약 접기 / 펼치기",
    overviewGenerating: "AI가 핵심 내용을 추출하는 중...",
    chapterFallback: "챕터",
    seekToTimecodeTemplate: "{0}(으)로 이동",
    retryButton: "다시 시도",
    errorDefault: "요약을 가져오는 중 오류가 발생했습니다",
    errorTranslation:
      "선택한 언어로 요약을 번역하지 못했습니다. 다시 시도해 주세요.",
    errorNoSubtitles: "이 동영상에서 사용할 수 있는 자막을 찾지 못했습니다.",
    errorNoVideo: "페이지에서 동영상을 찾을 수 없습니다",
    copyOverviewHeader: "✦ 핵심 요약:",
    copyChaptersHeader: "⏱️ 챕터별 요약:",
  },
  ar: {
    truncatedSummary: "لخّص AI جزءًا من الترجمة النصية فقط.",
    overviewAmountNeedsReview: "تحقّق من المبلغ في الترجمة النصية",
    closeOnSeek: "الإغلاق عند الانتقال إلى علامة زمنية",
    buttonLabel: "ملخص",
    buttonTooltip: "احصل على ملخص ذكي للفيديو مع الطوابع الزمنية",
    drawerTitle: "ملخص الفيديو",
    copyTitle: "نسخ الملخص",
    copiedToast: "تم النسخ!",
    closeTitle: "إغلاق اللوحة",
    emptyPrompt: "انقر على «ملخص» لإنشاء أهم النقاط والطوابع الزمنية.",
    noTheses: "لا يتوفر ملخص لهذا الفيديو.",
    incompleteSummary: "أعاد AI ملخصًا غير مكتمل. تظهر الفصول المتاحة أدناه.",
    summaryMayBeIncomplete: "أشار AI إلى احتمال غياب بعض التفاصيل.",
    loadingMain: "يقوم الذكاء الاصطناعي بتحليل الفيديو",
    loadingEtaTemplate: "الوقت المقدر: ~{0} ثانية",
    loadingDefault: "جاري معالجة الفيديو بالشبكة العصبية...",
    overviewTitle: "أهم النقاط",
    briefTitle: "باختصار",
    overviewBadge: "الخلاصة",
    overviewFromChapters: "من الفصول",
    overviewToggleTitle: "طي / توسيع الخلاصة",
    overviewGenerating: "يقوم AI باستخراج أهم النقاط...",
    chapterFallback: "فصل",
    seekToTimecodeTemplate: "الانتقال إلى {0}",
    retryButton: "إعادة المحاولة",
    errorDefault: "حدث خطأ أثناء إنشاء الملخص",
    errorTranslation:
      "تعذرت ترجمة الملخص إلى اللغة المحددة. يرجى المحاولة مرة أخرى.",
    errorNoSubtitles: "لم يتم العثور على ترجمة نصية متاحة لهذا الفيديو.",
    errorNoVideo: "تعذر العثور على الفيديو في الصفحة",
    copyOverviewHeader: "✦ أهم النقاط:",
    copyChaptersHeader: "⏱️ ملخص الفصول:",
  },
  be: {
    truncatedSummary: "AI пераказаў толькі частку субтытраў.",
    overviewAmountNeedsReview: "Суму трэба зверыць з субтытрамі",
    closeOnSeek: "Закрываць пры пераходзе да таймкода",
    buttonLabel: "Пераказ",
    buttonTooltip: "Атрымаць кароткі пераказ відэа з ключавымі таймкодамі",
    drawerTitle: "Пераказ",
    copyTitle: "Скапіяваць пераказ",
    copiedToast: "Скапіявана!",
    closeTitle: "Закрыць панэль",
    emptyPrompt:
      "Націсніце «Пераказ», каб атрымаць кароткі змест відэа з таймкодамі.",
    noTheses: "Пераказ для гэтага відэа адсутнічае або не змяшчае тэзісаў.",
    incompleteSummary:
      "AI вярнуў няпоўны пераказ. Ніжэй паказаны даступныя раздзелы.",
    summaryMayBeIncomplete:
      "AI паведаміў, што некаторыя дэталі маглі быць прапушчаны.",
    loadingMain: "ШІ аналізуе відэа",
    loadingEtaTemplate: "Прыкладны час: ~{0} сек.",
    loadingDefault: "Апрацоўка відэа нейрасеткай...",
    overviewTitle: "Галоўнае з відэа",
    briefTitle: "Калі коратка",
    overviewBadge: "ВЫНІК",
    overviewFromChapters: "З раздзелаў",
    overviewToggleTitle: "Згарнуць / разгарнуць вынік",
    overviewGenerating: "AI вылучае галоўнае...",
    chapterFallback: "Раздзел",
    seekToTimecodeTemplate: "Перайсці да {0}",
    retryButton: "Паўтарыць спробу",
    errorDefault: "Адбылася памылка пры атрыманні пераказу",
    errorTranslation:
      "Не ўдалося перакласці пераказ на выбраную мову. Паўтарыце спробу.",
    errorNoSubtitles: "Для гэтага відэа не знойдзены даступныя субтытры.",
    errorNoVideo: "Не ўдалося вызначыць відэа на старонцы",
    copyOverviewHeader: "✦ ГАЛОЎНАЕ З ВІДЭА:",
    copyChaptersHeader: "⏱️ ЗМЕСТ ПА РАЗДЗЕЛАХ:",
  },
  hi: {
    truncatedSummary: "AI ने उपशीर्षकों के केवल एक हिस्से का सारांश दिया।",
    overviewAmountNeedsReview: "रकम की पुष्टि उपशीर्षकों से करें",
    closeOnSeek: "टाइमकोड पर जाने पर बंद करें",
    buttonLabel: "सारांश",
    buttonTooltip: "टाइमस्टैम्प के साथ AI वीडियो सारांश प्राप्त करें",
    drawerTitle: "वीडियो सारांश",
    copyTitle: "सारांश कॉपी करें",
    copiedToast: "कॉपी किया गया!",
    closeTitle: "पैनल बंद करें",
    emptyPrompt:
      "मुख्य बिंदु और क्लिक करने योग्य टाइमस्टैम्प प्राप्त करने के लिए “सारांश” पर क्लिक करें।",
    noTheses: "इस वीडियो के लिए कोई सारांश उपलब्ध नहीं है।",
    incompleteSummary: "AI ने अधूरा सारांश लौटाया। उपलब्ध अध्याय नीचे दिखाए गए हैं।",
    summaryMayBeIncomplete: "AI ने बताया कि कुछ विवरण छूट सकते हैं।",
    loadingMain: "AI वीडियो का विश्लेषण कर रहा है",
    loadingEtaTemplate: "अनुमानित समय: ~{0} सेकंड",
    loadingDefault: "न्यूरल नेटवर्क द्वारा वीडियो संसाधित किया जा रहा है...",
    overviewTitle: "मुख्य बातें",
    briefTitle: "संक्षेप में",
    overviewBadge: "सार",
    overviewFromChapters: "अध्यायों से",
    overviewToggleTitle: "सार संक्षिप्त / विस्तृत करें",
    overviewGenerating: "AI मुख्य बिंदु निकाल रहा है...",
    chapterFallback: "अध्याय",
    seekToTimecodeTemplate: "{0} पर जाएँ",
    retryButton: "पुनः प्रयास करें",
    errorDefault: "सारांश प्राप्त करते समय एक त्रुटि हुई",
    errorTranslation:
      "चयनित भाषा में सारांश का अनुवाद नहीं किया जा सका। कृपया पुनः प्रयास करें।",
    errorNoSubtitles: "इस वीडियो के लिए उपलब्ध उपशीर्षक नहीं मिले।",
    errorNoVideo: "इस पृष्ठ पर वीडियो का पता नहीं लगाया जा सका",
    copyOverviewHeader: "✦ मुख्य बातें:",
    copyChaptersHeader: "⏱️ अध्यायवार सारांश:",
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
  "closeOnSeek",
  "emptyPrompt",
  "noTheses",
  "incompleteSummary",
  "truncatedSummary",
  "summaryMayBeIncomplete",
  "loadingMain",
  "loadingEtaTemplate",
  "loadingDefault",
  "overviewTitle",
  "overviewAmountNeedsReview",
  "briefTitle",
  "overviewBadge",
  "overviewFromChapters",
  "overviewToggleTitle",
  "overviewGenerating",
  "chapterFallback",
  "seekToTimecodeTemplate",
  "retryButton",
  "errorDefault",
  "errorTranslation",
  "errorNoVideo",
  "errorNoSubtitles",
  "copyOverviewHeader",
  "copyChaptersHeader",
];

function hydrateTemplate(raw: RawSummaryTemplateStrings): SummaryLocaleStrings {
  return {
    buttonLabel: `${raw.buttonLabel} (AI)`,
    buttonTooltip: raw.buttonTooltip,
    drawerTitle: raw.drawerTitle,
    copyTitle: raw.copyTitle,
    copiedToast: raw.copiedToast,
    closeTitle: raw.closeTitle,
    closeOnSeek: raw.closeOnSeek,
    emptyPrompt: raw.emptyPrompt,
    noTheses: raw.noTheses,
    incompleteSummary: raw.incompleteSummary,
    truncatedSummary: raw.truncatedSummary,
    summaryMayBeIncomplete: raw.summaryMayBeIncomplete,
    loadingMain: raw.loadingMain,
    loadingEta: (sec: number) =>
      raw.loadingEtaTemplate.replace("{0}", String(sec)),
    loadingDefault: raw.loadingDefault,
    overviewTitle: raw.overviewTitle,
    overviewAmountNeedsReview: raw.overviewAmountNeedsReview,
    briefTitle: raw.briefTitle,
    overviewBadge: raw.overviewBadge,
    overviewFromChapters: raw.overviewFromChapters,
    overviewToggleTitle: raw.overviewToggleTitle,
    overviewGenerating: raw.overviewGenerating,
    chapterFallback: raw.chapterFallback,
    seekToTimecode: (tc: string) =>
      raw.seekToTimecodeTemplate.replace("{0}", tc),
    retryButton: raw.retryButton,
    errorDefault: raw.errorDefault,
    errorTranslation: raw.errorTranslation,
    errorNoVideo: raw.errorNoVideo,
    errorNoSubtitles: raw.errorNoSubtitles,
    copyOverviewHeader: raw.copyOverviewHeader.replace(
      /(\s*[:：])?$/u,
      " (AI)$1",
    ),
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

const RU_PIVOT_UI_LANGS = new Set([
  "az",
  "ba",
  "be",
  "bg",
  "bs",
  "cs",
  "cv",
  "hr",
  "hy",
  "ka",
  "kk",
  "ky",
  "mk",
  "mn",
  "ru",
  "sk",
  "sl",
  "sr",
  "tg",
  "tt",
  "uk",
  "uz",
]);

/**
 * Asynchronously ensures UI strings exist for ANY language (e.g. "uz", "az",
 * "hi", "vi", "cs", "fi", "nl", "id", "fa", "he", etc.) by translating the UI
 * template once via the multi-tier translation engine and caching it in memory.
 */
export async function ensureSummaryLocaleStrings(
  targetLang?: string | null,
): Promise<SummaryLocaleStrings> {
  const lang = normalizeTargetSummaryLang(targetLang);
  const base = getBaseLangKey(lang);

  if (BUILTIN_TEMPLATES[lang] || BUILTIN_TEMPLATES[base]) {
    return getSummaryLocaleStrings(lang);
  }
  const cachedTemplate = dynamicTemplateCache.get(lang);
  if (cachedTemplate !== undefined) {
    return hydrateTemplate(cachedTemplate);
  }

  let pending = dynamicTemplatePromises.get(lang);
  if (!pending) {
    pending = (async (): Promise<RawSummaryTemplateStrings> => {
      const useRuBase = RU_PIVOT_UI_LANGS.has(base);
      const baseTemplate = useRuBase ? BUILTIN_TEMPLATES.ru : TEMPLATE_EN;
      const sourceLang = useRuBase ? "ru" : "en";
      const sourceValues = TEMPLATE_KEYS.map((k) => baseTemplate[k]);

      try {
        let translated: string[] | string;
        try {
          translated = await translateStringsMultiTier(
            sourceValues,
            sourceLang,
            lang,
          );
        } catch {
          translated = await translate(sourceValues, sourceLang, lang);
        }

        if (
          Array.isArray(translated) &&
          translated.length === TEMPLATE_KEYS.length
        ) {
          const built = { ...baseTemplate };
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
        // Fallback to base template on network error.
      }
      return baseTemplate;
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
 * Fast heuristic + fallback API detection of the language the model actually
 * returned (instead of assuming it is always Russian!).
 */
export async function detectSummarySourceLanguage(
  sampleText: string,
): Promise<string> {
  const clean = sampleText.trim().slice(0, 800);
  if (!clean) return "";

  const cyrillicMatches = clean.match(/[\u0400-\u04FF]/g)?.length ?? 0;
  const latinMatches = clean.match(/[A-Za-z]/g)?.length ?? 0;

  // Belarusian-specific Cyrillic letter: Ў / ў
  if (/[\u040E\u045E]/u.test(clean)) {
    return "be";
  }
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

  // Serbian-specific Cyrillic letters: Ђ, Ј, Љ, Њ, Ћ, Џ
  if (
    /[\u0402\u0452\u0408\u0458\u0409\u0459\u040A\u045A\u040B\u045B\u040F\u045F]/u.test(
      clean,
    )
  ) {
    return "sr";
  }

  // Text written predominantly in Russian Cyrillic
  if (cyrillicMatches > 12 && cyrillicMatches > latinMatches * 2) {
    return "ru";
  }

  // Fast local script detection to save external detect() API quota
  if (/[\u0530-\u058F]/u.test(clean)) return "hy";
  if (/[\u10A0-\u10FF]/u.test(clean)) return "ka";
  if (/[\u0370-\u03FF]/u.test(clean)) return "el";
  if (/[\u0590-\u05FF]/u.test(clean)) return "he";
  if (/[\u0E00-\u0E7F]/u.test(clean)) return "th";
  if (/[\uAC00-\uD7AF]/u.test(clean)) return "ko";
  if (/[\u3040-\u30FF]/u.test(clean)) return "ja";
  if (/[\u1000-\u109F]/u.test(clean)) return "my";
  if (/[\u1780-\u17FF]/u.test(clean)) return "km";
  if (/[\u0E80-\u0EFF]/u.test(clean)) return "lo";
  if (/[\u0D80-\u0DFF]/u.test(clean)) return "si";
  if (/[\u0C80-\u0CFF]/u.test(clean)) return "kn";
  if (/[\u0D00-\u0D7F]/u.test(clean)) return "ml";
  if (/[\u0A00-\u0A7F]/u.test(clean)) return "pa";
  if (/[\u0980-\u09FF]/u.test(clean)) return "bn";
  if (/[\u1200-\u137F]/u.test(clean)) return "am";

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

/**
 * Translates an array of non-empty strings from `sourceLang` (or auto-detected
 * when `""`) into `targetLang` using the 4-tier translation engine.
 * Throws `SummaryTranslationError` on failure instead of silently returning
 * untranslated Russian strings.
 */
export async function translateStringsBatch(
  items: string[],
  targetLang: string,
  options: {
    sourceLang?: string;
    signal?: AbortSignal;
    contextTitle?: string;
    contextChapterTitles?: string[];
    rawSummaryForEntityMatch?: string[];
    entityContext?: SummaryEntityContext;
    glossary?: ResolvedEntityGlossary;
    canonicalEntityMap?: Map<string, string>;
    preferredProviders?: ReadonlyArray<TranslationProviderId>;
    experimentalMadlad?: boolean;
    isPrivateCloudVideo?: boolean;
  } = {},
): Promise<string[]> {
  const toLang = normalizeTargetSummaryLang(targetLang);
  if (items.length === 0) {
    return items;
  }

  const nonEmpty = items.filter((item) => Boolean(item?.trim()));
  if (nonEmpty.length === 0) {
    return items;
  }

  let fromLang = options.sourceLang
    ? normalizeTargetSummaryLang(options.sourceLang)
    : "";
  if (!fromLang) {
    const sample = nonEmpty.slice(0, 6).join(". ");
    fromLang = await detectSummarySourceLanguage(sample);
  }

  if (
    fromLang &&
    (fromLang === toLang || getBaseLangKey(fromLang) === getBaseLangKey(toLang))
  ) {
    return items;
  }

  const localizedStrings = getSummaryLocaleStrings(toLang);
  return await translateOverviewWithContext(items, fromLang || "ru", toLang, {
    contextTitle: options.contextTitle,
    contextChapterTitles: options.contextChapterTitles,
    rawSummaryForEntityMatch: options.rawSummaryForEntityMatch,
    entityContext: options.entityContext,
    glossary: options.glossary,
    canonicalEntityMap: options.canonicalEntityMap,
    signal: options.signal,
    preferredProviders: options.preferredProviders,
    experimentalMadlad: options.experimentalMadlad,
    isPrivateCloudVideo: options.isPrivateCloudVideo,
    localizedErrorMessage: localizedStrings.errorTranslation,
  });
}

/**
 * Translates a `SummaryResult` into ANY `targetLang` by whole chapters / groups
 * of chapters with document context, canonical name & terminology grounding
 * from video metadata and original subtitles, programmatic timecode preservation,
 * structural validation, and non-silent error reporting.
 */
export async function translateSummaryResult(
  summary: SummaryResult,
  targetLang: string,
  signal?: AbortSignal,
  options: {
    entityContext?: SummaryEntityContext;
    glossary?: ResolvedEntityGlossary;
    canonicalEntityMap?: Map<string, string>;
    preferredProviders?: ReadonlyArray<TranslationProviderId>;
    experimentalMadlad?: boolean;
    isPrivateCloudVideo?: boolean;
  } = {},
): Promise<SummaryResult> {
  summary = sanitizeAiBrief(summary);
  const toLang = normalizeTargetSummaryLang(targetLang);

  const sampleParts: string[] = [];
  if (summary.title?.trim()) sampleParts.push(summary.title.trim());
  for (const kp of summary.keypoints.slice(0, 4)) {
    if (kp.title?.trim()) sampleParts.push(kp.title.trim());
    for (const th of kp.theses.slice(0, 2)) {
      if (th?.trim()) sampleParts.push(th.trim());
    }
  }
  for (const ov of summary.overallTheses.slice(0, 4)) {
    if (ov?.trim()) sampleParts.push(ov.trim());
  }
  if (sampleParts.length === 0 && summary.briefSummary?.trim()) {
    sampleParts.push(summary.briefSummary.trim().slice(0, 600));
  }

  if (sampleParts.length === 0) {
    return {
      ...summary,
      summaryLanguage: toLang,
      translationVersion: SUMMARY_TRANSLATION_CACHE_VERSION,
    };
  }

  const knownSourceLang = summary.summaryLanguage
    ? normalizeTargetSummaryLang(summary.summaryLanguage)
    : await detectSummarySourceLanguage(sampleParts.slice(0, 8).join(". "));

  if (
    knownSourceLang &&
    (knownSourceLang === toLang ||
      (getBaseLangKey(knownSourceLang) === getBaseLangKey(toLang) &&
        !knownSourceLang.startsWith("zh-") &&
        !toLang.startsWith("zh-")))
  ) {
    return {
      ...summary,
      summaryLanguage: toLang,
      translationVersion: SUMMARY_TRANSLATION_CACHE_VERSION,
    };
  }

  const localizedStrings = getSummaryLocaleStrings(toLang);
  const { result } = await translateSummaryContextual(
    summary,
    knownSourceLang || "ru",
    toLang,
    {
      entityContext: options.entityContext,
      glossary: options.glossary,
      canonicalEntityMap: options.canonicalEntityMap,
      signal,
      preferredProviders: options.preferredProviders,
      experimentalMadlad: options.experimentalMadlad,
      isPrivateCloudVideo: options.isPrivateCloudVideo,
      localizedErrorMessage: localizedStrings.errorTranslation,
    },
  );

  return result;
}
