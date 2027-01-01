const financeRoutes: [string, RegExp][] = [
  ['POST', /^\/admin\/claims\/[^/]+\/issue$/],
  ['POST', /^\/admin\/users\/[^/]+\/(?:reset-password|status|roles)$/],
  ['POST', /^\/admin\/sessions\/[^/]+\/cancel$/],
  ['POST', /^\/admin\/sessions\/auto-cancel$/],
  ['POST', /^\/admin\/session-series\/[^/]+\/cancel-future$/],
  ['POST', /^\/admin\/cohorts(?:\/[^/]+\/(?:withdraw|cancel))?$/],
  ['POST', /^\/admin\/special-classes$/],
  ['POST', /^\/admin\/orders\/cash-checkout$/],
  ['POST', /^\/admin\/orders\/[^/]+\/(?:confirm-payment|cancel|resolve-refund-review)$/],
  ['POST', /^\/admin\/bank\/(?:import|settle-green|[^/]+\/(?:match|unallocated-refund))$/],
  ['POST', /^\/admin\/cards\/(?:expire|rollover|transfer|[^/]+\/(?:extend|freeze|unfreeze|adjustments|refund|convert-to-general))$/],
  ['POST', /^\/admin\/refunds\/[^/]+\/pay$/],
  ['POST', /^\/admin\/ledger\/[^/]+\/reverse$/],
  ['POST', /^\/admin\/(?:card-plans|pay-rules|coupons)$/],
  ['PATCH', /^\/admin\/(?:card-plans|pay-rules|coupons)\/[^/]+$/],
  ['DELETE', /^\/admin\/(?:card-plans|pay-rules|coupons)\/[^/]+$/],
  ['POST', /^\/admin\/payroll-runs(?:\/[^/]+\/(?:adjustments|calculate|confirm))?$/],
  ['POST', /^\/admin\/payroll-statements\/[^/]+\/payments$/],
  ['POST', /^\/admin\/accounting-periods(?:\/[^/]+\/close)?$/],
  ['POST', /^\/admin\/reconciliation-runs$/],
  ['POST', /^\/admin\/migrations(?:\/[^/]+\/(?:files|dry-run|commit|rollback))?$/],
]

export const needsReauth = (method: string, path: string, body?: { waive_late_fee?: unknown }) =>
  (method === 'POST' && /^\/admin\/bookings\/[^/]+\/cancel$/.test(path) && body?.waive_late_fee === true) ||
  financeRoutes.some(([verb, route]) => verb === method && route.test(path))
