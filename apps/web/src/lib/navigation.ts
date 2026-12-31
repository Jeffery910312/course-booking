import {
  Activity, BarChart3, Bell, BookOpen, Calendar, CalendarCheck, CircleUserRound, ClipboardCheck,
  CreditCard, FileSpreadsheet, FileUp, LayoutDashboard, ListChecks, Palette, ScanLine, Search, Sparkles, Users, Wallet,
} from 'lucide-vue-next'
import { canManage, canOpenAdmin } from './permissions'

export const navigation = {
  STUDENT: [
    { key: 'home', path: '/student', name: '首頁', icon: LayoutDashboard },
    { key: 'find', path: '/student/find', name: '找課程', icon: Search },
    { key: 'bookings', path: '/student/bookings', name: '我的預約', icon: CalendarCheck },
    { key: 'cards', path: '/student/cards', name: '我的課卡', icon: CreditCard },
    { key: 'account', path: '/student/account', name: '我的帳戶', icon: CircleUserRound },
  ],
  TEACHER: [
    { key: 'schedule', path: '/teacher', name: '課表', icon: Calendar },
    { key: 'attendance', path: '/teacher/attendance', name: '點名與完課', icon: ClipboardCheck },
    { key: 'stats', path: '/teacher/stats', name: '授課統計', icon: Activity },
    { key: 'pay', path: '/teacher/pay', name: '我的薪資', icon: Wallet },
    { key: 'account', path: '/teacher/account', name: '我的帳戶', icon: CircleUserRound },
  ],
  ADMIN: [
    { key: 'overview', path: '/admin', name: '營運總覽', icon: LayoutDashboard },
    { key: 'analytics', path: '/admin/analytics', name: '營運分析', icon: BarChart3 },
    { key: 'checkin', path: '/admin/checkin', name: '報到看板', icon: ScanLine },
    { key: 'schedule', path: '/admin/schedule', name: '課程與排班', icon: BookOpen },
    { key: 'programs', path: '/admin/programs', name: '期班與特別課', icon: Sparkles },
    { key: 'people', path: '/admin/people', name: '師生與認領', icon: Users },
    { key: 'cards', path: '/admin/cards', name: '課卡與點數', icon: CreditCard },
    { key: 'orders', path: '/admin/orders', name: '訂單與對帳', icon: ListChecks },
    { key: 'payroll', path: '/admin/payroll', name: '計薪與月結', icon: Wallet },
    { key: 'accounting', path: '/admin/accounting', name: '帳務安全', icon: Activity },
    { key: 'erp', path: '/admin/erp', name: 'ERP 報表', icon: FileSpreadsheet },
    { key: 'engagement', path: '/admin/engagement', name: '公告與 LINE', icon: Bell },
    { key: 'migration', path: '/admin/migration', name: 'Omcean 轉移', icon: FileUp },
    { key: 'settings', path: '/admin/settings', name: '品牌與設定', icon: Palette },
    { key: 'account', path: '/admin/account', name: '我的帳戶', icon: CircleUserRound },
  ],
}
export function adminNavigation(roles: readonly string[]) {
  return navigation.ADMIN.filter(item => canOpenAdmin(roles, item.key)).map(item => ({ ...item, name:
    item.key === 'people' && !canManage(roles, '/admin/students') ? '認領與帳號角色' :
    item.key === 'orders' && !canManage(roles, '/admin/orders') ? '現場代建單' :
    item.key === 'accounting' && !canManage(roles, '/admin/accounting') ? '稽核日誌' : item.name,
  }))
}
