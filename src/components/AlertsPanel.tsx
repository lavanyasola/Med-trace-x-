import { useState } from 'react';
import {
  AlertOctagon,
  Bell,
  CheckCheck,
  Droplets,
  PackageCheck,
  QrCode,
  ShieldAlert,
  Thermometer,
  TriangleAlert,
  Truck,
} from 'lucide-react';
import type { AlertItem } from '../types/matrix.ts';

interface AlertsPanelProps {
  alerts: AlertItem[];
  onMarkRead: (id: number) => void;
  onMarkAllRead: () => void;
  onInspectBatch: (batchId: number) => void;
}

type AlertCategory = 'all' | 'recall_expiry' | 'qr' | 'telemetry' | 'stock_orders';

function classifyAlertCategory(alertType: string): AlertCategory {
  if (
    alertType === 'recall' ||
    alertType === 'expired' ||
    alertType.startsWith('expiry_')
  ) {
    return 'recall_expiry';
  }
  if (alertType === 'suspicious_qr' || alertType === 'duplicate_qr') {
    return 'qr';
  }
  if (alertType === 'temperature_violation' || alertType === 'humidity_violation') {
    return 'telemetry';
  }
  return 'stock_orders';
}

function getAlertBadgeLabel(alertType: string): string {
  const map: Record<string, string> = {
    recall: 'Recalled',
    expired: 'Expired',
    expiry_7: 'Expiring ≤7d',
    expiry_30: 'Expiring ≤30d',
    expiry_60: 'Expiring ≤60d',
    expiry_90: 'Expiring ≤90d',
    suspicious_qr: 'Suspicious QR',
    duplicate_qr: 'Duplicate QR',
    temperature_violation: 'Temp Violation',
    humidity_violation: 'Humidity Violation',
    low_stock: 'Low Stock',
    back_in_stock: 'Back in Stock',
    shipment_arriving: 'Shipment Arriving',
    reservation_update: 'Reservation / Order',
  };
  return map[alertType] ?? 'System Alert';
}

export function AlertsPanel({
  alerts,
  onMarkRead,
  onMarkAllRead,
  onInspectBatch,
}: AlertsPanelProps) {
  const [category, setCategory] = useState<AlertCategory>('all');
  const unreadCount = alerts.filter((a) => !a.isRead).length;

  const filtered = alerts.filter((a) =>
    category === 'all' ? true : classifyAlertCategory(a.alertType) === category,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-xs font-medium text-cyan-700">
            MedTraceX Real-Time Compliance, QR & Supply-Chain Notifications
          </div>
          <h1 className="mt-0.5 flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
            <span>Alerts & Safety Notifications</span>
            {unreadCount > 0 && (
              <span className="rounded-md bg-cyan-700 px-2 py-0.5 font-mono-tabular text-xs font-bold text-white">
                {unreadCount} Unread
              </span>
            )}
          </h1>
        </div>
        <button
          type="button"
          onClick={onMarkAllRead}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 self-start"
        >
          <CheckCheck className="h-4 w-4 text-cyan-700" />
          Mark All Read
        </button>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-200/70 p-1 w-fit">
        {(
          [
            ['all', `All (${alerts.length})`],
            ['recall_expiry', 'Recalls & Expiry'],
            ['qr', 'Suspicious & Duplicate QR'],
            ['telemetry', 'Temp & Humidity'],
            ['stock_orders', 'Stock, Shipments & Orders'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setCategory(key)}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              category === key
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500">
          No alerts in this category.
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {filtered.map((alert) => {
            const Icon =
              alert.alertType === 'temperature_violation'
                ? Thermometer
                : alert.alertType === 'humidity_violation'
                  ? Droplets
                  : alert.alertType === 'suspicious_qr' || alert.alertType === 'duplicate_qr'
                    ? QrCode
                    : alert.alertType === 'recall'
                      ? AlertOctagon
                      : alert.alertType === 'shipment_arriving'
                        ? Truck
                        : alert.alertType === 'back_in_stock' ||
                            alert.alertType === 'reservation_update'
                          ? PackageCheck
                          : alert.severity === 'critical'
                            ? ShieldAlert
                            : alert.severity === 'warning'
                              ? TriangleAlert
                              : Bell;
            return (
              <div
                key={alert.id}
                className={`flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between ${
                  alert.isRead ? 'bg-white' : 'bg-cyan-50/40'
                }`}
              >
                <div className="flex items-start gap-3.5">
                  <div
                    className={`mt-0.5 rounded-lg p-2 ${
                      alert.severity === 'critical'
                        ? 'bg-red-100 text-red-700'
                        : alert.severity === 'warning'
                          ? 'bg-amber-100 text-amber-700'
                          : 'bg-cyan-100 text-cyan-800'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                          alert.severity === 'critical'
                            ? 'bg-red-100 text-red-800'
                            : alert.severity === 'warning'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-cyan-100 text-cyan-800'
                        }`}
                      >
                        {getAlertBadgeLabel(alert.alertType)}
                      </span>
                      <span className="font-mono-tabular">
                        {new Date(alert.createdAt).toLocaleString('en-IN')}
                      </span>
                      {!alert.isRead && (
                        <span className="font-bold text-cyan-700">· Unread</span>
                      )}
                    </div>
                    <h3 className="mt-1 text-sm font-bold text-slate-900">{alert.title}</h3>
                    <p className="mt-0.5 text-xs text-slate-600">{alert.message}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {alert.batchId && (
                    <button
                      type="button"
                      onClick={() => onInspectBatch(alert.batchId!)}
                      className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-100"
                    >
                      Inspect Batch
                    </button>
                  )}
                  {!alert.isRead && (
                    <button
                      type="button"
                      onClick={() => onMarkRead(alert.id)}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Mark Read
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
