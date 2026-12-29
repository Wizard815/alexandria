// The session audit log (librarian features/auditlog): the GM's Audit log page, its World settings section, the server
// admin's Problem reports page (every world), and the reporter that sends errors in anyone's app (GM or player) to the log.
import { lazy } from 'react';
import type { WebFeature } from '../registry.ts';
import AppErrorReporter from './reporter.tsx';
const AuditLogPage = lazy(() => import('./AuditLogPage.tsx'));
const AuditLogSettings = lazy(() => import('./AuditLogSettings.tsx'));
const AdminReports = lazy(() => import('./AdminReports.tsx'));

const feature: WebFeature = {
  id: 'auditlog',
  gmRoutes: [{ path: 'audit-log', element: <AuditLogPage /> }],
  gmNav: [{ to: 'audit-log' }],
  adminRoutes: [{ path: 'problem-reports', element: <AdminReports /> }],
  adminNav: [{ to: 'problem-reports', label: 'Problem reports' }],
  settings: { title: 'Session audit log', component: AuditLogSettings },
  overlay: AppErrorReporter,
};
export default feature;
