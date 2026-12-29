const financeRoutes: [string, RegExp][] = [
  ['POST', /^\/admin\/claims\/[^/]+\/issue$/],
  ['POST', /^\/admin\/sessions\/[^/]+\/cancel$/],
  ['POST', /^\/admin\/orders\/[^/]+\/confirm-payment$/],
  ['POST', /^\/admin\/bank\/(?:import|settle-green|[^/]+\/match)$/],
  ['POST', /^\/admin\/cards\/(?:expire|[^/]+\/(?:extend|adjustments))$/],
  ['POST', /^\/admin\/ledger\/[^/]+\/reverse$/],
  ['POST', /^\/admin\/(?:card-plans|pay-rules)$/],
  ['PATCH', /^\/admin\/(?:card-plans|pay-rules)\/[^/]+$/],
  ['DELETE', /^\/admin\/(?:card-plans|pay-rules)\/[^/]+$/],
  ['POST', /^\/admin\/payroll-runs(?:\/[^/]+\/(?:adjustments|calculate|confirm))?$/],
  ['POST', /^\/admin\/payroll-statements\/[^/]+\/payments$/],
  ['POST', /^\/admin\/accounting-periods(?:\/[^/]+\/close)?$/],
  ['POST', /^\/admin\/reconciliation-runs$/],
  ['POST', /^\/admin\/migrations(?:\/[^/]+\/(?:files|dry-run|commit|rollback))?$/],
]

export const needsReauth = (method: string, path: string) =>
  financeRoutes.some(([verb, route]) => verb === method && route.test(path))
