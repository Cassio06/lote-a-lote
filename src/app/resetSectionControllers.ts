export function resetPeriodClosingControllers() {
  return import('../components/analytics/pendingPeriodClosingController')
    .then(({ resetAllPendingPeriodClosingControllers }) => resetAllPendingPeriodClosingControllers())
    .catch(() => undefined)
}

export async function resetSectionControllers() {
  await Promise.allSettled([
    resetPeriodClosingControllers(),
    import('../components/exchanges/pendingExchangeController').then((module) => module.resetAllPendingExchangeControllers()),
    import('../components/adjustments/adjustmentSessionState').then((module) => module.clearAllAdjustmentSessionState()),
    import('../components/finance/pendingFinanceController').then((module) => module.resetAllPendingFinanceControllers()),
    import('../components/migration/pendingMigrationController').then((module) => module.resetAllPendingMigrationControllers()),
    import('../components/migration/pendingOpeningController').then((module) => module.resetAllPendingOpeningControllers()),
    import('../components/reservations/pendingReservationController').then((module) => module.resetAllPendingReservationControllers()),
    import('../components/sales/pendingSaleController').then((module) => module.resetAllPendingSaleControllers()),
  ])
}
