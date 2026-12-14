// Cloudflare Worker: injects crawlable HTML, metadata, canonical URLs, and
// structured data for public SEO routes while keeping the user-facing SPA fast.

import { postGuides } from './src/data/postGuides'
import { figureSvg, figures } from './src/data/figures'
import { splitTableBlocks, tableToText } from './src/lib/textTables'
import { apiPaperSlug, canonicalPaperSlug, paperPath, paperSeoOverride } from './src/lib/paperSeo'
import { cleanPassageText, formatQuestionExamTag, questionPath, questionRealSlug, stripQuestionNumberPrefix } from './src/lib/questionUrl'
import { questionTopic } from './src/lib/questionTopic'
import { guidePathForExam } from './src/lib/examLinks'
import { buildPaperFaqs, paperFaqJsonLd } from './src/lib/paperFaqs'
import { removeRedundantAnswerLead } from './src/lib/explanationText'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AboutPage } from './src/pages/AboutPage'
import { ContactPage } from './src/pages/ContactPage'
import { DisclaimerPage } from './src/pages/DisclaimerPage'
import { ExamCatalogPage } from './src/pages/ExamCatalogPage'
import { PrivacyPolicyPage } from './src/pages/PrivacyPolicyPage'
import { StudyMaterialPage } from './src/pages/StudyMaterialPage'
import { TermsPage } from './src/pages/TermsPage'
import { RiversOfIndiaPage, GEOGRAPHY_MAP_FAQS } from './src/pages/RiversOfIndiaPage'
import { ConstitutionExplorerPage, CONSTITUTION_EXPLORER_FAQS } from './src/pages/ConstitutionExplorerPage'
import { HistoryTimelinePage, HISTORY_TIMELINE_FAQS } from './src/pages/HistoryTimelinePage'
import { RamsarWetlandsPage } from './src/pages/RamsarWetlandsPage'
import { RAMSAR_FAQS } from './src/data/ramsarSitesIndia'
import { IndianRiversBlogPage } from './src/pages/IndianRiversBlogPage'
import { INDIAN_RIVERS_ARTICLE_META } from './src/pages/indianRiversArticleMeta'
import { JkssbVocabBlogPage, SscCglVocabBlogPage } from './src/pages/VocabBlogPage'
import {
  JKSSB_VOCAB_CONFIG,
  JKSSB_VOCAB_PATH,
  RETIRED_COMBINED_VOCAB_PATH,
  SSC_CGL_VOCAB_CONFIG,
  SSC_CGL_VOCAB_PATH,
} from './src/pages/vocabBlogArticleMeta'
import { BlogIndexPage } from './src/pages/BlogIndexPage'
import { buildGuideFaqs } from './src/lib/guideFaqs'
import { GUIDE_INTELLIGENCE } from './src/data/guideIntelligence'
import { getExamFaqs } from './src/data/examFaq'
import { examHubSeoDescription, examHubSeoTitle } from './src/lib/pageTitles'
import { MemoryRouter } from 'react-router-dom'
import type { Exam } from './src/lib/api'

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> }
}

type PageMeta = {
  title: string
  description: string
  jsonLd?: unknown
  contentHtml?: string
  robots?: string
  googlebotRobots?: string
  redirect?: string  // canonical path to 301 to (set when the URL is non-canonical)
}

type ExamData = {
  slug: string
  shortName: string
  name: string
  description: string
  totalQuestions?: number
  papers?: number
  mocks?: number
  subjects?: string[]
  boardSlug?: string
  // Number of sub-exams under this one. Used when rendering the board hub.
  childExamCount?: number
}

type PaperData = {
  slug: string
  title: string
  description: string
  examSlug: string
  examName: string
  year?: string
  shift?: string
  questions?: number
  subjects?: string[]
  heldOn?: string
  sourceUrl?: string
  negativeMarking?: number
  durationMinutes?: number
  maxMarks?: number
}

type MockData = {
  slug: string
  examSlug: string
  examName: string
  title: string
  description: string
  questions: number
  durationMinutes: number
  difficulty: string
  isFree: boolean
  subjects?: string[]
}

type RelatedQuestionData = {
  urlCode: string
  question: string
  subject: string
  examName: string
  examSlug: string
  year: string
}

type QuestionData = {
  slug: string
  urlCode?: string
  /** Shared reading-comprehension text, kept out of `question` so the heading
   *  and the URL keywords come from the question actually asked. */
  passage?: string
  question: string
  examName: string
  examSlug: string
  year: string
  questionNo: string | number
  answerKey: string
  answer: string
  explanation: string
  paperSlug?: string
  paper: string
  subject?: string
  options?: Array<{ key: string; text: string }>
  tags?: string[]
  images?: string[]
  translations?: Partial<Record<'en' | 'hi', { passage?: string; question?: string; options?: string[] }>>
}

// Google-InspectionTool is what Search Console's URL Inspection and the Rich
// Results Test crawl with (NOT "Googlebot") — without it those tools see the
// empty SPA shell and report "No items detected" even though real Googlebot
// gets the prerendered page. GoogleOther/Storebot cover Google's other fetchers.
const BOT_UA = /Googlebot|Google-InspectionTool|GoogleOther|Storebot-Google|Google-Extended|Bingbot|bingbot|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-Web|Claude-User|anthropic-ai|PerplexityBot|Perplexity-User|FacebookBot|Meta-ExternalAgent|Applebot|Slurp|DuckDuckBot|YandexBot|Sogou|Exabot|facebot|ia_archiver|LinkedInBot|Twitterbot|WhatsApp|Slack|TelegramBot|Discordbot|AhrefsBot|SemrushBot|DotBot|MJ12bot|Screaming Frog|SiteAuditBot|PetalBot/i
const API = 'https://api.ministryofpapers.com'
const BASE = 'https://ministryofpapers.com'

const API_TIMEOUT_MS = 4000

function renderStaticPage(pathname: string, page: ReactNode): string {
  return renderToStaticMarkup(createElement(
    MemoryRouter,
    { initialEntries: [pathname] },
    page,
  ))
}

// Recommended QAPage fields (Google "improve item appearance"): the platform
// authors and verifies every solution, so it is the author of both the
// question write-up and the accepted answer.
const QA_AUTHOR = { '@type': 'Organization', name: 'Ministry of Papers', url: BASE }
function qaDate(year: string | number | undefined): string {
  const m = String(year ?? '').match(/\d{4}/)
  // Full ISO 8601 datetime with an explicit UTC offset — Google's QAPage
  // validator rejects a bare date (YYYY-MM-DD) for datePublished as both an
  // "invalid datetime value" and "missing a time zone".
  return `${m ? m[0] : '2026'}-01-01T00:00:00+00:00`
}

// Content-Security-Policy for the SPA shell. Shipped as Report-Only so it CANNOT
// break the site — it only logs violations to the browser console. Watch for a few
// days (Google sign-in, GA, KaTeX, framer-motion), then rename the header to
// `Content-Security-Policy` to enforce it.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://accounts.google.com https://apis.google.com https://www.googletagmanager.com https://www.google-analytics.com https://www.clarity.ms https://*.clarity.ms",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://api.ministryofpapers.com https://assets.ministryofpapers.com https://accounts.google.com https://www.google-analytics.com https://region1.google-analytics.com https://www.clarity.ms https://*.clarity.ms",
  "frame-src https://accounts.google.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

// withSecurityHeaders adds hardening headers to an HTML response. These are all
// safe (no behavioural change); CSP is Report-Only (see above).
function withSecurityHeaders(headers: Headers): Headers {
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  headers.set('Content-Security-Policy-Report-Only', CSP)
  return headers
}

const LEGACY_REDIRECTS: Record<string, string> = {
  '/rivers-of-india': '/india-physical-geography-map',
  '/exam': '/exams',
  '/mock-test': '/exams',
  '/pyq-papers': '/exams',
  '/pdf-library': '/exams',
  '/tests': '/exams',
  '/practice': '/exams',
  '/attempted': '/analytics',
  // The blog is retired in full. Every article restated what the exam's guide
  // already covers in more depth (syllabus, pattern, eligibility, dates), so
  // the two pages competed for the same queries and the thinner one diluted
  // the guide. Each article 301s to the guide for the same exam, which keeps
  // the accumulated link equity instead of dropping it on a 404.
  '/blog/jkssb-patwari-exam': '/guide/jkssb-patwari',
  '/blog/jkssb-junior-assistant-exam': '/guide/jkssb-junior-assistant',
  '/blog/ibps-po-exam': '/guide/ibps-po',
  '/blog/ssc-cgl-exam': '/guide/ssc-cgl',
  '/blog/upsc-cse-exam': '/guide/upsc-cse',
  // '/blog/neet-ug-exam': '/guide/neet-ug',
  '/blog/bpsc-exam': '/guide/bpsc-cce',
  '/blog/jkpsc-jkcce-exam': '/guide/jkcce',
  '/blog/rssb-patwari-exam': '/guide/rssb-patwari',
  '/blog/jkssb-sub-inspector-exam': '/guide/jkpsi',
  // A board has no syllabus or pattern of its own - JKSSB runs 10 different
  // exams with 10 different papers - so a board-level guide could only restate
  // its children. The hub at /exam/jkssb is the page that aggregates them.
  '/guide/jkssb': '/exam/jkssb',
  // Guides describe one exam. These three held leaf-exam content (BPSC CCE,
  // RSSB Patwari, JKCCE) but sat on board slugs, so the URL claimed a board the
  // page never covered. Moved to the exam they actually describe.
  '/guide/bpsc': '/guide/bpsc-cce',
  '/guide/rssb': '/guide/rssb-patwari',
  '/guide/jkpsc': '/guide/jkcce',
}

