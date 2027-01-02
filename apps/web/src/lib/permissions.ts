export const managementRoles = ['ADMIN','OPS_ADMIN','FINANCE_ADMIN','SYSTEM_ADMIN'] as const
export const roleCodes = [...managementRoles, 'TEACHER', 'STUDENT'] as const
export type WebRole = typeof roleCodes[number] | 'KIOSK'

export const isAdmin = (roles: readonly string[] = []) => managementRoles.some(role => roles.includes(role))
const operations = new Set('courses analytics checkin teacher-courses bookings waitlist dependents rooms sessions substitute-requests cohort-leaves session-series cohorts special-classes students teachers availability time-offs price-rules announcements claims notifications'.split(' '))
const financial = new Set('pay-rules payroll-runs payroll-statements accounting accounting-periods erp analytics reconciliation-runs refunds bank orders cards card-plans coupons ledger'.split(' '))
const system = new Set('users notifications claims audit-logs parallel migrations line settings waiver-templates'.split(' '))
export function canManage(roles: readonly string[], path: string, write = false, waive = false) {
  const resource = path.startsWith('/admin/') ? path.split('/')[2] : ''
  if (roles.includes('ADMIN')) return true
  if (path === '/admin/dashboard/summary' || (!write && path === '/admin/settings')) return isAdmin(roles)
  if (roles.includes('SYSTEM_ADMIN') && (path === '/ops/status' || system.has(resource))) return true
  if (waive) return roles.includes('FINANCE_ADMIN')
  if (roles.includes('FINANCE_ADMIN') && (financial.has(resource) || (!write && (
    ['/admin/students', '/admin/teachers', '/admin/courses', '/admin/cohorts'].includes(path) ||
    /^\/admin\/students\/[^/]+\/profile$/.test(path)
  )))) return true
  return roles.includes('OPS_ADMIN') && (operations.has(resource) || (!write && (path === '/admin/waiver-templates' || /^\/admin\/cards\/[^/]+\/freezes$/.test(path))) || path === '/admin/line/status' ||
    (write && ['/admin/orders', '/admin/orders/preview'].includes(path)))
}

const pageRoutes: Record<string, string[]> = {
  analytics: ['/admin/analytics/overview'], checkin: ['/admin/checkin/today'], settings: ['/admin/settings'], overview: ['/admin/dashboard/summary'], schedule: ['/admin/sessions'], programs: ['/admin/cohorts'],
  people: ['/admin/students', '/admin/users', '/admin/claims'], cards: ['/admin/cards'], orders: ['/admin/orders'],
  payroll: ['/admin/pay-rules'], accounting: ['/admin/accounting', '/admin/audit-logs'],
  erp: ['/admin/erp'], engagement: ['/admin/announcements', '/admin/line/status', '/admin/notifications'], migration: ['/admin/parallel'],
}
export function canOpenAdmin(roles: readonly string[], page: string) {
  if (!isAdmin(roles)) return false
  if (page === 'account') return true
  if (page === 'orders' && canManage(roles, '/admin/orders', true)) return true
  return pageRoutes[page]?.some(path => canManage(roles, path)) ?? false
}
