import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import {
  createSupabaseStockAlertsService,
  mapSupabaseStockAlertError,
  normalizeStockAgingReportPayload,
  normalizeStockAlertListItem,
  normalizeStockAlertListPage,
} from './supabaseStockAlertsService'

const COMPANY = '00000000-0000-4000-8000-0000000000aa'

function rawAlert(overrides: Record<string, unknown> = {}) {
  return {
    id: 'alert-1',
    company_id: COMPANY,
    item_id: 'item-1',
    item_sku: 'GPU-1',
    item_title: 'RTX',
    item_category: 'GPU',
    cycle_number: 1,
    band: 'stalled',
    deduplication_key: `${COMPANY}:item-1:c1:stalled`,
    status: 'unread',
    triggered_at: '2026-12-12T15:00:00+00:00',
    triggered_business_date: '2026-12-12',
    triggered_age_days: 33,
    skipped_lower_bands: ['attention'],
    policy_snapshot: {
      policy_source: 'default',
      matched_category: null,
      thresholds: { attention_min_days: 16, stalled_min_days: 31, critical_min_days: 46 },
      alert_on_reserved: false,
      alert_on_in_maintenance: false,
    },
    read_at: null,
    snoozed_at: null,
    snoozed_until_business_date: null,
    snooze_count: 0,
    resolved_at: null,
    resolved_business_date: null,
    resolution_reason: null,
    resolution_note: null,
    version: 1,
    item_operational_status: 'reserved',
    suspension_reason: 'reserved',
    is_actionable: false,
    ...overrides,
  }
}

function bucket(overrides: Record<string, unknown> = {}) {
  return {
    item_count: 2,
    counts_by_status: { available: 1, reserved: 1 },
    cost: { known_item_count: 1, declared_zero_item_count: 1, known_subtotal_cents: '0' },
    sale_value: { known_item_count: 2, declared_zero_item_count: 0, known_subtotal_cents: '170000' },
    unavailable_reasons: { no_entry_date: 1, future_entry_date: 0 },
    category: 'GPU',
    policy: rawAlert().policy_snapshot,
    counts_by_band: { healthy: 0, attention: 0, stalled: 1, critical: 1 },
    age_unavailable_count: 0,
    suspended_count: 1,
    ...overrides,
  }
}

function clientReturning(result: { data?: unknown; error?: unknown }) {
  const rpc = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null })
  return { client: { rpc } as unknown as SupabaseClient, rpc }
}