const STATIC_META: Record<string, PageMeta> = {
  '/': {
    title: 'Ministry of Papers - Every Exam Paper. Solved & Free.',
    description: 'Search previous year questions from UPSC, SSC, State PSCs, JEE and 200+ exams. Every answer solved, explained, and free - no login needed.',
    // The homepage is served through the Worker now (assets run_worker_first),
    // so give bots a real <h1> and crawlable intro instead of the empty SPA
    // shell. Keeps the homepage from being flagged for a missing <h1>.
    contentHtml: `<article class="seo-rendered">
      <h1>Ministry of Papers — Free Previous Year Question Papers, Solved &amp; Explained</h1>
      <p>Ministry of Papers is India's free platform for <strong>previous year question papers (PYQs)</strong> and <strong>mock tests</strong>. Every question is <strong>fully solved</strong> with the official answer key and a detailed explanation — no login, no paywall.</p>
      <p>Practise solved papers for <strong>UPSC Civil Services, SSC CGL, State PSCs (BPSC, JKSSB, JKPSC, RSSB), Railways (RRB NTPC), Banking (IBPS PO)</strong> and 200+ competitive exams, in both <strong>English and Hindi</strong>.</p>
      <nav aria-label="Browse exams">
        <a href="/exams">Browse all exams</a>
        <a href="/exam/upsc-cse">UPSC CSE</a>
        <a href="/exam/ssc-cgl">SSC CGL</a>
        <a href="/exam/bpsc">BPSC</a>
        <a href="/exam/jkssb">JKSSB</a>
        <a href="/exam/rrb-ntpc">RRB NTPC</a>
        <a href="/exam/ibps-po">IBPS PO</a>
        <a href="/exam/kashmir-university">Kashmir University</a>
        <a href="/pyq/upsc-cse-prelims-2026-gs1">UPSC CSE Prelims 2026 GS1</a>
        <a href="/pyq/kashmir-university-jaa-2026-set-a">Kashmir University JAA 2026</a>
        <a href="/pyq/jkssb-accounts-assistant-finance-2026">JKSSB FAA 2026</a>
        <a href="/pyq/jkssb-wildlife-guard-question-paper-2026">JKSSB Wildlife Guard 2026</a>
        <a href="/pyq/jkssb-junior-assistant-question-paper-2026">JKSSB Junior Assistant 2026</a>
        <a href="/pyq/jkssb-field-assistant-2026-may-20">JKSSB Field Assistant 2026</a>
        <a href="/pyq/ssc-cgl-2026-oct01-shift1">SSC CGL 2026 01 Oct Shift 1</a>
        <a href="/pyq/ssc-cgl-2026-sep30-shift2">SSC CGL 2026 30 Sep Shift 2</a>
        <a href="/guide/jkssb-constable-telecom">JKSSB Constable Telecommunication Guide &amp; Final Cutoffs</a>
        <a href="/guide/jkssb-patwari">JKSSB Patwari Exam Guide</a>
        <a href="/guide/jkssb-junior-assistant">JKSSB Junior Assistant Exam Guide</a>
        <a href="/guide/ssc-cgl">SSC CGL Exam Guide</a>
        <a href="/guide/upsc-cse">UPSC CSE Exam Guide</a>
        <a href="/blog">Study Guides &amp; Blog</a>
        <a href="/blog/jkssb-most-repeated-synonyms-antonyms">JKSSB Most Repeated Synonyms &amp; Antonyms</a>
        <a href="/blog/ssc-cgl-most-repeated-synonyms-antonyms">SSC CGL Most Repeated Synonyms &amp; Antonyms</a>
        <a href="/blog/indian-rivers-and-tributaries">Indian Rivers and Their Tributaries</a>
        <a href="/study-material">Interactive Study Material Tools</a>
        <a href="/constitution-of-india">Constitution of India Explorer (Articles 1–395)</a>
        <a href="/modern-indian-history-timeline">Modern Indian History Timeline (1757–1947)</a>
        <a href="/ramsar-wetlands-and-national-parks">Ramsar Wetlands of India Timeline</a>
        <a href="/india-physical-geography-map">Explore India’s physical geography map</a>
      </nav>
    </article>`,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Ministry of Papers',
      alternateName: 'MinistryOfPapers',
      url: BASE,
      description: 'Free previous year question papers and mock tests for UPSC, SSC, State PSCs, JEE and 200+ exams — every answer solved and explained.',
      publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE, logo: `${BASE}/favicon.svg` },
      potentialAction: {
        '@type': 'SearchAction',
        target: { '@type': 'EntryPoint', urlTemplate: `${BASE}/exams?q={search_term_string}` },
        'query-input': 'required name=search_term_string',
      },
    },
  },
  '/exams': {
    title: 'Browse Competitive Exams - Free PYQ Papers & Mock Tests',
    description: 'Browse competitive exams - UPSC, SSC, Banking, Railways, State PSCs and more. Access PYQs and mock tests for every exam.',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Exam Catalog - Ministry of Papers',
      description: 'Browse competitive exams - UPSC, SSC, Banking, Railways, State PSCs and more.',
      url: `${BASE}/exams`,
      dateModified: '2026-11-16',
      breadcrumb: {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
          { '@type': 'ListItem', position: 2, name: 'Exams', item: `${BASE}/exams` },
        ],
      },
    },
  },
  '/india-physical-geography-map': {
    title: 'India Physical Geography Map: Rivers, Lakes & Exam Facts',
    description: 'Explore an interactive physical geography map of India with major rivers, tributaries, lakes and reservoirs, plus concise competitive-exam facts.',
    contentHtml: renderStaticPage('/india-physical-geography-map', createElement(RiversOfIndiaPage)),
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'LearningResource',
        name: 'India Physical Geography Map: Rivers, Lakes and Exam Facts',
        description: 'Study major Indian rivers, tributaries, lakes and reservoirs, their states, river connections and competitive-exam facts with an interactive map.',
        url: `${BASE}/india-physical-geography-map`,
        dateModified: '2026-11-16',
        learningResourceType: 'Interactive map',
        educationalLevel: 'General education',
        keywords: 'rivers and lakes of India map, major lakes of India, Indian rivers and tributaries, Indian geography questions, Himalayan rivers, Peninsular rivers, reservoirs of India',
        inLanguage: 'en',
        isAccessibleForFree: true,
        provider: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
            { '@type': 'ListItem', position: 2, name: 'Geography', item: `${BASE}/india-physical-geography-map` },
            { '@type': 'ListItem', position: 3, name: 'India Geography Map', item: `${BASE}/india-physical-geography-map` },
          ],
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: GEOGRAPHY_MAP_FAQS.map((faq) => ({
          '@type': 'Question',
          name: faq.q,
          acceptedAnswer: {
            '@type': 'Answer',
            text: faq.a,
          },
        })),
      },
    ],
  },
  '/constitution-of-india': {
    title: 'Constitution of India: Articles 1–395, Preamble & Schedules | Ministry of Papers',
    description: 'Master the Constitution of India: Authentic Preamble, all 395+ articles across 25 parts, student teaching notes, and landmark Supreme Court rulings.',
    contentHtml: renderStaticPage('/constitution-of-india', createElement(ConstitutionExplorerPage)),
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'LearningResource',
        name: 'Interactive Constitution of India Explorer: Preamble, Articles 1–395 & Schedules',
        description: 'Comprehensive pedagogical directory of the Constitution of India: full text of Preamble, all 395+ articles across 25 parts, student teaching notes, and Supreme Court jurisprudence.',
        url: `${BASE}/constitution-of-india`,
        dateModified: '2026-11-16',
        educationalLevel: 'Competitive Exams (UPSC, State PSC, SSC)',
        learningResourceType: 'Study guide and primary legal reference',
        isAccessibleForFree: true,
        inLanguage: 'en-IN',
        provider: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
            { '@type': 'ListItem', position: 2, name: 'Study Tools', item: `${BASE}/exams` },
            { '@type': 'ListItem', position: 3, name: 'Constitution of India Explorer', item: `${BASE}/constitution-of-india` },
          ],
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: CONSTITUTION_EXPLORER_FAQS.map((faq) => ({
          '@type': 'Question',
          name: faq.q,
          acceptedAnswer: {
            '@type': 'Answer',
            text: faq.a,
          },
        })),
      },
    ],
  },
  '/modern-indian-history-timeline': {
    title: 'Modern Indian History: Chronological Timeline (1757–1947) | Ministry of Papers',
    description: 'Master Modern Indian History (1757–1947) in strict chronological sequence. Verified exam takeaways, Governor-Generals, and landmark British Acts for UPSC & State PSCs.',
    contentHtml: renderStaticPage('/modern-indian-history-timeline', createElement(HistoryTimelinePage)),
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'LearningResource',
        name: 'Modern Indian History: Chronological Timeline (1757–1947)',
        description: 'Chronological timeline of Modern Indian History from the Battle of Plassey to Independence, with verified exam takeaways for UPSC, JKPSC CCE, and State PSCs.',
        url: `${BASE}/modern-indian-history-timeline`,
        dateModified: '2026-11-16',
        educationalLevel: 'Competitive Exams (UPSC, State PSC, SSC)',
        learningResourceType: 'Timeline, study guide, and historical reference',
        isAccessibleForFree: true,
        inLanguage: 'en-IN',
        provider: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
            { '@type': 'ListItem', position: 2, name: 'Study Tools', item: `${BASE}/exams` },
            { '@type': 'ListItem', position: 3, name: 'Modern Indian History Timeline', item: `${BASE}/modern-indian-history-timeline` },
          ],
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: HISTORY_TIMELINE_FAQS.map((faq) => ({
          '@type': 'Question',
          name: `[${faq.examTag}] ${faq.q}`,
          acceptedAnswer: {
            '@type': 'Answer',
            text: `${faq.a} Key Takeaway: ${faq.takeaway}`,
          },
        })),
      },
    ],
  },
  '/ramsar-wetlands-and-national-parks': {
    title: 'Ramsar Wetlands of India (103 Sites): Complete Chronological Timeline (1981–2026) | Ministry of Papers',
    description: 'Complete vertical linewise explorer of all 103 Ramsar sites of India in strict chronological sequence (1981–2026). River basins, endemic fauna, Montreux Record status, tentative candidates, and real UPSC/PSC exam questions.',
    contentHtml: renderStaticPage('/ramsar-wetlands-and-national-parks', createElement(RamsarWetlandsPage)),
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'LearningResource',
        name: 'Ramsar Wetlands of India: Complete Chronological Timeline (1981–2026)',
        description: 'Complete pedagogical guide to India’s 103 Ramsar sites arranged chronologically by year of designation (1981–2026), with river basins, endemic fauna, tentative candidate pipelines, and Montreux Record details for UPSC and State PSC exams.',
        url: `${BASE}/ramsar-wetlands-and-national-parks`,
        dateModified: '2026-11-16',
        educationalLevel: 'Competitive Exams (UPSC, State PSC, SSC)',
        learningResourceType: 'Timeline, study guide, and environmental directory',
        isAccessibleForFree: true,
        inLanguage: 'en-IN',
        provider: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
            { '@type': 'ListItem', position: 2, name: 'Study Tools', item: `${BASE}/exams` },
            { '@type': 'ListItem', position: 3, name: 'Ramsar Wetlands Timeline', item: `${BASE}/ramsar-wetlands-and-national-parks` },
          ],
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: RAMSAR_FAQS.map((faq) => ({
          '@type': 'Question',
          name: `[${faq.examTag}] ${faq.question}`,
          acceptedAnswer: {
            '@type': 'Answer',
            text: `${faq.answer} Key Takeaway Rule: ${faq.examTakeaway}`,
          },
        })),
      },
    ],
  },
  '/blog': {
    title: 'Blog: Written Study Guides & PYQ Articles | Ministry of Papers',
    description: 'Evergreen written study guides and PYQ vocabulary archives for JKSSB, SSC CGL, UPSC, and State PSC aspirants.',
    contentHtml: renderStaticPage('/blog', createElement(BlogIndexPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Articles and study guides',
      description: 'Comprehensive study guides, physical geography resources, and exam syllabus breakdowns.',
      url: `${BASE}/blog`,
      inLanguage: 'en-IN',
      isPartOf: { '@type': 'WebSite', name: 'Ministry of Papers', url: BASE },
    },
  },
  '/study-material': {
    title: 'Study Material & Interactive Visual Learning Suites | Ministry of Papers',
    description:
      'Explore 4 interactive visual learning suites for UPSC CSE, SSC, JKSSB, and State PSCs: Constitution of India Explorer (Articles 1–395), Modern History Timeline (1757–1947), Ramsar Wetlands Registry (1981–2026), and India Physical Geography Map.',
    contentHtml: renderStaticPage('/study-material', createElement(StudyMaterialPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Study Material & Interactive Learning Suites — Ministry of Papers',
      description:
        'Interactive visual learning suites for UPSC CSE, SSC, JKSSB, and State PSCs: Constitution of India Explorer, Modern History Timeline, Ramsar Wetlands Registry, and India Physical Geography Map.',
      url: `${BASE}/study-material`,
      inLanguage: 'en-IN',
      isPartOf: { '@type': 'WebSite', name: 'Ministry of Papers', url: BASE },
    },
  },
  '/blog/indian-rivers-and-tributaries': {
    title: INDIAN_RIVERS_ARTICLE_META.title,
    description: INDIAN_RIVERS_ARTICLE_META.description,
    contentHtml: renderStaticPage('/blog/indian-rivers-and-tributaries', createElement(IndianRiversBlogPage)),
    jsonLd: INDIAN_RIVERS_ARTICLE_META.jsonLd,
  },
  [JKSSB_VOCAB_PATH]: {
    title: JKSSB_VOCAB_CONFIG.title,
    description: JKSSB_VOCAB_CONFIG.description,
    contentHtml: renderStaticPage(JKSSB_VOCAB_PATH, createElement(JkssbVocabBlogPage)),
    jsonLd: JKSSB_VOCAB_CONFIG.jsonLd,
  },
  [SSC_CGL_VOCAB_PATH]: {
    title: SSC_CGL_VOCAB_CONFIG.title,
    description: SSC_CGL_VOCAB_CONFIG.description,
    contentHtml: renderStaticPage(SSC_CGL_VOCAB_PATH, createElement(SscCglVocabBlogPage)),
    jsonLd: SSC_CGL_VOCAB_CONFIG.jsonLd,
  },
  '/about': {
    title: 'About Us — Ministry of Papers | Editorial Policy & Mission',
    description: "Ministry of Papers is India's independent platform for verified previous year exam questions — mission, 4-step verification standards, and editorial governance.",
    contentHtml: renderStaticPage('/about', createElement(AboutPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'AboutPage',
      name: 'About Ministry of Papers',
      url: `${BASE}/about`,
      description: 'Ministry of Papers provides 100% free, human-verified previous year competitive examination questions, official answer keys, and pedagogical explanations for Indian aspirants.',
      publisher: {
        '@type': 'Organization',
        name: 'Ministry of Papers',
        url: BASE,
        logo: `${BASE}/favicon.svg`,
        foundingDate: '2024',
        contactPoint: [
          { '@type': 'ContactPoint', email: 'hello@ministryofpapers.com', contactType: 'general inquiries' },
          { '@type': 'ContactPoint', email: 'editorial@ministryofpapers.com', contactType: 'editorial and content corrections' },
          { '@type': 'ContactPoint', email: 'grievance@ministryofpapers.com', contactType: 'grievance officer' },
        ],
      },
    },
  },
  '/contact': {
    title: 'Contact Us — Ministry of Papers',
    description: 'Get in touch with Ministry of Papers. Email contacts for general inquiries, content error reviews, paper submissions, and statutory grievance redressal.',
    contentHtml: renderStaticPage('/contact', createElement(ContactPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'ContactPage',
      name: 'Contact Ministry of Papers',
      url: `${BASE}/contact`,
      publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE, logo: `${BASE}/favicon.svg` },
    },
  },
  '/disclaimer': {
    title: 'Disclaimer & Non-Affiliation Statement — Ministry of Papers',
    description: 'Disclaimer of government affiliation, nominative trademark fair use, and educational fair dealing policy for Ministry of Papers.',
    contentHtml: renderStaticPage('/disclaimer', createElement(DisclaimerPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Disclaimer — Ministry of Papers',
      url: `${BASE}/disclaimer`,
      publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE, logo: `${BASE}/favicon.svg` },
    },
  },
  '/privacy': {
    title: 'Privacy Policy — Ministry of Papers',
    description: 'Privacy Policy for Ministry of Papers: how personal information is collected, protected under DPDP Act 2023, Google OAuth Limited Use disclosure, and Grievance Officer details.',
    contentHtml: renderStaticPage('/privacy', createElement(PrivacyPolicyPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Privacy Policy — Ministry of Papers',
      url: `${BASE}/privacy`,
      publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE, logo: `${BASE}/favicon.svg` },
    },
  },
  '/terms': {
    title: 'Terms of Service — Ministry of Papers',
    description: 'Terms of Service for Ministry of Papers: candidate rules, acceptable use, public-domain content policy, and user account terms.',
    contentHtml: renderStaticPage('/terms', createElement(TermsPage)),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: 'Terms of Service — Ministry of Papers',
      url: `${BASE}/terms`,
      publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE, logo: `${BASE}/favicon.svg` },
    },
  },
}

// Bump to invalidate ALL edge-cached API responses at once (the query param
// changes the Cloudflare cache key, forcing a fresh origin fetch). Needed once
// to flush ~500 stale cached 404s; the API ignores unknown query params.
//
// Bumped to '3' after repairing 152 questions stuck on "Pending official key"
// and rewriting 33 explanations: question responses are edge-cached for 86400s,
// so without this the corrected pages would have stayed invisible to crawlers
// for up to a day — exactly the window in which the Search Console fixes are
// being validated. Bumped to '4' after normalising the tag vocabulary.
// Bumped to '23' after adding 100 explanations and tag sets to the JKCCE
// Prelims 2024 GS-I paper, which turns 100 edge-cached "no explanation"
// responses stale in one go. Bumped again to '24' when 31 stems in that paper
// were re-split to lift the closing rubric ("The correct answer/s is/are:")
// off the last list item — that line is what isGenericStem() reads, so until
// the edge refetches, those pages keep the broken <title> built from it.
// '25' completes the same pass: that paper's tags were authored subject-first,
// so questionTopic() returned the subject and the description printed it twice.
// '26' picks up one last stem (Q57) whose rubric opens "Their correct sequence
// …" — a possessive lead-in the peeler did not recognise until a DB-side audit
// found it still shipping as that page's title.
// '27' ensures title generation sees the fresh question data after ignoring
// tags that merely repeat the exam, year or subject.
// '28' refreshes the edge cache for the human-rewritten JKCCE 2025 GS-I
// explanations and curated topic tags.
// '32' refreshes the edge cache after consolidating JKSSB subjects into clean canonical names.
// '33' refreshes edge cache with upgraded About, Contact, Disclaimer, Privacy, and Guide FAQ schema.
// '34' refreshes edge cache with JKSSB FAA 2026 (15 Nov Set C) 120 solved explanations and sitewide quality upgrades.
const API_CACHE_VERSION = '39'

// Every SSR subrequest leaves the Worker from the same Cloudflare egress
// address, so the API's per-IP rate limiter (120/min on the public endpoints)
// saw ALL prerendering — every crawler, every page — as one client. A question
// page costs ~3 subrequests, so the whole site could only be prerendered ~40
// times a minute; past that the API returned 429, apiJson turned that into
// null, and the Worker reported 404. That is what put 53 live question pages
// into Search Console as "Not found (404)".
//
// Forwarding the real visitor IP puts each client back in its own bucket, which
// is what the limiter was always meant to do.
function apiFetch(url: string, cacheTtl: number, clientIp?: string): Promise<Response> {
  const versioned = url + (url.includes('?') ? '&' : '?') + '_cv=' + API_CACHE_VERSION
  return fetch(versioned, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    headers: clientIp ? { 'X-Forwarded-For': clientIp } : undefined,
    cf: {
      cacheEverything: true,
      // Cache 2xx for the full TTL, but NEVER pin a 404/5xx for hours. A single
      // transient 404 (e.g. during a slug migration or deploy) used to get
      // cached for 24h, so valid question pages returned 404 to crawlers — every
      // such page shared the "404 Not Found" title and an empty description,
      // which Bing flags as duplicate/short metadata. Short error TTLs let a
      // stale 404 self-heal on the next crawl instead.
      cacheTtlByStatus: { '200-299': cacheTtl, '300-399': 60, '400-499': 5, '500-599': 0 },
    },
  } as RequestInit)
}

