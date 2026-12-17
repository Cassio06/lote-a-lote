export * from './types'
export * from './domain'
export {
  createSupabaseAnalyticsService,
  normalizeConfirmPeriodClosingReceiptPayload,
  normalizeLegacyDatasetPayload,
  normalizeOperationalDatasetPayload,
  normalizePeriodClosingHistoryPayload,
  normalizePeriodClosingReviewPayload,
  normalizePeriodClosingStatePayload,
} from './supabaseAnalyticsService'
export * from './bi02Types'
export * from './bi02Domain'
export * from './bi02Coverage'
export * from './bi02Payloads'
export {
  BI02_DEFAULT_MAX_PAGES_PER_SECTION,
  BI02_DEFAULT_PAGE_SIZE,
  BI02_MAX_WINDOW_DAYS,
  createSupabaseBi02AnalyticsService,
  type SupabaseBi02ServiceOptions,
} from './supabaseBi02AnalyticsService'
export * from './bi03Types'
export * from './bi03Domain'
export * from './lotProfit'
export {
  BI03_DEFAULT_MAX_ROWS,
  createSupabaseBi03AnalyticsService,
  type SupabaseBi03ServiceOptions,
} from './supabaseBi03AnalyticsService'
export * from './bi04Types'
export * from './bi04OpeningCashProof'
export * from './bi04MonthlyHistoryEvidence'
export * from './bi04MonthlySalesValues'
export * from './bi04PrecutoffExpenses'
export * from './bi04Domain'
export * from './bi04MonthlyProfit'
export {
  createSupabaseBi04DashboardService,
  type SupabaseBi04ServiceOptions,
} from './supabaseBi04DashboardService'