describe('ALT-01 · serviço Supabase de alertas (contrato, normalização e erros)', () => {
  it('normaliza o aviso com suspensão derivada separada da resolução persistida', () => {
    const item = normalizeStockAlertListItem(rawAlert())
    expect(item).toMatchObject({
      band: 'stalled',
      status: 'unread',
      suspensionReason: 'reserved',
      isActionable: false,
      itemOperationalStatus: 'reserved',
      skippedLowerBands: ['attention'],
      resolutionReason: null,
      version: 1,
    })
    expect(item.policySnapshot.thresholds).toEqual({ attentionMinDays: 16, stalledMinDays: 31, criticalMinDays: 46 })
    expect(() => normalizeStockAlertListItem(rawAlert({ band: 'healthy' }))).toThrow(/band/)
    expect(() => normalizeStockAlertListItem(rawAlert({ suspension_reason: 'sold' }))).toThrow(/suspension_reason/)
    expect(() => normalizeStockAlertListItem(rawAlert({ cycle_number: 0 }))).toThrow(/cycle_number/)
  })

  it('normaliza lista paginada com página 1-based, total filtrado e totais da empresa', () => {
    const page = normalizeStockAlertListPage({
      business_date: '2026-12-12',
      timezone: 'America/Sao_Paulo',
      limit: 2,
      offset: 4,
      total: 5,
      items: [rawAlert()],
      counts: {
        actionable_count: 3,
        unread_count: 2,
        snoozed_count: 1,
        suspended_count: 1,
        resolved_count: 4,
        total_count: 9,
        actionable_by_band: { attention: 1, stalled: 1, critical: 1 },
      },
    })
    expect(page).toMatchObject({ page: 3, limit: 2, pageCount: 3, total: 5 })
    expect(page.counts).toMatchObject({ actionableCount: 3, suspendedCount: 1, totalCount: 9 })
    expect(page.counts.actionableByBand).toEqual({ attention: 1, stalled: 1, critical: 1 })
    expect(normalizeStockAlertListPage({ ...{ business_date: '2026-12-12', timezone: 'x', limit: 25, offset: 0, total: 0, items: [], counts: page.counts && {
      actionable_count: 0, unread_count: 0, snoozed_count: 0, suspended_count: 0, resolved_count: 0, total_count: 0,
      actionable_by_band: { attention: 0, stalled: 0, critical: 0 } } } }).pageCount).toBe(1)
  })

  it('normaliza o relatório mantendo custo e preço em eixos separados, em bigint, com cobertura', () => {
    const report = normalizeStockAgingReportPayload({
      company_id: COMPANY,
      timezone: 'America/Sao_Paulo',
      business_date: '2026-12-12',
      evaluated_at: '2026-12-12T15:00:00Z',
      buckets: {
        all_physical: bucket(),
        stalled_or_critical: bucket(),
        unavailable_age: bucket({ item_count: 1, cost: { known_item_count: 0, declared_zero_item_count: 0, known_subtotal_cents: null }, sale_value: { known_item_count: 1, declared_zero_item_count: 0, known_subtotal_cents: '5' } }),
        'band:stalled': bucket({ item_count: 1, cost: { known_item_count: 1, declared_zero_item_count: 0, known_subtotal_cents: '9007199254740993' }, sale_value: { known_item_count: 1, declared_zero_item_count: 0, known_subtotal_cents: '1' } }),
        'category:gpu': bucket(),
      },
    })
    expect(report.allPhysical.itemCount).toBe(2)
    expect(report.allPhysical.costCapital).toMatchObject({
      coverageStatus: 'partial',
      knownItemCount: 1,
      unknownItemCount: 1,
      declaredZeroItemCount: 1,
      knownSubtotalCents: 0n,
      completeTotalCents: null,
    })
    expect(report.allPhysical.estimatedSaleValue).toMatchObject({
      coverageStatus: 'complete',
      completeTotalCents: 170_000n,
    })
    expect(report.allPhysical.countsByStatus).toMatchObject({ available: 1, reserved: 1, sold: 0, discarded: 0 })
    expect(report.unavailableAge.costCapital.coverageStatus).toBe('unavailable')
    expect(report.unavailableAge.countsByReason).toMatchObject({ no_entry_date: 1, future_entry_date: 0, invalid_entry_date: 0 })
    // bigint exato acima de Number.MAX_SAFE_INTEGER.
    expect(report.byBand.find((row) => row.band === 'stalled')!.costCapital.completeTotalCents).toBe(
      9_007_199_254_740_993n,
    )
    // Faixas ausentes do payload ficam vazias, nunca com valor inventado.
    expect(report.byBand.map((row) => row.band)).toEqual(['healthy', 'attention', 'stalled', 'critical'])
    expect(report.byBand.find((row) => row.band === 'healthy')!.costCapital.coverageStatus).toBe('empty')
    expect(report.criticalOnly.itemCount).toBe(0)
    expect(report.byCategory).toHaveLength(1)
    expect(report.byCategory[0]).toMatchObject({
      category: 'GPU',
      suspendedActionableCount: 1,
      countsByBand: { healthy: 0, attention: 0, stalled: 1, critical: 1 },
    })
    expect(report.byCategory[0]!.policy.categoryNormalized).toBe('gpu')
  })

  it('rejeita cobertura contraditória ou dinheiro malformado em vez de exibir número fictício', () => {
    const base = {
      company_id: COMPANY,
      timezone: 'x',
      business_date: '2026-12-12',
      evaluated_at: '2026-12-12T15:00:00Z',
    }
    expect(() =>
      normalizeStockAgingReportPayload({
        ...base,
        buckets: { all_physical: bucket({ cost: { known_item_count: 1, declared_zero_item_count: 0, known_subtotal_cents: null } }) },
      }),
    ).toThrow()
    expect(() =>
      normalizeStockAgingReportPayload({
        ...base,
        buckets: { all_physical: bucket({ cost: { known_item_count: 1, declared_zero_item_count: 0, known_subtotal_cents: '1.5' } }) },
      }),
    ).toThrow(/centavos/)
  })

  it('mapeia erros do banco para códigos de serviço', () => {
    expect(mapSupabaseStockAlertError({ code: 'PGRST301' })).toMatchObject({ code: 'session_expired' })
    expect(mapSupabaseStockAlertError({ code: '42501' })).toMatchObject({ code: 'forbidden' })
    expect(mapSupabaseStockAlertError({ code: 'P0420' })).toMatchObject({ code: 'not_found' })
    expect(mapSupabaseStockAlertError({ code: 'P0421' })).toMatchObject({ code: 'already_resolved' })
    expect(mapSupabaseStockAlertError({ code: 'P0411', details: 'current_version=7' })).toMatchObject({
      code: 'version_conflict',
      currentVersion: 7,
    })
    expect(mapSupabaseStockAlertError({ code: '22023' })).toMatchObject({ code: 'validation' })
    expect(mapSupabaseStockAlertError({ code: '40P01' })).toMatchObject({ code: 'conflict' })
    expect(mapSupabaseStockAlertError({ code: 'XX000' })).toMatchObject({ code: 'unknown' })
  })

  it('valida entrada antes de chamar o banco e traduz janela de paginação em limit/offset', async () => {
    const { client, rpc } = clientReturning({
      data: {
        business_date: '2026-12-12',
        timezone: 'America/Sao_Paulo',
        limit: 10,
        offset: 20,
        total: 0,
        items: [],
        counts: {
          actionable_count: 0, unread_count: 0, snoozed_count: 0, suspended_count: 0, resolved_count: 0, total_count: 0,
          actionable_by_band: { attention: 0, stalled: 0, critical: 0 },
        },
      },
    })
    const service = createSupabaseStockAlertsService(client)

    expect(await service.listAlerts('  ', { status: 'all', band: 'all', page: 1 })).toMatchObject({ ok: false, code: 'validation' })
    expect(await service.listAlerts(COMPANY, { status: 'all', band: 'all', page: 0 })).toMatchObject({ ok: false, code: 'validation' })
    expect(await service.listAlerts(COMPANY, { status: 'all', band: 'all', page: 1, limit: 101 })).toMatchObject({
      ok: false,
      code: 'validation',
    })
    expect(
      await service.upsertCategoryPolicy({
        companyId: COMPANY,
        category: 'GPU',
        thresholds: { attentionMinDays: 31, stalledMinDays: 16, criticalMinDays: 46 },
        alertOnReserved: false,
        alertOnInMaintenance: false,
      }),
    ).toMatchObject({ ok: false, code: 'validation' })
    expect(rpc).not.toHaveBeenCalled()

    const ok = await service.listAlerts(COMPANY, { status: 'suspended', band: 'critical', category: ' GPU ', page: 3, limit: 10 })
    expect(ok.ok).toBe(true)
    expect(rpc).toHaveBeenCalledWith('list_stock_aging_alerts', {
      p_company_id: COMPANY,
      p_status: 'suspended',
      p_band: 'critical',
      p_category: 'GPU',
      p_limit: 10,
      p_offset: 20,
    })
  })

  it('envia gatilho, política e transições aos RPCs corretos sem enviar listas de unidades', async () => {
    const { client, rpc } = clientReturning({ error: { code: '42501', message: 'denied' } })
    const service = createSupabaseStockAlertsService(client)
    expect(await service.evaluateOnAppOpen({ companyId: COMPANY, trigger: 'app_open' })).toMatchObject({ ok: false, code: 'forbidden' })
    expect(rpc).toHaveBeenLastCalledWith('evaluate_stock_aging_alerts', { p_company_id: COMPANY, p_trigger: 'app_open' })

    await service.snoozeAlert({ companyId: COMPANY, alertId: 'a', snoozedUntilBusinessDate: '2026-12-20' })
    expect(rpc).toHaveBeenLastCalledWith('snooze_stock_alert', {
      p_company_id: COMPANY,
      p_alert_id: 'a',
      p_snoozed_until: '2026-12-20',
    })
    await service.resolveAlert({ companyId: COMPANY, alertId: 'a', note: '  ok  ' })
    expect(rpc).toHaveBeenLastCalledWith('resolve_stock_alert', { p_company_id: COMPANY, p_alert_id: 'a', p_note: 'ok' })
    await service.upsertCategoryPolicy({
      companyId: COMPANY,
      category: ' GPU ',
      thresholds: { attentionMinDays: 10, stalledMinDays: 20, criticalMinDays: 30 },
      alertOnReserved: true,
      alertOnInMaintenance: false,
      expectedVersion: 2,
    })
    expect(rpc).toHaveBeenLastCalledWith('upsert_stock_aging_category_policy', {
      p_company_id: COMPANY,
      p_category: 'GPU',
      p_attention_min_days: 10,
      p_stalled_min_days: 20,
      p_critical_min_days: 30,
      p_alert_on_reserved: true,
      p_alert_on_in_maintenance: false,
      p_expected_version: 2,
    })
  })

  it('resposta malformada ou falha de transporte vira erro tipado, não exceção', async () => {
    const malformed = createSupabaseStockAlertsService(clientReturning({ data: { company_id: COMPANY } }).client)
    expect(await malformed.evaluateOnAppOpen({ companyId: COMPANY, trigger: 'app_open' })).toMatchObject({ ok: false, code: 'unknown' })

    const throwing = createSupabaseStockAlertsService({
      rpc: vi.fn().mockRejectedValue(new TypeError('fetch failed')),
    } as unknown as SupabaseClient)
    expect(await throwing.getAgingReport(COMPANY)).toMatchObject({ ok: false, code: 'network' })
  })
})