// The API failing to answer is NOT the same as the resource not existing, and
// conflating the two is what made crawlers see 404 on live pages. Only a 404/410
// means "absent"; a 429, a 5xx, a timeout or unparseable JSON means "ask again
// later", and must surface as 503 so Google retries instead of deindexing.
class TransientApiError extends Error {}

async function apiJson<T>(url: string, cacheTtl: number, clientIp?: string): Promise<T | null> {
  let res: Response
  try {
    res = await apiFetch(url, cacheTtl, clientIp)
  } catch {
    throw new TransientApiError(`unreachable: ${url}`)
  }
  if (res.status === 404 || res.status === 410) return null
  if (!res.ok) throw new TransientApiError(`${res.status}: ${url}`)
  try {
    return (await res.json()) as T
  } catch {
    throw new TransientApiError(`bad json: ${url}`)
  }
}

// Companion data that enriches a page but must never sink it — a missing
// related-questions list is worth rendering the page without.
function apiJsonOptional<T>(url: string, cacheTtl: number, clientIp?: string): Promise<T | null> {
  return apiJson<T>(url, cacheTtl, clientIp).catch(() => null)
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const GREEK: Record<string, string> = {
  theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', pi: 'π',
  lambda: 'λ', mu: 'μ', sigma: 'σ', omega: 'ω', phi: 'φ', rho: 'ρ',
}
// SSR titles/H1s/descriptions are plain text, so raw LaTeX ($, \dfrac, \theta)
// reads badly in a SERP. Convert the common math to readable plain text.
function mathToText(s: string): string {
  return s
    .replace(/\\sqrt\s*{([^{}]*)}/g, '√$1')
    .replace(/\\d?frac\s*{([^{}]*)}\s*{([^{}]*)}/g, '$1/$2')
    .replace(/\\(theta|alpha|beta|gamma|delta|pi|lambda|mu|sigma|omega|phi|rho)\b/gi, (_m, g: string) => GREEK[g.toLowerCase()] ?? '')
    .replace(/\\(sin|cos|tan|cot|sec|cosec|csc|log|ln)\b/g, '$1')
    .replace(/\\times/g, '×').replace(/\\div/g, '÷').replace(/\\cdot/g, '·')
    .replace(/\\pm/g, '±').replace(/\\leq/g, '≤').replace(/\\geq/g, '≥').replace(/\\neq/g, '≠').replace(/\\infty/g, '∞')
    .replace(/\\[a-zA-Z]+/g, '') // drop any other LaTeX command
    .replace(/[${}]/g, '')       // drop $ delimiters and leftover braces
}
// [[water:MARKET]] carries a visual instruction that plain text cannot show, so
// in a <title>, a meta description or JSON-LD it reduces to the bare word —
// "MARKET" reads correctly in a SERP, "[[water:MARKET]]" does not.
// 'waterline' must precede 'water' in the alternation, or 'water' matches first
// and leaves a stray "line:" behind.
const FLIP_RE = /\[\[(waterline|water|mirror|rotate):([^\]\n]+)\]\]/g

function stripMarkdown(s: string): string {
  // A table's rows read as gibberish once the pipes are stripped ("5 2 3 10 40"),
  // so in plain-text contexts each row becomes a comma-separated list instead.
  const flattened = splitTableBlocks(String(s ?? ''))
    .map((seg) => (seg.kind === 'table' ? tableToText(seg.rows) : seg.content))
    .join('\n')
  return mathToText(flattened)
    // A figure has no words of its own, so in plain-text contexts (title, meta
    // description, JSON-LD) it becomes its <title> — the only description of the
    // geometry that exists. Dropping it would leave those questions describing
    // a diagram that is nowhere in the text.
    .replace(/\[\[fig:([^\]\n]+)\]\]/g, (whole, key: string) => figures[key]?.title ?? whole)
    .replace(FLIP_RE, (_m: string, axis: string, word: string) =>
      axis === 'waterline'
        // The given figure, not a transform — in plain text it is just the word.
        ? word
        : `${word} (${axis === 'water' ? 'water image' : axis === 'mirror' ? 'mirror image' : 'rotated 180 degrees'})`)
    .replace(/!\[[^\]]*]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)]\([^)]+\)/g, '$1')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// stripMarkdown collapses every run of whitespace, which is right for a title
// or a meta description but wrong for structured-data question text: a
// statement list or a match-the-following grid run onto one line reads as a
// single sentence. This strips the same markers line by line so the numbered
// items, List-I/List-II rows and A&R statements keep their own lines.
function stripMarkdownKeepLines(s: string): string {
  return String(s ?? '')
    .split('\n')
    .map((line) => stripMarkdown(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// The one line that identifies a question page — used for both the <h1> and the
// <title>, and mirrored by QuestionPage on the client so a crawler and a reader
// see the same heading.
//
// Prefer the line that is actually being asked. Assertion & Reason items have
// none (no line ends in "?") and their last line is the rubric shared by every
// such question, so fall back to the Assertion, which is the substance and is
// unique per question. Without this, all 20 A&R pages in a paper shared one
// title: "Given below are two statements, one is labelled as Assertion (A)…".
//
// Passage-led comprehension items are the third case: they ask their question
// as a stem ending in ":" rather than "?", so neither rule above fires and the
// first line wins — which is the passage header. That made 52 indexed pages
// render <h1>Passage for Questions (1-5)</h1> instead of the question. Prefer
// the last stem line, skipping rubric boilerplate that identifies nothing.
//
// Two guards keep this from making things worse. Trailing labels like
// "Conclusions:" or "Statements:" also end in ":" but name nothing, so they are
// excluded by RUBRIC_LINE and by a six-word floor — without the floor, 22 pages
// regressed from a real first line to a bare "Conclusions:".
const RUBRIC_LINE =
  /^(select|choose|consider|options?|codes?|conclusions?|statements?|directions?|instructions?|read|study|answer)\b/i
// A line consisting solely of a flip/figure token, e.g. "[[waterline:MARKET]]".
const FIGURE_ONLY = /^\[\[(?:fig|waterline|water|mirror|rotate):[^\]\n]+\]\]$/
const STEM_MIN_WORDS = 6

function substantiveQuestionLine(question: string): string {
  // Figure-only lines are dropped BEFORE stripMarkdown, because stripping turns
  // "[[waterline:MARKET]]" into the bare word "MARKET", after which it is
  // indistinguishable from real question text and lands in the <h1>.
  // Data-table rows are content, never a heading. A leading-"|" test is not
  // enough: these papers write rows as "6 | 4 | 2 | 12 | ?" with no outer
  // pipes, so the last row of a "find the missing value" table ends in "?" and
  // would win the "line that is asked" rule. splitTableBlocks is the same
  // detector the renderers use, so a line is skipped here exactly when it is
  // drawn as a table row there. Must match questionHeading.ts.
  const tableLines = new Set<string>()
  for (const seg of splitTableBlocks(question)) {
    if (seg.kind === 'table') for (const row of seg.rows) tableLines.add(row.join(' | ').trim())
  }
  const lines = question
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('|') && !FIGURE_ONLY.test(l)
      && !tableLines.has(l.split('|').map((c) => c.trim()).join(' | ')))
    .map((l) => stripQuestionNumberPrefix(stripMarkdown(l)).trim())
    .filter(Boolean)
  if (!lines.length) return stripMarkdown(question)
  if (lines.length <= 2) return lines.join(' ')
  const asked = [...lines].reverse().find((l) => l.endsWith('?'))
  if (asked) return asked
  const assertion = lines.find((l) => /^Assertion\s*\(A\)\s*:/i.test(l))
  if (assertion) return assertion.replace(/^Assertion\s*\(A\)\s*:\s*/i, '')
  const stem = [...lines]
    .reverse()
    .find((l) => l.endsWith(':') && !RUBRIC_LINE.test(l) && l.split(/\s+/).length >= STEM_MIN_WORDS)
  if (stem) return stem
  return lines[0]
}

function htmlText(s: string | number | undefined | null): string {
  return esc(stripMarkdown(String(s ?? '')))
}

const FLIP_CLASS: Record<string, string> = {
  water: 'mv-water-image', mirror: 'mv-mirror-image', rotate: 'mv-rotate-image',
  waterline: 'mv-waterline',
}
const FLIP_ARIA: Record<string, string> = {
  water: 'shown as a water image (flipped top to bottom)',
  mirror: 'shown as a mirror image (flipped left to right)',
  rotate: 'shown rotated by 180 degrees',
  waterline: 'printed above a water surface line',
}

// Options carrying a flip token must keep it as a transform, not be flattened.
// stripMarkdown would render all four MARKET options as the identical word
// "MARKET", leaving a crawler four indistinguishable choices.
function optionHtml(s: string): string {
  const src = String(s ?? '')
  if (!src.includes('[[')) return htmlText(src)
  // Figure tokens first: a crawler that renders CSS sees the same drawing a
  // reader does, and the <title> inside gives non-rendering consumers a real
  // description instead of nothing.
  if (src.includes('[[fig:')) {
    return src.replace(/\[\[fig:([^\]\n]+)\]\]/g, (whole, key: string) => figureSvg(key) ?? whole)
      .split(/(<svg[\s\S]*?<\/svg>)/)
      .map((part) => (part.startsWith('<svg') ? part : htmlText(part)))
      .join('')
  }
  const re = /\[\[(waterline|water|mirror|rotate):([^\]\n]+)\]\]/g
  let out = '', last = 0, m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    out += esc(src.slice(last, m.index))
    out += `<span class="${FLIP_CLASS[m[1]]}" role="img" aria-label="${esc(m[2])}, ${FLIP_ARIA[m[1]]}">${esc(m[2])}</span>`
    last = re.lastIndex
  }
  return out + esc(src.slice(last))
}

function tableHtml(rows: string[][]): string {
  const [head, ...body] = rows
  const th = head.map((c) => `<th scope="col">${esc(c)}</th>`).join('')
  const tr = body
    .map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('')
  return `<div class="mv-table-wrap"><table class="mv-table">`
    + `<thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`
}

const SSR_PAIR_MARKER_RE = /^(\(?(\d{1,2}|[A-Za-z]|[IVXivx]{1,4})[.)])\s+([\s\S]+)$/
const SSR_PAIR_ROW_RE = /^(?:\(?(\d{1,2}|[A-Za-z]|[IVXivx]{1,4})[.)])\s+(.+?)\s+—\s+(.+)$/
const SSR_PAIR_EMPTY_LEFT_RE = /^—\s+((?:\(?(\d{1,2}|[A-Za-z]|[IVXivx]{1,4})[.)])\s+.+)$/
const SSR_ITEM_RE = /^(\(?(\d{1,2}|[A-H]|[IVX]{1,4}|[ivx]{1,4})[.)])\s+(.+)$/

function splitSsrEmDash(line: string): string[] {
  const emptyLeft = line.match(SSR_PAIR_EMPTY_LEFT_RE)
  if (emptyLeft) return ['', emptyLeft[1].trim()]
  return line.split(/\s+—\s+/).map((c) => c.trim())
}

function isSsrPairRow(line: string): boolean {
  return SSR_PAIR_EMPTY_LEFT_RE.test(line) || (line.includes(' — ') && SSR_PAIR_ROW_RE.test(line))
}

function isSsrPairHeader(line: string, expectedCols: number): boolean {
  if (!line.includes(' — ') || SSR_PAIR_ROW_RE.test(line)) return false
  const cols = splitSsrEmDash(line)
  return cols.length === expectedCols && cols.every((c) => c.length >= 1 && c.length <= 45)
}

function pairTableHtml(headers: string[], rows: string[][]): string {
  const thead = headers.length
    ? `<thead><tr>${headers.map((h) => `<th scope="col">${optionHtml(h)}</th>`).join('')}</tr></thead>`
    : ''
  const tbody = rows
    .map((row) => `<tr>${row.map((c) => `<td>${optionHtml(c)}</td>`).join('')}</tr>`)
    .join('')
  return `<div class="qr-pair-table-wrap"><table class="qr-pair-table">${thead}<tbody>${tbody}</tbody></table></div>`
}

function paragraph(s: string | undefined | null, asH1 = false): string {
  // optionHtml, despite the name, is the shared "escape but keep flip tokens as
  // spans" renderer — the question stem needs it too, or the given figure in a
  // water-image question flattens to a bare word for crawlers.
  //
  // Pipe-delimited tables and em-dash pair/match tables are emitted as real
  // <table> markup, and consecutive numbered/Roman items are emitted as <ul>,
  // matching QuestionRenderer on the client.
  let h1Used = false
  return splitTableBlocks(String(s ?? ''))
    .map((seg) => {
      if (seg.kind === 'table') return tableHtml(seg.rows)
      const rawLines = seg.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const out: string[] = []
      for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i]

        // Em-dash Match / Pair table with an explicit header line
        if (i + 2 < rawLines.length && isSsrPairRow(rawLines[i + 1])) {
          const expectedCols = splitSsrEmDash(rawLines[i + 1]).length
          if (
            isSsrPairHeader(line, expectedCols) &&
            isSsrPairRow(rawLines[i + 2]) &&
            splitSsrEmDash(rawLines[i + 2]).length === expectedCols
          ) {
            const headers = splitSsrEmDash(line).map((h) => h.replace(/^\*\*|\*\*$/g, '').trim())
            const rows: string[][] = []
            let j = i + 1
            while (j < rawLines.length && isSsrPairRow(rawLines[j]) && splitSsrEmDash(rawLines[j]).length === expectedCols) {
              rows.push(splitSsrEmDash(rawLines[j]))
              j++
            }
            out.push(pairTableHtml(headers, rows))
            i = j - 1
            continue
          }
        }

        // Em-dash Match / Pair table without an explicit header line
        if (isSsrPairRow(line) && i + 1 < rawLines.length && isSsrPairRow(rawLines[i + 1])) {
          const expectedCols = splitSsrEmDash(line).length
          if (splitSsrEmDash(rawLines[i + 1]).length === expectedCols) {
            const rows: string[][] = []
            let j = i
            while (j < rawLines.length && isSsrPairRow(rawLines[j]) && splitSsrEmDash(rawLines[j]).length === expectedCols) {
              rows.push(splitSsrEmDash(rawLines[j]))
              j++
            }
            let headers: string[] = []
            if (expectedCols === 2 && rows.every((r) => SSR_PAIR_MARKER_RE.test(r[1]))) {
              const labelMatch = rawLines[0]?.match(/List[- ]?I\s*\(([^)]+)\).*?List[- ]?II\s*\(([^)]+)\)/i)
              headers = labelMatch ? [`List I (${labelMatch[1]})`, `List II (${labelMatch[2]})`] : ['List I', 'List II']
            }
            out.push(pairTableHtml(headers, rows))
            i = j - 1
            continue
          }
        }

        // Consecutive numbered/Roman list items
        if (SSR_ITEM_RE.test(line)) {
          const items: Array<{ marker: string; body: string }> = []
          let j = i
          for (; j < rawLines.length; j++) {
            const m = rawLines[j].match(SSR_ITEM_RE)
            if (!m) break
            items.push({ marker: m[1], body: m[3] })
          }
          if (items.length >= 2) {
            out.push(
              `<ul class="qr-items">${items
                .map((it) => `<li class="qr-item"><span class="qr-item-marker">${esc(it.marker)}</span> <span class="qr-item-body">${optionHtml(it.body)}</span></li>`)
                .join('')}</ul>`,
            )
            i = j - 1
            continue
          }
        }

        const clean = optionHtml(line)
        if (!clean.trim()) continue
        if (asH1 && !h1Used) {
          h1Used = true
          out.push(`<h1 class="qpage-card-h1">${clean}</h1>`)
        } else {
          out.push(`<p>${clean}</p>`)
        }
      }
      return out.join('')
    })
    .join('')
}

