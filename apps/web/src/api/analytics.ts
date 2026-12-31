export interface SeatTotals {
  total_capacity:number
  total_booked:number
  fill_rate_bps:number
}
export interface AttendanceTotals {
  total_attended:number
  total_no_show:number
  attendance_rate_bps:number
}
export interface AnalyticsReport {
  from:string
  to:string
  taipei_today:string
  summary: SeatTotals & AttendanceTotals & { total_sessions:number; completed_sessions:number; active_students_count:number; new_students_count:number; recognized_revenue_minor?:string; cash_in_minor?:string }
  top_courses: (SeatTotals & { course_id:string; course_name:string; category:string; course_type:string; session_count:number; total_attended:number; recognized_revenue_minor?:string })[]
  teacher_performance: (SeatTotals & AttendanceTotals & { teacher_id:string; teacher_name:string; session_count:number; completed_count:number })[]
  weekday_heatmap: (SeatTotals & { weekday:number; slot:'MORNING'|'AFTERNOON'|'EVENING'; session_count:number })[]
  churn_risk_students: { student_id:string; student_name:string; member_no:string|null; email:string; phone:string|null; balance_points:string; available_value_minor?:string; nearest_expiry:string|null; last_attended_at:string|null; days_since_last_visit:number }[]
}
export interface StudentStats {
  total_attended:number
  month_attended:number
  upcoming_count:number
  total_no_show:number
  active_streak_weeks:number
  favorite_course:{ id:string; name:string; attended_count:number } | null
  favorite_teacher:StudentStats['favorite_course']
  monthly_history:{ month:string; attended_count:number }[]
}
