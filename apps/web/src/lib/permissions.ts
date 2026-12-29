export const managementRoles = ['ADMIN','OPS_ADMIN','FINANCE_ADMIN','SYSTEM_ADMIN'] as const
export const roleCodes = [...managementRoles, 'TEACHER', 'STUDENT'] as const
export type WebRole = typeof roleCodes[number]

export const isAdmin = (roles: readonly string[] = []) => managementRoles.some(role => roles.includes(role))
const operations = new Set('courses rooms sessions session-series cohorts special-classes students teachers availability time-offs price-rules announcements claims notifications'.split(' '))
const financial = new Set('pay-rules payroll-runs payroll-statements accounting accounting-periods erp reconciliation-runs refunds bank orders cards card-plans coupons ledger'.split(' '))
const system = new Set('users audit-logs parallel migrations line'.split(' '))
export function canManage(roles: readonly string[], path: string, write = false, reauth = false) {
  const resource = path.startsWith('/admin/') ? path.split('/')[2] : ''
  return roles.includes('ADMIN') ||
    (roles.includes('SYSTEM_ADMIN') && (path === '/ops/status' || system.has(resource))) ||
    (roles.includes('FINANCE_ADMIN') && (reauth || (!write && financial.has(resource)))) ||
    (roles.includes('OPS_ADMIN') && !reauth && (operations.has(resource) || path === '/admin/line/status'))
}

const pageRoutes: Record<string, string[]> = {
  overview: ['/ops/status'], schedule: ['/admin/sessions'], programs: ['/admin/cohorts'],
  people: ['/admin/students', '/admin/users'], cards: ['/admin/cards'], orders: ['/admin/orders'],
  payroll: ['/admin/pay-rules'], accounting: ['/admin/accounting', '/admin/audit-logs'],
  erp: ['/admin/erp'], engagement: ['/admin/announcements', '/admin/line/status'], migration: ['/admin/parallel'],
}
export function canOpenAdmin(roles: readonly string[], page: string) {
  if (!isAdmin(roles)) return false
  if (page === 'account') return true
  if (page === 'people' && canManage(roles, '/admin/users/account/roles', true, true)) return true
  return pageRoutes[page]?.some(path => canManage(roles, path)) ?? false
}