// inlineFmt escapes text then applies **bold**, matching how the React app
// (MathText) renders it, so explanations look identical to users and to Google.
function inlineFmt(s: string): string {
  return esc(String(s))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    // Mirrors MathText's 'flip' token so a crawler sees the same markup a
    // reader does — real text under a transform, not an image.
    .replace(/\[\[water:([^\]\n]+)\]\]/g,
      '<span class="mv-water-image" role="img" aria-label="$1, shown as a water image (flipped top to bottom)">$1</span>')
    .replace(/\[\[mirror:([^\]\n]+)\]\]/g,
      '<span class="mv-mirror-image" role="img" aria-label="$1, shown as a mirror image (flipped left to right)">$1</span>')
    .replace(/\[\[rotate:([^\]\n]+)\]\]/g,
      '<span class="mv-rotate-image" role="img" aria-label="$1, shown rotated by 180 degrees">$1</span>')
}

// richText renders explanation content with a light structure — headings,
// bullet points and nested points — mirroring the app's ExplanationText so bots
// see the same "Detailed Solution" layout users do. Plain text with no markers
// still renders as paragraphs (backward compatible).
//   ## Heading   → <h4>   ·   - item → <li>   ·   (indent) - item → nested <li>
function richText(s: string | undefined | null): string {
  if (!s) return ''
  const lines = removeRedundantAnswerLead(s).replace(/\r/g, '').split('\n')
  const out: string[] = []
  let items: { text: string; sub: string[] }[] | null = null
  const flush = () => {
    if (items && items.length) {
      out.push('<ul>' + items.map(it =>
        `<li>${inlineFmt(it.text)}${it.sub.length ? '<ul>' + it.sub.map(x => `<li>${inlineFmt(x)}</li>`).join('') + '</ul>' : ''}</li>`,
      ).join('') + '</ul>')
    }
    items = null
  }
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
  const isRow = (l: string) => l.trim().startsWith('|') && l.includes('|', 1)
  const isSep = (l: string) => /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(l) && l.includes('-')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s+$/, '')
    if (!line.trim()) { flush(); continue }
    const heading = line.match(/^\s*#{2,3}\s+(.*)$/)
    if (heading) { flush(); out.push(`<h4>${inlineFmt(heading[1].trim())}</h4>`); continue }
    // Pipe table: header + separator + body rows
    if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      flush()
      const head = cells(line)
      const body: string[][] = []
      i += 2
      while (i < lines.length && isRow(lines[i])) { body.push(cells(lines[i])); i++ }
      i--
      out.push('<div class="expl-table-wrap"><table class="expl-table"><thead><tr>' +
        head.map(h => `<th>${inlineFmt(h)}</th>`).join('') + '</tr></thead><tbody>' +
        body.map(r => '<tr>' + r.map(c => `<td>${inlineFmt(c)}</td>`).join('') + '</tr>').join('') +
        '</tbody></table></div>')
      continue
    }
    const nested = line.match(/^(?:\s{2,}|\t+)[-*•]\s+(.*)$/)
    if (nested && items && items.length) { items[items.length - 1].sub.push(nested[1].trim()); continue }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/)
    if (bullet) { if (!items) items = []; items.push({ text: bullet[1].trim(), sub: [] }); continue }
    flush()
    out.push(`<p>${inlineFmt(line.trim())}</p>`)
  }
  flush()
  return out.join('')
}

// Only 67% of questions carry a curated tag, so for the rest the topic has to
// come out of the text. It is never the trailing stem — it is the opening line
// ("Consider the following statements regarding the Blue Flag Certification:")
// or, when that is bare boilerplate ("Consider the following statements:"),
// the first numbered statement. Strip the lead-in and keep the noun phrase.
const TOPIC_LEAD_IN =
  /^(?:(?:consider|read|study|examine|select|choose|identify)\s+the\s+(?:following|correct|incorrect)(?:\s+(?:statements?|pairs?|items?|options?))?(?:\s+(?:regarding|about|concerning|on|related to|with reference to))?(?:\s+the)?|with reference to(?:\s+the)?|in the context of(?:\s+the)?)\s*/i

function topicFromQuestion(lines: string[]): string {
  for (const raw of lines) {
    if (/\babove\b/i.test(raw)) continue // the boilerplate stem, never the topic
    let t = raw.replace(/^[IVXivx]+[.)]\s*/, '') // "I." / "II)" statement markers
    // "With reference to X, consider the following statements" -> drop the
    // trailing clause. Guarded: without this check the same pattern also eats
    // lines that OPEN with it, throwing away "...regarding the Blue Flag
    // Certification" — the one phrase worth putting in the title.
    if (!/^consider\s+the\s+following/i.test(t)) {
      t = t.replace(/,?\s*consider the following.*$/i, '')
    }
    t = t.replace(TOPIC_LEAD_IN, '').replace(/[:?.;,\s]+$/, '').trim()
    if (t.length < 12) continue
    // A whole statement is too long for a title; keep the subject of the
    // sentence ("The Montreux Record is maintained under..." -> "The Montreux
    // Record") so the keyword survives instead of being cut mid-phrase.
    if (t.length > 45) {
      const clause = t.split(/\s+(?:is|are|was|were|has|have|had|which|that)\s+/i)[0]
      if (clause.length >= 12) t = clause
    }
    if (t.length > 45) t = t.split(',')[0]
    return t.replace(/[:?.;,\s]+$/, '').trim()
  }
  return ''
}

// questionTitle builds a compact, keyword-first title for a question page.
// It deliberately omits the " | Ministry of Papers" suffix: 21 chars of brand
// crowd out the topic keywords that win long-tail queries, and the exam+subject
// already identify the page. Capped at 65 chars so Google shows it in full.
function questionTitle(examLabel: string, year: string, subject: string, _no: string | number, topic: string): string {
  const CAP = 65
  const tail = ' - Solved Answer'
  // With a topic present the subject is redundant and only eats budget the
  // keyword needs; question number is omitted so standalone question pages
  // read as individual topic questions rather than paper-numbered items.
  const base = `${examLabel}${year ? ' ' + year : ''}${topic ? '' : subject ? ' ' + subject : ''}`
  if (!topic) return `${base}${tail}`.slice(0, CAP)

  const full = `${base}: ${topic}${tail}`
  if (full.length <= CAP) return full

  // Trim the topic on a word boundary so the tail ("- Solved Answer") survives.
  const room = CAP - base.length - 2 - tail.length
  if (room < 8) return `${base}${tail}`.slice(0, CAP)
  let t = topic.slice(0, room)
  const lastSpace = t.lastIndexOf(' ')
  if (lastSpace > 8) t = t.slice(0, lastSpace)
  t = t.replace(/[,;:\-\s]+$/, '')
  return t ? `${base}: ${t}${tail}` : `${base}${tail}`
}

// Statement-list and passage items end with boilerplate that refers back to
// content the title cannot show ("Which of the statements given above is/are
// correct?"). Using that line as the <title> gave 242 question pages a title
// they shared with at least one other page — 48 of them the exact same
// sentence, and 21 titled only "Passage:" — so Google had nothing to tell them
// apart. When the trailing line is one of these, fall back to the keyword-first
// questionTitle() built from exam + year + subject + curated topic tag.
function isGenericStem(line: string, multiline: boolean): boolean {
  const t = line.replace(/\s+/g, ' ').trim()
  if (!t) return true
  // "above" always points at statements/pairs that live outside the title.
  if (/\babove\b/i.test(t)) return true
  if (/\bpassage\b/i.test(t)) return true
  if (/^(passage|match list|directions?)\b/i.test(t)) return true
  // Instruction-style stems shared verbatim across whole English/reasoning/GS
  // sections ("Select the letter-cluster…", "Consider the following statements…").
  if (/^(select|choose|identify|pick|consider|read|study|examine|match)\b/i.test(t)) return true
  if (/^(with reference to|in the context of)\b/i.test(t)) return true
  if (/^in the (passage|sentence|following)\b/i.test(t)) return true
  if (/^a sentence is provided\b/i.test(t)) return true
  // "Which of the following statements/pairs/conclusions is/are correct?" —
  // the same closing question on hundreds of statement-list items.
  if (/^(which|how many)\b.*\b(statements?|pairs?|assumptions?|conclusions?)\b/i.test(t)) return true
  // On a multi-line item the substance sits in the lines that were dropped, so
  // a short trailing line cannot identify the page on its own.
  return multiline && t.length < 45
}

// A statement-list item ("Select the correct statements about X. I. … II. … III. …")
// has no line ending in "?", so the heading rule falls back to the opening stem.
// That stem is an instruction, and dozens of papers share its shape, so the <h1>
// says almost nothing and reads as a near-duplicate of every other such page.
// isGenericStem already diverts the <title> to a keyword-built one; the <h1> had
// no equivalent guard.
//
// Fix: when the chosen heading is generic AND the question carries further
// content lines, append the first of those lines. The result names the actual
// subject matter ("… 2025. Indore secured first rank …") while staying a single
// line. Nothing is invented — the appended text is the question's own next line.
//
// URLs are untouched: keywordify() reads the stored question text, not the
// heading, so no canonical URL changes and nothing already indexed is orphaned.
// questionHeading.ts keeps a mirror of this; the two must stay in step.
const HEADING_JOIN_CAP = 150

const BARE_LEAD_RE =
  /^(?:consider|read|study|examine|match)\s+the\s+following(?:\s+(?:statements?|pairs?|items?|lists?|initiatives?|functionaries|locations?|monuments?|personalities|technologies|options?|events?))?\s*:?$/i

function fitHeadingCap(s: string, cap = HEADING_JOIN_CAP): string {
  if (s.length <= cap) return s
  const cut = s.slice(0, cap - 1)
  const sp = cut.lastIndexOf(' ')
  return (sp > 60 ? cut.slice(0, sp) : cut).replace(/[,;:\-\s]+$/, '') + '…'
}

/**
 * Rescue a heading that identifies nothing.
 *
 * Two distinct cases produce one, and both must be caught:
 *  - the "line that is asked" wins but is shared boilerplate — 80 pages all
 *    titled "Which of the statements given above is/are correct?";
 *  - no rule fires and the opening instruction wins — "Select the correct
 *    statements about …".
 *
 * Repair order: fall back to the opening line, and if that is generic too,
 * append the question's first real content line. The appended text is the
 * question's own next line, so nothing is invented.
 */
function expandGenericHeading(question: string, heading: string): string {
  const lines = question
    .split('\n')
    .map((l) => stripMarkdown(l).trim())
    .filter(Boolean)
  if (lines.length <= 2) return heading
  if (!isGenericStem(heading, true)) return heading

  // The asked line was boilerplate; the opening line may carry the topic.
  const base = lines[0]
  if (!isGenericStem(base, true)) return fitHeadingCap(base)

  const next = lines.find((l) => l !== base && l !== heading
    && l.length >= 12 && !isGenericStem(l, true))
  if (!next) return heading
  const cleanNext = next.replace(/^(?:\(?(\d{1,2}|[A-Za-z]|[IVXivx]{1,4})[.)])\s+/, '')
  if (BARE_LEAD_RE.test(base.trim())) {
    return fitHeadingCap(cleanNext)
  }
  const joined = `${base.replace(/[\s;,]+$/, '')} ${cleanNext}`
  return fitHeadingCap(joined)
}

// Google renders roughly 60 characters and appends the site name itself, so the
// old " | Ministry of Papers" suffix spent 21 of those on something Search shows
// anyway — it pushed the keywords that win the query out of the visible part.
// Competitors do the same (Testbook ships "SSC CGL 2026 Exam Date, 12256
// vacancies, Eligibility and Selection Process" with no brand at all).
function titleFit(core: string): string {
  const CAP = 60
  if (core.length <= CAP) return core
  const cut = core.slice(0, CAP - 1)
  const lastSpace = cut.lastIndexOf(' ')
  return (lastSpace > 30 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\-\s]+$/, '') + '…'
}

function h1Text(title: string): string {
  return title.replace(/ \| Ministry of Papers$/, '')
}

function safeJson(obj: unknown): string {
  return JSON.stringify(obj).replace(/<\/script>/gi, '<\\/script>')
}

/** One breadcrumb step. The same array feeds the JSON-LD and the visible nav. */
type Crumb = { name: string; item: string }

/**
 * Google requires structured data to represent content that is actually visible
 * on the page — the same rule that made a FAQPage without a visible FAQ a
 * violation. Build the trail ONCE and pass it to both breadcrumbJsonLd() and
 * renderPageShell(), so the markup can never claim a trail the page doesn't show.
 */
function breadcrumbJsonLd(crumbs: Crumb[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: c.item,
    })),
  }
}

function renderBreadcrumb(crumbs: Crumb[]): string {
  if (crumbs.length === 0) return ''
  const last = crumbs.length - 1
  const items = crumbs
    .map((c, i) =>
      i === last
        ? `<span aria-current="page">${htmlText(c.name)}</span>`
        : `<a href="${esc(c.item)}">${htmlText(c.name)}</a>`,
    )
    .join(' <span aria-hidden="true">&rsaquo;</span> ')
  return `<nav class="seo-breadcrumb" aria-label="Breadcrumb">${items}</nav>`
}

function renderPageShell(title: string, children: string, crumbs: Crumb[] = []): string {
  return `<article class="seo-rendered">
    ${renderBreadcrumb(crumbs)}
    <h1>${htmlText(title)}</h1>
    ${children}
  </article>`
}

function renderQuestionContent(q: QuestionData, crumbs: Crumb[] = [], related: RelatedQuestionData[] = []): string {
  const isDeleted = String(q.answerKey).toLowerCase() === 'deleted'
  const isPending = String(q.answerKey).toLowerCase() === 'pending'
  const optionItems = (q.options ?? [])
    .map(opt => {
      const correct = !isDeleted && !isPending && String(opt.key).toUpperCase() === String(q.answerKey).toUpperCase()
      return `<li${correct ? ' class="correct"' : ''}><strong>${htmlText(opt.key)}.</strong> ${optionHtml(opt.text)}${correct ? ' <strong>(Correct answer)</strong>' : ''}</li>`
    })
    .join('')
  const tags = (q.tags ?? [])
    .filter(Boolean)
    .slice(0, 8)
    .map(tag => `<span>${htmlText(tag)}</span>`)
    .join(' ')
  const examTag = formatQuestionExamTag(q)
  const examTagLink = q.paperSlug
    ? `<a class="qpage-exam-tag" href="${paperPath(q.paperSlug)}">${htmlText(examTag)}</a>`
    : `<a class="qpage-exam-tag" href="/exam/${encodeURIComponent(q.examSlug)}">${htmlText(examTag)}</a>`
  const paperLink = q.paperSlug
    ? `<p><a href="${paperPath(q.paperSlug)}">View the full solved paper: ${htmlText(q.paper)}</a></p>`
    : ''
  const images = (q.images ?? [])
    .map((src, i) => `<img src="${esc(src)}" alt="${htmlText(q.examName)} ${htmlText(q.year)} ${htmlText(q.subject || 'question')} figure ${i + 1}" loading="lazy" />`)
    .join('')

  // Hindi rendering (P0 #3) — index the bilingual content on the same page.
  const hi = q.translations?.hi
  const hiPassage = cleanPassageText(hi?.passage)
  const hiOptions = (hi?.options ?? [])
    .map((t, i) => `<li><strong>${String.fromCharCode(65 + i)}.</strong> ${htmlText(t)}</li>`)
    .join('')
  const hindiSection = hi?.question
    ? `<section lang="hi">
      <h2>प्रश्न (हिन्दी में)</h2>
      ${hiPassage ? paragraph(hiPassage) : ''}
      ${paragraph(hi.question)}
      ${hiOptions ? `<ol type="A">${hiOptions}</ol>` : ''}
    </section>`
    : ''

  const solution = richText(q.explanation)
  const cleanedPassage = cleanPassageText(q.passage)

  // Real anchors, rendered server-side. This is the whole point of the block:
  // question pages linked only up to their exam and paper, so ~3,000 of them
  // sat at the edge of the link graph with nothing pointing sideways.
  const relatedSection = related.length
    ? `<nav aria-label="Related questions"><h2>Related questions</h2><ul>${related
        .map((r) => {
          const label = expandGenericHeading(r.question, substantiveQuestionLine(r.question)) || r.question
          const meta = [r.subject, r.examName && `${r.examName}${r.year ? ' ' + r.year : ''}`]
            .filter(Boolean).join(' · ')
          return `<li><a href="${questionPath(r.urlCode, r.question)}">${htmlText(label).slice(0, 160)}</a>${
            meta ? ` — ${htmlText(meta)}` : ''
          }</li>`
        })
        .join('')}</ul></nav>`
    : ''

  return `<article class="seo-rendered">
    ${renderBreadcrumb(crumbs)}
    <header class="qpage-card-header">
      <p>${q.subject ? `<span class="pyq-q-subject">${htmlText(q.subject)}</span> · ` : ''}${examTagLink} · <small>Last updated: <time datetime="2026-11-16">16 November 2026</time></small></p>
      ${paperLink}
    </header>
    ${images ? `<figure>${images}</figure>` : ''}
    ${cleanedPassage ? `<section><h2>Passage</h2>${paragraph(cleanedPassage)}</section>` : ''}
    <section>
      ${paragraph(stripQuestionNumberPrefix(q.question), true)}
      ${optionItems ? `<ol type="A">${optionItems}</ol>` : ''}
    </section>
    ${isDeleted
      ? `<section><p>This question was dropped from the final answer key, so it has no correct option — marks were awarded to all candidates.</p></section>`
      : isPending
      ? `<section><h2>Correct Answer</h2><p>Official answer key awaited — solution will be updated.</p></section>`
      : `<section><h2>Correct Answer</h2><p><strong>Option ${htmlText(q.answerKey)}${q.answer ? ` — ${htmlText(q.answer)}` : ''}</strong></p></section>`}
    ${solution ? `<section><h2>Detailed Solution &amp; Explanation</h2>${solution}</section>` : ''}
    ${hindiSection}
    ${tags ? `<p><strong>Topics covered:</strong> ${tags}</p>` : ''}
    ${relatedSection}
  </article>`
}

function renderPaperContent(p: PaperData, questions: QuestionData[], crumbs: Crumb[] = []): string {
  const override = paperSeoOverride(p.slug)
  const subjectText = (p.subjects ?? []).filter(Boolean).join(', ')

  // Group questions into an H2 section per subject (P1 #5)
  const bySubject = new Map<string, QuestionData[]>()
  for (const q of questions) {
    const s = (q.subject && q.subject.trim()) || 'General'
    if (!bySubject.has(s)) bySubject.set(s, [])
    bySubject.get(s)!.push(q)
  }

  const questionLi = (q: QuestionData) => {
    const opts = (q.options ?? [])
      .map((o) => `(${htmlText(o.key)}) ${htmlText(o.text)}`)
      .join(' · ')
    return `<li>
      <a href="${questionPath(q.urlCode ?? q.slug, q.question)}">Q${htmlText(q.questionNo)}: ${htmlText(q.question).slice(0, 320)}</a>
      ${opts ? `<br /><small><strong>Options:</strong> ${opts}</small>` : ''}
      <br /><small><strong>Correct Answer:</strong> Option ${htmlText(q.answerKey)}${q.answer ? ` — ${htmlText(q.answer)}` : ''}</small>
      ${q.explanation ? `<br /><small><strong>Explanation:</strong> ${htmlText(removeRedundantAnswerLead(q.explanation)).slice(0, 600)}</small>` : ''}
    </li>`
  }
  const sections = [...bySubject.entries()]
    .map(([subject, qs]) => `<section><h2>${htmlText(subject)} — Solved Questions (${qs.length})</h2><ol>${qs.map(questionLi).join('')}</ol></section>`)
    .join('')

  const source = p.sourceUrl
    ? `<p><strong>Official source:</strong> <a href="${esc(p.sourceUrl)}" rel="nofollow noopener" target="_blank">official question paper &amp; answer key (PDF)</a></p>`
    : ''

  // Rendered visibly because the page also emits FAQPage structured data, and
  // Google requires that data to match content the user can actually see.
  const faqs = buildPaperFaqs({ ...p, attemptable: questions.length > 0 })
  const faqSection = faqs.length
    ? `<section><h2>Frequently Asked Questions</h2><dl>${faqs
        .map(f => `<dt><strong>${htmlText(f.q)}</strong></dt><dd>${htmlText(f.a)}</dd>`)
        .join('')}</dl></section>`
    : ''

  return renderPageShell(override?.h1 ?? `${p.title} — Solved PYQ with Answer Key`, `
    <p><small>Last updated: <time datetime="2026-11-17">17 November 2026</time></small></p>
    ${override ? paragraph(override.review) : paragraph(p.description)}
    <p><a href="/exam/${encodeURIComponent(p.examSlug)}">${htmlText(p.examName)}</a>${p.year ? ` — ${htmlText(p.year)}` : ''}${p.shift ? ` — ${htmlText(p.shift)}` : ''} · ${p.questions ?? questions.length} solved questions${subjectText ? ` · Subjects: ${htmlText(subjectText)}` : ''}${(p.negativeMarking ?? 0) > 0 ? ` · Negative marking: ${p.negativeMarking}` : ''}</p>
    ${source}
    ${sections}
    ${faqSection}
  `, crumbs)
}

function renderExamContent(e: ExamData, papers: PaperData[], mocks: MockData[], subExams: ExamData[] = [], crumbs: Crumb[] = []): string {
  // Sub-exam links so a board renders as a real hub for bots — matching the
  // "Exams under this board" section the React page shows humans. Without these,
  // Google saw a board (e.g. JKSSB, 8 sub-exams) as a flat paper list and passed
  // no internal link equity down to the sub-exam pages that should actually rank.
  const subExamLinks = subExams
    .map(x => `<li><a href="/exam/${encodeURIComponent(x.slug)}">${htmlText(x.name)}</a> <small>${x.papers ?? 0} papers${x.mocks ? ` - ${x.mocks} mocks` : ''}</small></li>`)
    .join('')
  const paperRows = papers
    .slice(0, 150)
    .map(p => {
      const override = paperSeoOverride(p.slug)
      const displayTitle = override?.h1 ?? p.title
      const heldOn = p.heldOn ?? ''
      const shift = p.shift ?? ''
      const subjText = (p.subjects ?? []).slice(0, 6).join(', ')
      return `<tr>
        <td><strong>${htmlText(p.year || '—')}</strong></td>
        <td><h3><a href="${paperPath(p.slug)}">${htmlText(displayTitle)}</a></h3>${subjText ? `<br /><small>Subjects: ${htmlText(subjText)}</small>` : ''}</td>
        <td>${htmlText([shift, heldOn].filter(Boolean).join(' · ') || 'Official Shift')}</td>
        <td>${p.questions ?? 0} Solved Qs</td>
      </tr>`
    })
    .join('')
  const mockLinks = mocks
    // Empty series are still not linked for crawlers: the mock hub is noindex
    // and an unpublished series has nothing to attempt, so a link here would be
    // a dead end. The app lists them (marked "Not published") because a visitor
    // benefits from seeing what is planned; a crawler does not.
    .filter(m => (m.questions ?? 0) > 0)
    .slice(0, 20)
    .map(m => `<li><a href="/mock-test/${encodeURIComponent(m.slug)}">${htmlText(m.title)}</a> <small>${htmlText(m.difficulty)} - ${m.questions} questions</small></li>`)
    .join('')
  const subjects = (e.subjects ?? []).filter(Boolean).join(', ')
  // Guide & blog cross-links — hands crawlers off to the editorial reference
  // and relevant blog articles for this exam, building strong internal link equity.
  const guideHref = guidePathForExam(e.slug)
  const resourceItems: string[] = []
  if (guideHref) {
    resourceItems.push(`<li><a href="${guideHref}">${htmlText(e.shortName)} exam guide — syllabus, pattern &amp; weightage analysis</a></li>`)
  }
  if (/^(?:jkssb|jkpsi|jkcce|kashmir-university)/i.test(e.slug)) {
    resourceItems.push(`<li><a href="/blog/jkssb-most-repeated-synonyms-antonyms">JKSSB Most Repeated Synonyms, Antonyms &amp; Idioms (PYQ List)</a></li>`)
  } else if (/^ssc/i.test(e.slug)) {
    resourceItems.push(`<li><a href="/blog/ssc-cgl-most-repeated-synonyms-antonyms">SSC CGL Most Repeated Synonyms, Antonyms &amp; Idioms (PYQ List)</a></li>`)
  }
  resourceItems.push(`<li><a href="/blog/indian-rivers-and-tributaries">Indian Rivers and Their Tributaries — Complete PYQ Study Guide</a></li>`)
  resourceItems.push(`<li><a href="/study-material">Interactive Study Material (Constitution, History Timeline &amp; Ramsar Wetlands)</a></li>`)
  const resourceLinks = resourceItems.join('')
  const faqs = getExamFaqs({ ...e, papers: e.papers ?? papers.length })
  const faqSection = faqs.length > 0
    ? `<section><h2>Frequently Asked Questions — ${htmlText(e.shortName)} PYQ</h2><dl>${faqs.map(f => `<dt><strong>${htmlText(f.q)}</strong></dt><dd>${htmlText(f.a)}</dd>`).join('')}</dl></section>`
    : ''
  const heading = `${e.name} — Previous Year Question Papers (PYQ)`
  return renderPageShell(heading, `
    <p><small>Last updated: <time datetime="2026-11-16">16 November 2026</time></small></p>
    ${paragraph(e.description)}
    <p><strong>${e.papers ?? papers.length} Solved Official Papers</strong> · <strong>${e.totalQuestions ?? 0} Solved MCQs with Answer Keys &amp; Explanations</strong>${(e.mocks ?? mocks.length) > 0 ? ` · <strong>${e.mocks ?? mocks.length} Mock Tests</strong>` : ''}</p>
    ${subjects ? `<p><strong>Syllabus Subjects Covered:</strong> ${htmlText(subjects)}</p>` : ''}
    ${resourceLinks ? `<section><h2>${htmlText(e.shortName)} Syllabus &amp; Exam Guide</h2><ul>${resourceLinks}</ul></section>` : ''}
    ${subExamLinks ? `<section><h2>Exams under ${htmlText(e.shortName)}</h2><ul>${subExamLinks}</ul></section>` : ''}
    ${paperRows ? `<section><h2>${htmlText(e.shortName)} Previous Year Question Papers (Year-Wise Solved PYQ List)</h2><div class="pg-table-wrap"><table class="pg-table"><thead><tr><th>Year</th><th>Question Paper &amp; Answer Key</th><th>Shift / Exam Date</th><th>Questions</th></tr></thead><tbody>${paperRows}</tbody></table></div></section>` : ''}
    ${mockLinks ? `<section><h2>${htmlText(e.shortName)} Free Mock Tests</h2><ul>${mockLinks}</ul></section>` : ''}
    ${faqSection}
  `, crumbs)
}

function renderGuideContent(slug: string, guide: (typeof postGuides)[string], crumbs: Crumb[] = []): string {
  const facts = (guide.quickFacts ?? [])
    .map(f => `<li><strong>${htmlText(f.label)}:</strong> ${htmlText(f.value)}</li>`)
    .join('')
  const about = guide.about.map(paragraph).join('')
  const papers = guide.papers
    .map(p => `<li><a href="${paperPath(p.slug)}">${htmlText(paperSeoOverride(p.slug)?.h1 ?? p.title)}</a> <small>${htmlText(p.year)} - ${p.questions} questions</small></li>`)
    .join('')
  const syllabus = guide.syllabus
    .map(s => `<section><h3>${htmlText(s.subject)}</h3><p><a href="/exam/${encodeURIComponent(guide.examSlug)}?tab=subjects&amp;subject=${encodeURIComponent(s.subject)}">Practise ${htmlText(s.subject)} solved questions →</a></p><ul>${s.topics.map(t => `<li>${htmlText(t)}</li>`).join('')}</ul></section>`)
    .join('')
  const patternRows = guide.examPattern
    .map(row => `<tr${row.isTotal ? ' class="pg-table-total"' : ''}>
      <td>${htmlText(row.section)}</td>
      <td>${htmlText(row.questions)}</td>
      <td>${htmlText(row.marks)}</td>
      <td>${htmlText(row.note ?? '—')}</td>
    </tr>`)
    .join('')
  const weightedSections = guide.examPattern
    .filter(row => !row.isTotal && typeof row.marks === 'number' && row.marks > 0)
    .map(row => ({ section: row.section, marks: row.marks as number }))
  const totalMarks = weightedSections.reduce((sum, row) => sum + row.marks, 0)
  const weightage = totalMarks > 0
    ? weightedSections
        .map(row => ({ ...row, share: Math.round(row.marks / totalMarks * 100) }))
        .sort((a, b) => b.marks - a.marks)
        .map(row => `<li><strong>${htmlText(row.section)}:</strong> ${row.share}% (${row.marks} of ${totalMarks} listed marks)</li>`)
        .join('')
    : ''
  const topTopics = guide.analysis?.topTopics?.length
    ? `<h3>Where the questions come from</h3><ul>${guide.analysis.topTopics.map(topic =>
        `<li><strong>${htmlText(topic.section)}:</strong> ${htmlText(topic.topics)}</li>`,
      ).join('')}</ul>`
    : ''
  const selectionProcess = guide.selectionProcess.map(step => `<li>${htmlText(step)}</li>`).join('')
  const salaries = guide.salary
    .map(row => `<tr><td>${htmlText(row.post)}</td><td>${htmlText(row.level)}</td><td>${htmlText(row.payScale)}</td></tr>`)
    .join('')
  const tips = guide.preparationTips.map(tip => `<li>${htmlText(tip)}</li>`).join('')
  const eligibility = [
    ['Age limit', guide.eligibility.age],
    ['Education', guide.eligibility.education],
    ['Domicile', guide.eligibility.domicile],
    ...(guide.eligibility.attempts ? [['Attempts', guide.eligibility.attempts]] : []),
  ].map(([label, value]) => `<dt>${htmlText(label)}</dt><dd>${htmlText(value)}</dd>`).join('')
  const sourceNote = guide.patternNotification
    ? `<p>${htmlText(guide.patternNotification)}</p>`
    : `<p>Confirm current dates, eligibility and amendments against the latest notice from the conducting body before applying.</p>`

  const intel = GUIDE_INTELLIGENCE[slug]
  const masterTopicsHtml = intel && intel.masterSections.length > 0
    ? `<section>
        <h2>Subject &amp; Topic-Wise Weightage — Most Repeated Topics</h2>
        <p>All topics asked across ${intel.totalQuestionsAnalyzed} official solved questions (${intel.totalPapersAnalyzed} ${htmlText(guide.shortName)} ${intel.totalPapersAnalyzed === 1 ? 'paper' : 'papers'}), grouped by subject.</p>
        <div class="pg-table-wrap"><table class="pg-table">
          <thead><tr><th>Subject / Section</th><th>Qs</th><th>All Topics Asked (Sorted by Frequency)</th></tr></thead>
          <tbody>${intel.masterSections.map(s => `<tr><td><strong>${htmlText(s.subject)}</strong></td><td>${s.totalQuestions} Qs</td><td>${s.topics.map(tp => `${htmlText(tp.name)} (${tp.count})`).join(' · ')}</td></tr>`).join('')}</tbody>
        </table></div>
      </section>`
    : ''
  const cutoffsHtml = intel && intel.cutoffSets.length > 0
    ? `<section>
        <h2>${htmlText(guide.shortName)} Category-Wise Cutoffs</h2>
        ${intel.cutoffSets.map(cs => `
          <h3>${htmlText(cs.label)}</h3>
          <div class="pg-table-wrap"><table class="pg-table">
            <thead><tr><th>Category</th><th>Cutoff Marks</th><th>Score %</th><th>Shortlisted / Seats</th><th>Remarks</th></tr></thead>
            <tbody>${cs.rows.map(r => `<tr><td><strong>${htmlText(r.category)}</strong></td><td>${htmlText(r.marks)}</td><td>${r.pct}%</td><td>${htmlText(r.safeTarget ?? '—')}</td><td>${htmlText(r.note ?? '—')}</td></tr>`).join('')}</tbody>
          </table></div>
          <p><small>${htmlText(cs.sourceNote)}</small></p>
        `).join('')}
      </section>`
    : ''
  const scoreDistHtml = intel && intel.scoreDistributions?.length > 0
    ? `<section>
        <h2>${htmlText(guide.shortName)} Official Score Distribution Graph</h2>
        ${intel.scoreDistributions.map(sd => `
          <p>${htmlText(sd.label)} — Appeared: ${sd.appeared.toLocaleString('en-IN')} · Top Score: ${htmlText(sd.topScore)} · Mean: ${htmlText(sd.meanScore)} · Median: ${htmlText(sd.medianScore)}</p>
          <div class="pg-table-wrap"><table class="pg-table">
            <thead><tr><th>Marks Bracket</th><th>Candidates</th><th>% of Appeared</th></tr></thead>
            <tbody>${sd.bars.map(b => `<tr><td><strong>${htmlText(b.range)}</strong></td><td>${b.candidates.toLocaleString('en-IN')}</td><td>${b.pct}%</td></tr>`).join('')}</tbody>
          </table></div>
          <p><small>${htmlText(sd.sourceNote)}</small></p>
        `).join('')}
      </section>`
    : ''
  const paperXrayHtml = intel && intel.paperXrays.length > 0
    ? `<section>
        <h2>Year-Wise Paper X-Ray: Subject &amp; Topic-Wise Breakdown</h2>
        ${intel.paperXrays.map(px => `
          <h3><a href="${paperPath(px.paperSlug)}">${htmlText(paperSeoOverride(px.paperSlug)?.h1 ?? px.paperTitle)}</a> (${px.totalQuestions} Qs · ${px.maxMarks} Marks)</h3>
          <div class="pg-table-wrap"><table class="pg-table">
            <thead><tr><th>Subject / Section</th><th>Qs</th><th>Exact Topics Asked</th></tr></thead>
            <tbody>${px.sections.map(sec => `<tr><td><strong>${htmlText(sec.subject)}</strong></td><td>${sec.questionCount} Qs</td><td>${sec.topics.map(tp => `${htmlText(tp.name)} (${tp.count})`).join(' · ')}</td></tr>`).join('')}</tbody>
          </table></div>
        `).join('')}
      </section>`
    : ''

  const hasIntel = Boolean(intel && (intel.masterSections.length > 0 || intel.cutoffSets.length > 0 || intel.scoreDistributions?.length > 0))
  const pageH1 = hasIntel
    ? `${guide.shortName} — Subject & Topic-Wise Weightage, Cutoff & Paper Analysis`
    : guide.title
  const introDesc = hasIntel && intel
    ? `Complete ${guide.shortName} subject-wise weightage, topic-wise question frequency, ${intel.cutoffSets.length > 0 ? 'official category-wise cutoffs, ' : ''}${intel.scoreDistributions?.length ? 'official score distribution, ' : ''}and year-wise PYQ paper analysis across ${intel.totalQuestionsAnalyzed} solved questions.`
    : guide.tagline

  return renderPageShell(pageH1, `
    <p>${htmlText(introDesc)}</p>
    <p><small>Last updated: <time datetime="${esc(guide.lastUpdated)}">${htmlText(guide.lastUpdated)}</time></small></p>
    <p><strong>Conducting body:</strong> ${htmlText(guide.conductingBody)} · <strong>Level:</strong> ${htmlText(guide.examLevel)} · <strong>Mode:</strong> ${htmlText(guide.examMode)}</p>
    <p><a href="/exam/${encodeURIComponent(guide.examSlug)}">Browse ${htmlText(guide.shortName)} PYQ papers</a></p>
    ${masterTopicsHtml}
    ${paperXrayHtml}
    ${scoreDistHtml}
    ${cutoffsHtml}
    ${papers ? `<section><h2>Previous year papers</h2><ul>${papers}</ul></section>` : ''}
    <section><h2>Official source and updates</h2>
      ${sourceNote}
      <p>Check the conducting body’s official website for corrigenda or a newer notification before relying on dates or eligibility details:
        <a href="${esc(guide.officialWebsite)}" rel="noopener noreferrer">${htmlText(guide.conductingBody)}</a>.
      </p>
    </section>
    <section><h2>Related Study Guides &amp; Articles</h2>
      <ul>
        ${/^(?:jkssb|jkpsi|jkcce|kashmir-university)/i.test(guide.examSlug)
          ? '<li><a href="/blog/jkssb-most-repeated-synonyms-antonyms">JKSSB Most Repeated Synonyms &amp; Antonyms (PYQ List)</a></li>'
          : /^ssc/i.test(guide.examSlug)
            ? '<li><a href="/blog/ssc-cgl-most-repeated-synonyms-antonyms">SSC CGL Most Repeated Synonyms &amp; Antonyms (PYQ List)</a></li>'
            : ''}
        <li><a href="/blog/indian-rivers-and-tributaries">Indian Rivers and Their Tributaries — Complete PYQ Study Guide</a></li>
        <li><a href="/constitution-of-india">Constitution of India Explorer (Articles 1–395)</a></li>
        <li><a href="/modern-indian-history-timeline">Modern Indian History Timeline (1757–1947)</a></li>
        <li><a href="/ramsar-wetlands-and-national-parks">Ramsar Wetlands &amp; National Parks of India</a></li>
        <li><a href="/blog">All Study Guides &amp; Blog Articles</a></li>
      </ul>
    </section>
    <section><h2>Frequently asked questions</h2>
      <dl>${buildGuideFaqs(guide).map(f => `<dt><strong>${htmlText(f.q)}</strong></dt><dd>${htmlText(f.a)}</dd>`).join('')}</dl>
    </section>
    <p><a href="/guide/${encodeURIComponent(slug)}">Canonical guide page</a></p>
  `, crumbs)
}

function isDynamicSeoPath(pathname: string): boolean {
  return /^\/exam\/[^/]+$/.test(pathname)
    || /^\/pyq\/[^/]+$/.test(pathname)
    || /^\/question\/[^/]+$/.test(pathname)
    || /^\/mock-test\/[^/]+$/.test(pathname)
    || /^\/guide\/[^/]+$/.test(pathname)
}

// A 404 on a dynamic SEO path is *inferred*: the Worker asks the API and says
// "not found" when the answer doesn't come back. That inference is wrong every
// time the API merely blips — a deploy, a container restart, a query slower
// than API_TIMEOUT_MS — and at `max-age=300` Cloudflare pinned the wrong answer
// at the edge for five minutes, serving 404 for live pages long after the API
// recovered. (Observed in production: flushing the catalog cache while the
// webservice restarted made every /pyq page 404 to crawlers, and it stayed that
// way through repeated requests because the edge had cached it.)
//
// apiFetch already caps *upstream* error caching at 5s for exactly this reason;
// 'inferred' does the same for the response we hand back, so a transient
// failure self-heals on the next crawl instead of outliving the outage. 5s
// rather than no-store still damps a bot hammering bogus URLs during an outage.
//
// 'decided' is for paths that are gone by decision rather than by inference —
// the retired /blog articles — where no API call is involved, nothing can blip,
// and there is no reason to make crawlers re-ask every time.
// 503 is the honest answer when the API did not respond: it tells a crawler the
// page still exists and to come back, and Google will not drop an indexed URL
// for it. A 404 in the same situation is what caused the deindexing.
function serviceUnavailableResponse(): Response {
  return new Response(
    '<!doctype html><title>503 Service Unavailable</title><h1>503 Service Unavailable</h1>',
    {
      status: 503,
      headers: {
        'content-type': 'text/html; charset=UTF-8',
        'retry-after': '120',
        'cache-control': 'no-store',
      },
    },
  )
}

function notFoundResponse(certainty: 'inferred' | 'decided' = 'inferred'): Response {
  return new Response('<!doctype html><title>404 Not Found</title><h1>404 Not Found</h1>', {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=UTF-8',
      'cache-control': certainty === 'decided' ? 'public, max-age=300' : 'public, max-age=5',
    },
  })
}

function goneResponse(): Response {
  return new Response('<!doctype html><title>410 Gone</title><h1>410 Gone</h1>', {
    status: 410,
    headers: {
      'content-type': 'text/html; charset=UTF-8',
      'cache-control': 'public, max-age=3600',
      'x-robots-tag': 'noindex',
    },
  })
}

async function fetchMeta(pathname: string, clientIp?: string): Promise<PageMeta | null> {
  try {
    const examMatch = pathname.match(/^\/exam\/([^/]+)$/)
    if (examMatch) {
      const slug = examMatch[1]
      const [e, papers, mocks, allExams] = await Promise.all([
        apiJson<ExamData>(`${API}/api/v1/exams/${slug}`, 3600, clientIp),
        // Strict for the same reason: an exam hub with no paper list is thin.
        apiJson<PaperData[]>(`${API}/api/v1/exams/${slug}/papers`, 3600, clientIp),
        apiJsonOptional<MockData[]>(`${API}/api/v1/mocks`, 3600, clientIp),
        apiJsonOptional<ExamData[]>(`${API}/api/v1/exams`, 3600, clientIp),
      ])
      if (!e) return null
      const examMocks = (mocks ?? []).filter(m => m.examSlug === slug)
      // Sub-exams for board hubs (rendered as internal links, see renderExamContent).
      const subExams = (allExams ?? []).filter(x => x.boardSlug === slug)
      // Boards can qualify through papers or mocks in their child exams.
      const childHasContent = subExams.some(x => (x.papers ?? 0) > 0 || (x.mocks ?? 0) > 0)
      const examEmpty = papers.length === 0 && examMocks.length === 0 && !childHasContent
      const examCrumbs: Crumb[] = [
        { name: 'Home', item: BASE },
        { name: 'Exams', item: `${BASE}/exams` },
        { name: e.shortName, item: `${BASE}/exam/${slug}` },
      ]
      const isBoard = subExams.length > 0
      const seoTitle = examHubSeoTitle({
        slug,
        isBoard,
        shortName: e.shortName,
        name: e.name,
        papers: e.papers ?? papers.length,
        totalQuestions: e.totalQuestions,
      })
      const seoDescription = examHubSeoDescription({
        slug,
        isBoard,
        shortName: e.shortName,
        name: e.name,
        papers: e.papers ?? papers.length,
        mocks: e.mocks,
        totalQuestions: e.totalQuestions,
        description: e.description,
      })
      const faqs = getExamFaqs({ ...e, papers: e.papers ?? papers.length })
      const collectionSchema = {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: `${e.name} — Previous Year Question Papers (PYQ)`,
        description: seoDescription,
        url: `${BASE}/exam/${slug}`,
        dateModified: '2026-11-16',
        publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
        breadcrumb: breadcrumbJsonLd(examCrumbs),
        ...(papers.length > 0
          ? {
              mainEntity: {
                '@type': 'ItemList',
                numberOfItems: papers.length,
                itemListElement: papers.slice(0, 50).map((p, idx) => ({
                  '@type': 'ListItem',
                  position: idx + 1,
                  name: paperSeoOverride(p.slug)?.h1 ?? p.title,
                  url: `${BASE}${paperPath(p.slug)}`,
                })),
              },
            }
          : {}),
      }
      return {
        title: seoTitle,
        description: seoDescription,
        // A board hub is useful even with one child: it is the canonical entry
        // point for that board and its paper collection. Only empty exams stay
        // out of the index.
        robots: examEmpty ? 'noindex, follow' : undefined,
        contentHtml: renderExamContent(e, papers ?? [], examMocks, subExams, examCrumbs),
        jsonLd: faqs.length > 0
          ? [
              collectionSchema,
              {
                '@context': 'https://schema.org',
                '@type': 'FAQPage',
                mainEntity: faqs.map(f => ({
                  '@type': 'Question',
                  name: f.q,
                  acceptedAnswer: { '@type': 'Answer', text: f.a },
                })),
              },
            ]
          : collectionSchema,
      }
    }

    // /mock-test/<exam> no longer has a page: the test series moved into the
    // exam page's Mock Tests tab, so one exam is no longer split across two
    // URLs. The route stays as a redirect for existing links and bookmarks —
    // and since the old page was noindex, nothing is lost from the index.
    const mockMatch = pathname.match(/^\/mock-test\/([^/]+)$/)
    if (mockMatch) {
      const slug = mockMatch[1]
      let examSlug = slug
      if (!(await apiJson<ExamData>(`${API}/api/v1/exams/${slug}`, 3600, clientIp))) {
        const m = await apiJson<MockData>(`${API}/api/v1/mocks/${slug}`, 3600, clientIp)
        if (!m) return null
        examSlug = m.examSlug
      }
      return { title: '', description: '', redirect: `/exam/${encodeURIComponent(examSlug)}` }
    }

    const paperMatch = pathname.match(/^\/pyq\/([^/]+)$/)
    if (paperMatch) {
      const requestSlug = paperMatch[1]
      const slug = apiPaperSlug(requestSlug)
      const [p, questions] = await Promise.all([
        apiJson<PaperData>(`${API}/api/v1/papers/${slug}`, 3600, clientIp),
        // Strict: the question list IS the paper page. Degrading to an empty
        // page would serve Google a thin duplicate of every other paper and
        // earn a lasting "crawled - currently not indexed"; a 503 costs one
        // retry and no quality judgement. A genuinely empty paper still
        // returns 200 with [], so this only trips on a real failure.
        apiJson<QuestionData[]>(`${API}/api/v1/papers/${slug}/questions`, 3600, clientIp),
      ])
      if (!p) return null
      // Noindex empty or stub papers (< 10 questions) so 1-question stubs never get indexed as thin pages.
      const paperThin = (questions ?? []).length < 10
      const override = paperSeoOverride(p.slug)
      const canonical = `${BASE}${paperPath(p.slug)}`
      const title = override?.title ?? titleFit(`${p.title} PYQ - Solved Questions & Answers`)
      const description = override?.description ?? (p.description || `${p.examName} PYQ - solved previous year question paper with answers and detailed explanations, free on Ministry of Papers.`)
      // Built once, rendered visibly AND declared in JSON-LD.
      const crumbs: Crumb[] = [
        { name: 'Home', item: BASE },
        { name: 'Exams', item: `${BASE}/exams` },
        { name: p.examName, item: `${BASE}/exam/${p.examSlug}` },
        { name: override?.h1 ?? p.title, item: canonical },
      ]
      return {
        title,
        description,
        robots: paperThin ? 'noindex, follow' : undefined,
        contentHtml: renderPaperContent(p, questions ?? [], crumbs),
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'LearningResource',
            name: title.replace(' | Ministry of Papers', ''),
            description,
            url: canonical,
            learningResourceType: 'Previous Year Question Paper',
            educationalUse: 'Practice',
            numberOfQuestions: p.questions ?? questions?.length,
            teaches: (p.subjects ?? []).join(', '),
            datePublished: p.heldOn || `${p.year || '2026'}-01-01`,
            dateModified: '2026-11-16',
            publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
          },
          {
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: title.replace(' | Ministry of Papers', ''),
            description,
            url: canonical,
            datePublished: p.heldOn || `${p.year || '2026'}-01-01`,
            dateModified: '2026-11-16',
            author: { '@type': 'Organization', name: 'Ministry of Papers' },
            publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
          },
          paperFaqJsonLd(buildPaperFaqs({ ...p, attemptable: (questions ?? []).length > 0 })),
          breadcrumbJsonLd(crumbs),
        ],
      }
    }

    const questionMatch = pathname.match(/^\/question\/([^/]+)$/)
    if (questionMatch) {
      // URL is /question/<keywords>--<id>; fetch by the stable id after "--".
      // v=3 intentionally refreshes the Worker cache after the reviewed UPSC
      // explanation cohort was updated.
      const q = await apiJson<QuestionData>(`${API}/api/v1/questions/${questionRealSlug(questionMatch[1])}?v=3`, 86400, clientIp)
      if (!q) return null
      // Canonical keyword URL; 301 any bare/old/mismatched URL to it.
      const canonicalPath = questionPath(q.urlCode ?? q.slug, q.question)
      // Compare DECODED paths. URL.pathname is percent-encoded, so a Devanagari
      // canonical (/question/कठोर-…) never equals the incoming
      // /question/%E0%A4%95%E0%A4%A0… and every Hindi question page 301s to
      // itself forever. Decoding both sides makes the comparison meaningful;
      // assigning the raw path to dest.pathname re-encodes it on the way out.
      let decodedPathname = pathname
      try {
        decodedPathname = decodeURIComponent(pathname)
      } catch {
        // Malformed escape sequence — fall back to the raw path rather than throw.
      }
      if (decodedPathname !== canonicalPath) {
        return { title: '', description: '', redirect: canonicalPath }
      }
      const qUrl = `${BASE}${canonicalPath}`
      // Built once: rendered visibly by renderQuestionContent AND declared in
      // JSON-LD, so the markup cannot claim a trail the page does not show.
      const crumbs: Crumb[] = [
        { name: 'Home', item: BASE },
        { name: q.examName, item: `${BASE}/exam/${q.examSlug}` },
        ...(q.paperSlug
          ? [{ name: q.paper, item: `${BASE}${paperPath(q.paperSlug)}` }]
          : q.subject
            ? [{ name: q.subject, item: `${BASE}/exam/${q.examSlug}?tab=subjects&subject=${encodeURIComponent(q.subject)}` }]
            : []),
      ]
      // questions.exam_name holds the long official name ("UPSC Civil Services
      // Examination"); the exam record has a compact shortName ("UPSC CSE") that
      // leaves room for the topic keywords in the title.
      // Fetched in parallel with the exam record — it is an extra subrequest on
      // every crawl of every question page, so it must not add a serial hop.
      // Cached 6h upstream; a failure just omits the block.
      const [exam, related] = await Promise.all([
        apiJsonOptional<ExamData>(`${API}/api/v1/exams/${q.examSlug}`, 86400, clientIp),
        apiJsonOptional<RelatedQuestionData[]>(
          `${API}/api/v1/questions/${encodeURIComponent(q.urlCode ?? q.slug)}/related`, 21600, clientIp),
      ])
      const examLabel = exam?.shortName || q.examName
      const answerText = [
        // stripMarkdown, not the raw value: an answer stored as a flip token
        // ("[[water:MARKET]]") must reach structured data as readable prose
        // ("MARKET (water image)"), never as the markup itself.
        q.answer ? `Correct answer: ${stripMarkdown(q.answer)}.` : `Correct option: ${q.answerKey}.`,
        stripMarkdown(removeRedundantAnswerLead(q.explanation)),
      ].filter(Boolean).join(' ').slice(0, 1000)
      // For reading-passage questions the stored text begins with the shared
      // passage, so slicing its first chars gives every Q in the set the SAME
      // description (Bing flags duplicates). The actual question is the last
      // line ending in '?', so prefer that when the text is multi-line.
      const qLines = q.question.split('\n').map((l) => stripQuestionNumberPrefix(stripMarkdown(l)).trim()).filter(Boolean)
      const multiline = qLines.length > 2
      const actualQuestion = substantiveQuestionLine(q.question)
      const expandedHeading = expandGenericHeading(q.question, actualQuestion)
      // Curated tag first (67% of rows have one), else derive from the text.
      const topic = questionTopic(q) || topicFromQuestion(qLines)
      // The brand suffix is deliberately gone: 21 chars of " | Ministry of
      // Papers" pushed the topic keywords past what Google renders, and Search
      // now appends the site name itself.
      const pageTitle = isGenericStem(expandedHeading, multiline) || isGenericStem(actualQuestion, multiline)
        ? questionTitle(examLabel, q.year, q.subject ?? '', q.questionNo, topic)
        : fitHeadingCap(expandedHeading, 70)
      // Descriptions lead with the FULL question text — the same source the URL
      // keywords come from — not the trailing stem, which is identical across
      // papers and gave every statement-list page one shared snippet.
      const descTail = ` Answer (${q.answerKey}) with a full solution — ${examLabel} ${q.year}${q.subject ? ' ' + q.subject : ''}${topic ? ' · ' + topic : ''}.`
      const leadRoom = Math.max(60, 158 - descTail.length)
      // Lead with the identifying line, then the rest of the stem. Joining the
      // lines in source order opened every Assertion & Reason snippet with the
      // same boilerplate sentence, so 20 pages in a paper shared a lead.
      const flatQuestion = [
        expandedHeading,
        ...qLines.filter((l) => !l.includes(expandedHeading) && !l.includes(actualQuestion)),
      ].join(' ').replace(/\s+/g, ' ').trim()
      const descLead =
        flatQuestion.length > leadRoom ? flatQuestion.slice(0, leadRoom - 1).trimEnd() + '…' : flatQuestion
      const cleanedPassage = cleanPassageText(q.passage)
      return {
        title: pageTitle,
        description: `${descLead}${descTail}`,
        googlebotRobots: 'noindex, follow',
        contentHtml: renderQuestionContent(q, crumbs, related ?? []),
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'QAPage',
            name: pageTitle,
            url: qUrl,
            inLanguage: q.translations?.hi ? ['en', 'hi'] : 'en',
            ...(q.subject ? { about: { '@type': 'Thing', name: q.subject } } : {}),
            ...((q.tags ?? []).length ? { keywords: (q.tags ?? []).filter(Boolean).join(', ') } : {}),
            mainEntity: {
              // Both fields carried the raw stored text, so the markdown the
              // page renders as bold ("**List-I (Coal Field)**") reached Google
              // as literal asterisks. name is the one-line form; text keeps the
              // line structure so multi-part questions stay readable.
              '@type': 'Question',
              name: flatQuestion.slice(0, 300),
              // The passage is part of what is being asked; without it the
              // Q&A entry is a question about a text that is nowhere present.
              text: stripMarkdownKeepLines(cleanedPassage ? `${cleanedPassage}

${stripQuestionNumberPrefix(q.question)}` : stripQuestionNumberPrefix(q.question)),
              answerCount: 1,
              author: QA_AUTHOR,
              datePublished: qaDate(q.year),
              dateModified: '2026-11-16T00:00:00+00:00',
              ...(q.subject ? { about: { '@type': 'Thing', name: q.subject } } : {}),
              acceptedAnswer: {
                '@type': 'Answer',
                text: answerText || `Correct option: ${q.answerKey}`,
                url: qUrl,
                author: QA_AUTHOR,
                datePublished: qaDate(q.year),
                dateModified: '2026-11-16T00:00:00+00:00',
                upvoteCount: 1,
              },
            },
          },
          breadcrumbJsonLd(crumbs),
        ],
      }
    }

    const guideMatch = pathname.match(/^\/guide\/([^/]+)$/)
    if (guideMatch) {
      const slug = guideMatch[1]
      const guide = postGuides[slug]
      if (!guide) return null
      const guideCrumbs: Crumb[] = [
        { name: 'Home', item: BASE },
        { name: 'Exams', item: `${BASE}/exams` },
        { name: guide.shortName, item: `${BASE}/guide/${slug}` },
      ]
      const faqs = buildGuideFaqs(guide)
      const intel = GUIDE_INTELLIGENCE[slug]
      const guideTitle = intel && (intel.masterTopics.length > 0 || intel.cutoffSets.length > 0)
        ? titleFit(`${guide.shortName} High-Yield Topics, Cutoff & Paper Analysis`)
        : titleFit(`${guide.shortName} Syllabus & Exam Pattern`)
      return {
        title: guideTitle,
        description: stripMarkdown(guide.tagline).slice(0, 160),
        contentHtml: renderGuideContent(slug, guide, guideCrumbs),
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: guideTitle,
            description: guide.tagline,
            url: `${BASE}/guide/${slug}`,
            datePublished: guide.lastUpdated,
            dateModified: guide.lastUpdated,
            keywords: `${guide.shortName}, ${guide.shortName} important topics, ${guide.shortName} high yield topics, ${guide.shortName} cutoff category wise, ${guide.shortName} paper analysis, ${guide.shortName} syllabus, ${guide.shortName} exam pattern`,
            author: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE },
            publisher: { '@type': 'Organization', name: 'Ministry of Papers', url: BASE, logo: `${BASE}/favicon.svg` },
            mainEntityOfPage: `${BASE}/guide/${slug}`,
          },
          {
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: faqs.map(f => ({
              '@type': 'Question',
              name: f.q,
              acceptedAnswer: {
                '@type': 'Answer',
                text: f.a,
              },
            })),
          },
        ],
      }
    }

  } catch (err) {
    // A blanket catch here used to turn every upstream hiccup into null, which
    // the handler then rendered as 404. Transient failures must propagate.
    if (err instanceof TransientApiError) throw err
    return null
  }

  return STATIC_META[pathname] ?? null
}

function injectMeta(html: string, meta: PageMeta, pathname: string, includeContent = true): string {
  const canonical = `${BASE}${pathname}`
  const t = esc(meta.title)
  const d = esc(meta.description)
  const c = esc(canonical)
  let result = html
    .replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`)
    .replace(/(<meta name="description" content=")[^"]*"/, `$1${d}"`)
    .replace(/(<meta property="og:title" content=")[^"]*"/, `$1${t}"`)
    .replace(/(<meta property="og:description" content=")[^"]*"/, `$1${d}"`)
    .replace(/(<meta property="og:url" content=")[^"]*"/, `$1${c}"`)
    .replace(/(<meta name="twitter:title" content=")[^"]*"/, `$1${t}"`)
    .replace(/(<meta name="twitter:description" content=")[^"]*"/, `$1${d}"`)
    .replace('</head>', `  <link rel="canonical" href="${c}" />\n</head>`)

  if (meta.jsonLd) {
    const lds = Array.isArray(meta.jsonLd) ? meta.jsonLd : [meta.jsonLd]
    const scripts = lds.map(ld => `  <script type="application/ld+json">${safeJson(ld)}</script>`).join('\n')
    result = result.replace('</head>', `${scripts}\n</head>`)
  }

  if (meta.robots) {
    result = result.replace('</head>', `  <meta name="robots" content="${esc(meta.robots)}" />\n</head>`)
  }
  if (meta.googlebotRobots) {
    result = result.replace('</head>', `  <meta name="googlebot" content="${esc(meta.googlebotRobots)}" />\n</head>`)
  }

  if (!includeContent) return result

  const content = meta.contentHtml ?? `<h1>${esc(h1Text(meta.title))}</h1>`
  return result.replace('<div id="root"></div>', `<div id="root">${content}</div>`)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const ua = request.headers.get('User-Agent') ?? ''
    const path = url.pathname

    if (url.protocol === 'http:' || url.hostname === 'www.ministryofpapers.com') {
      const dest = new URL(request.url)
      dest.protocol = 'https:'
      dest.hostname = 'ministryofpapers.com'
      return Response.redirect(dest.toString(), 301)
    }

    if (LEGACY_REDIRECTS[path]) {
      const dest = new URL(request.url)
      dest.pathname = LEGACY_REDIRECTS[path]
      dest.search = ''
      return Response.redirect(dest.toString(), 301)
    }

    // Only the blog index and current river guide are active. Unknown blog paths
    // must return a real 404 rather than an SPA shell that Google sees as a soft 404.
    const canonicalBlogPath = path.endsWith('/') ? path.slice(0, -1) : path
    if (canonicalBlogPath === RETIRED_COMBINED_VOCAB_PATH) {
      const dest = new URL(request.url)
      dest.pathname = JKSSB_VOCAB_PATH
      dest.search = ''
      return Response.redirect(dest.toString(), 301)
    }
    if (
      canonicalBlogPath.startsWith('/blog/') &&
      canonicalBlogPath !== '/blog/indian-rivers-and-tributaries' &&
      canonicalBlogPath !== JKSSB_VOCAB_PATH &&
      canonicalBlogPath !== SSC_CGL_VOCAB_PATH
    ) {
      return notFoundResponse('decided')
    }

    // Retired /exam/:slug/overview pages → the exam guide (or the hub if no
    // guide). Overview duplicated the guide's pattern/eligibility content, so
    // it was removed to end the cannibalization; 301 preserves any earned rank.
    const overviewRedirect = path.match(/^\/exam\/([^/]+)\/overview$/)
    if (overviewRedirect) {
      const slug = overviewRedirect[1]
      const dest = new URL(request.url)
      dest.pathname = postGuides[slug] ? `/guide/${slug}` : `/exam/${slug}`
      dest.search = ''
      return Response.redirect(dest.toString(), 301)
    }

    // Retired NTA / NEET-UG URLs → 410 Gone so previously crawled URLs drop
    // cleanly from search indexes.
    if (
      /^\/exam\/(?:nta|neet-ug)(?:\/|$)/i.test(path) ||
      /^\/paper\/neet-ug-/i.test(path) ||
      /^\/question\/neet-ug-/i.test(path) ||
      /^\/guide\/neet-ug(?:\/|$)/i.test(path)
    ) {
      return goneResponse()
    }

    if (path === '/exams' && url.searchParams.get('q')?.includes('{search_term_string}')) {
      const dest = new URL(request.url)
      dest.pathname = '/exams'
      dest.search = ''
      return Response.redirect(dest.toString(), 301)
    }

    const pyqMatch = path.match(/^\/pyq\/([^/]+)$/)
    if (pyqMatch) {
      const apiSlug = apiPaperSlug(pyqMatch[1])
      const canonicalSlug = canonicalPaperSlug(apiSlug)
      if (pyqMatch[1] !== canonicalSlug) {
        const dest = new URL(request.url)
        dest.pathname = `/pyq/${canonicalSlug}`
        dest.search = ''
        return Response.redirect(dest.toString(), 301)
      }
    }

    if (path !== '/' && path.endsWith('/')) {
      const dest = new URL(request.url)
      dest.pathname = path.slice(0, -1)
      return Response.redirect(dest.toString(), 301)
    }

    const indexRequest = new Request(`${url.origin}/`, request)

    if (path === '/sitemap.xml') {
      const today = new Date().toISOString().slice(0, 10)
      const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap>
    <loc>${BASE}/sitemap-core.xml</loc>
    <lastmod>${today}</lastmod>
  </sitemap>
  <sitemap>
    <loc>${BASE}/sitemap-questions.xml</loc>
    <lastmod>${today}</lastmod>
  </sitemap>
</sitemapindex>`
      return new Response(indexXml, {
        status: 200,
        headers: {
          'content-type': 'application/xml; charset=UTF-8',
          'cache-control': 'public, max-age=600',
        },
      })
    }

    if (path === '/sitemap-core.xml' || path === '/sitemap-questions.xml') {
      const isQuestions = path === '/sitemap-questions.xml'
      const filterSitemap = (rawXml: string): string => {
        let sitemap = rawXml
          .replaceAll(`${BASE}/rivers-of-india`, `${BASE}/india-physical-geography-map`)
          .replace(/<url>\s*<loc>[^<]*(?:neet-ug|\/exam\/nta(?=<|\/)|\/pyq\/upsc-prelims-2023-gs-paper-1)[^<]*<\/loc>[\s\S]*?<\/url>\s*/gi, '')
        const studyLastMod = '2026-11-16'
        const extraUrls = [
          `${BASE}/blog/indian-rivers-and-tributaries`,
          `${BASE}${JKSSB_VOCAB_PATH}`,
          `${BASE}${SSC_CGL_VOCAB_PATH}`,
          `${BASE}/blog`,
          `${BASE}/contact`,
          `${BASE}/disclaimer`,
          `${BASE}/constitution-of-india`,
          `${BASE}/modern-indian-history-timeline`,
          `${BASE}/ramsar-wetlands-and-national-parks`,
          `${BASE}/study-material`,
          `${BASE}/guide/jkssb-social-forestry-worker`,
          `${BASE}/guide/jkssb-inspector-forest`,
          `${BASE}/guide/jkssb-field-assistant`,
        ]
        for (const extraUrl of extraUrls) {
          if (!sitemap.includes(`<loc>${extraUrl}</loc>`)) {
            if (!sitemap.includes('</urlset>')) throw new Error('Backend sitemap has no closing urlset')
            sitemap = sitemap.replace(
              '</urlset>',
              `  <url>\n    <loc>${extraUrl}</loc>\n    <lastmod>${studyLastMod}</lastmod>\n  </url>\n</urlset>`,
            )
          }
        }
        const urlBlocks = sitemap.match(/<url>[\s\S]*?<\/url>/g) ?? []
        const filtered = urlBlocks.filter((block) => {
          const isQ = /<loc>[^<]*\/question\//.test(block)
          return isQuestions ? isQ : !isQ
        })
        return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  ${filtered.join('\n  ')}\n</urlset>`
      }

      try {
        // ?sv bumps the edge cache key so a sitemap with stale question slugs
        // is dropped immediately on deploy. Short 10-min TTL keeps it close to the DB.
        const res = await apiFetch(`${API}/sitemap.xml?sv=20`, 600)
        if (res.ok) {
          const headers = new Headers(res.headers)
          headers.set('content-type', 'application/xml; charset=UTF-8')
          headers.set('cache-control', 'public, max-age=600')
          headers.delete('content-length')
          const body = filterSitemap(await res.text())
          return new Response(body, { status: 200, headers })
        }
      } catch {
        // Fall through to the static sitemap bundled with the app.
      }

      try {
        const assetRes = await env.ASSETS.fetch(new Request(`${url.origin}/sitemap.xml`, request))
        if (assetRes.ok) {
          const body = filterSitemap(await assetRes.text())
          return new Response(body, {
            status: 200,
            headers: {
              'content-type': 'application/xml; charset=UTF-8',
              'cache-control': 'public, max-age=600',
            },
          })
        }
      } catch {
        // Fall through.
      }
    }

    const lastSeg = path.split('/').pop() ?? ''
    if (lastSeg.includes('.') && !lastSeg.endsWith('.html')) {
      try {
        const res = await env.ASSETS.fetch(request)
        if (path === '/llms.txt') {
          const headers = new Headers(res.headers)
          headers.set('content-type', 'text/plain; charset=UTF-8')
          headers.set('x-robots-tag', 'all')
          return new Response(res.body, { status: res.status, headers })
        }
        // A missing file-like path must 404, not answer 200 with the SPA shell.
        // wrangler's not_found_handling is "single-page-application", so an asset
        // miss returns index.html with status 200 — a soft 404 on every absent
        // asset. Bing probes /favicon.png and similar filenames when resolving a
        // site icon, and a 200 HTML page there muddles that lookup.
        //
        // This branch only handles paths whose last segment contains a dot and
        // does not end in .html, so an HTML body here can only be the fallback:
        // a real asset at such a path is CSS, JS, an image or a text file.
        const servedHtml = (res.headers.get('content-type') ?? '').includes('text/html')
        if (res.status === 200 && servedHtml) {
          return notFoundResponse('decided')
        }
        return res
      } catch {
        return new Response('Not Found', { status: 404 })
      }
    }

    // Universal SSR for all public SEO routes: serve the exact same prerendered
    // HTML, <title>, canonical, and JSON-LD to BOTH humans/AI tools and search
    // bots so there is zero bot-vs-human discrepancy and no empty SPA shell.
    // Browsers keep the module scripts so React hydrates into the full interactive
    // app; search bots get the static SSR snapshot directly.
    const isBot = BOT_UA.test(ua)
    const staticMeta = STATIC_META[path]
    if (staticMeta) {
      try {
        let meta = staticMeta
        if (path === '/exams') {
          const exams = await apiJson<Exam[]>(
            `${API}/api/v1/exams`,
            3600,
            request.headers.get('CF-Connecting-IP') ?? undefined,
          )
          if (!exams) {
            return isBot ? serviceUnavailableResponse() : env.ASSETS.fetch(indexRequest)
          }
          const visibleExams = exams.filter((e) => e.slug !== 'neet-ug' && e.slug !== 'nta' && !/\b(?:neet|nta)\b/i.test(e.slug))
          meta = {
            ...staticMeta,
            contentHtml: renderStaticPage('/exams', createElement(ExamCatalogPage, { initialExams: visibleExams })),
          }
        }
        const baseRes = await env.ASSETS.fetch(indexRequest)
        if (!baseRes.ok) return env.ASSETS.fetch(indexRequest)
        const html = await baseRes.text()
        let enhanced = injectMeta(html, meta, path, isBot)
        if (isBot && meta.contentHtml) {
          enhanced = enhanced
            .replace(/<script type="module"[^>]*><\/script>\s*/g, '')
            .replace(/<link rel="modulepreload"[^>]*>\s*/g, '')
        }
        const headers = withSecurityHeaders(new Headers(baseRes.headers))
        headers.set('content-type', 'text/html; charset=UTF-8')
        headers.delete('content-length')
        if (meta.robots) headers.set('X-Robots-Tag', meta.robots)
        return new Response(enhanced, { status: 200, headers })
      } catch (err) {
        if (isBot && (staticMeta.contentHtml || path === '/exams')) {
          console.error(`SSR rendering failed for ${path}`, err)
          return serviceUnavailableResponse()
        }
        return env.ASSETS.fetch(indexRequest)
      }
    }

    // App-only / authenticated routes (/dashboard, /admin, /paper-attempt/*, etc.)
    // are not public SEO pages — serve the SPA shell directly for human browsers.
    if (!isBot && !isDynamicSeoPath(path)) {
      const res = await env.ASSETS.fetch(indexRequest)
      return new Response(res.body, { status: res.status, headers: withSecurityHeaders(new Headers(res.headers)) })
    }

    try {
      const [baseRes, meta] = await Promise.all([
        env.ASSETS.fetch(indexRequest),
        fetchMeta(path, request.headers.get('CF-Connecting-IP') ?? undefined),
      ])

      if (!baseRes.ok) return env.ASSETS.fetch(indexRequest)
      // A dynamic path resolves through the API, so a miss here may just be an
      // outage; an unknown static path is simply not a route we serve.
      if (!meta) return notFoundResponse(isDynamicSeoPath(path) ? 'inferred' : 'decided')

      // Non-canonical URL (e.g. old bare /question/<id>) → 301 to the canonical
      // keyword URL so search engines and browsers both land on the canonical URL.
      if (meta.redirect) {
        const dest = new URL(request.url)
        dest.pathname = meta.redirect
        dest.search = ''
        return Response.redirect(dest.toString(), 301)
      }

      // Client-side tab/filter URLs (?tab=…, ?subject=…) are duplicates of the
      // clean canonical page → keep them out of the index.
      if (/[?&](tab|subject)=/i.test(url.search)) {
        meta.robots = 'noindex, follow'
      }

      const html = await baseRes.text()
      let enhanced = injectMeta(html, meta, path, isBot)
      // For search bots & AI fetchers, drop the SPA module bundle once full
      // prerendered HTML is injected so crawlers index the exact server-rendered
      // snapshot. Human browsers get full <head> SEO metadata + clean React mount
      // with zero flash of unstyled SSR text.
      if (isBot && meta.contentHtml) {
        enhanced = enhanced
          .replace(/<script type="module"[^>]*><\/script>\s*/g, '')
          .replace(/<link rel="modulepreload"[^>]*>\s*/g, '')
      }
      const headers = withSecurityHeaders(new Headers(baseRes.headers))
      headers.set('content-type', 'text/html; charset=UTF-8')
      headers.delete('content-length')
      if (meta.robots) headers.append('X-Robots-Tag', meta.robots)
      if (meta.googlebotRobots) headers.append('X-Robots-Tag', `googlebot: ${meta.googlebotRobots}`)
      return new Response(enhanced, { status: 200, headers })
    } catch {
      if (!isBot) {
        const res = await env.ASSETS.fetch(indexRequest)
        return new Response(res.body, { status: res.status, headers: withSecurityHeaders(new Headers(res.headers)) })
      }
      // Reaching here for a bot means something threw — a failed fetch, a
      // rate-limited API, a bad payload. Answering 503 keeps indexed URLs indexed.
      return serviceUnavailableResponse()
    }
  },
}
