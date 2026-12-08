import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { addDays, initials, parseISODate } from '../lib/format';
import type { Role } from '../lib/types';

type ButtonVariant = 'primary' | 'ghost' | 'danger' | 'lime';

export function Button({
  variant = 'primary',
  small = false,
  full = true,
  className = '',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  small?: boolean;
  full?: boolean;
}) {
  const classes = [
    'btn',
    `btn-${variant}`,
    small ? 'btn-sm' : '',
    full ? '' : 'btn-auto',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return <button type={type} className={classes} {...rest} />;
}

export function Card({
  children,
  tone,
  flat,
  className = '',
}: {
  children: ReactNode;
  tone?: 'accent' | 'warn' | 'gold';
  flat?: boolean;
  className?: string;
}) {
  const classes = ['card', tone ?? '', flat ? 'flat' : '', className].filter(Boolean).join(' ');
  return <div className={classes}>{children}</div>;
}

export function CardHead({
  title,
  sub,
  action,
}: {
  title: string;
  sub?: string;
  action?: ReactNode;
}) {
  return (
    <div className="card-head">
      <div className="grow">
        <div className="card-title">{title}</div>
        {sub ? <div className="card-sub">{sub}</div> : null}
      </div>
      {action}
    </div>
  );
}

export function Pill({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: 'in' | 'out' | 'maybe' | 'live' | 'dark';
}) {
  return <span className={`pill ${tone ?? ''}`}>{children}</span>;
}

export function RoleBadge({ role }: { role: Role }) {
  return <span className={`role-badge ${role}`}>{role}</span>;
}

export function Avatar({
  name,
  small,
  captain,
}: {
  name: string;
  small?: boolean;
  captain?: boolean;
}) {
  const classes = ['avatar', small ? 'sm' : '', captain ? 'captain' : ''].filter(Boolean).join(' ');
  return <div className={classes}>{initials(name)}</div>;
}

export function Stat({
  value,
  label,
  tone,
}: {
  value: ReactNode;
  label: string;
  tone?: 'in' | 'out' | 'maybe';
}) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

export function Progress({ value, max }: { value: number; max: number }) {
  const pct = max <= 0 ? 0 : Math.min(100, Math.round((value / max) * 100));
  return (
    <div className="progress" role="progressbar" aria-valuenow={value} aria-valuemax={max}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Banner({
  tone,
  children,
}: {
  tone?: 'warn' | 'info';
  children: ReactNode;
}) {
  return <div className={`banner ${tone ?? ''}`}>{children}</div>;
}

export function EmptyState({
  icon = '🏏',
  title,
  text,
  action,
}: {
  icon?: string;
  title: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <div style={{ fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>{title}</div>
      {text ? <div>{text}</div> : null}
      {action ? <div style={{ marginTop: 14 }}>{action}</div> : null}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className ?? ''}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`select ${props.className ?? ''}`} />;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`textarea ${props.className ?? ''}`} />;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T | null;
  options: { value: T; label: string; sub?: string; tone?: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="segmented">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          disabled={disabled}
          className={`seg-btn ${option.tone ?? ''} ${value === option.value ? 'on' : ''}`}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.sub ? <small>{option.sub}</small> : null}
        </button>
      ))}
    </div>
  );
}

export function Sheet({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose} role="presentation">
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="row-between" style={{ marginBottom: 14 }}>
          <div className="card-title">{title}</div>
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Spinner() {
  return <div className="spinner" />;
}

export function LoadingScreen({ message = 'Loading TURF XI…' }: { message?: string }) {
  return (
    <div className="loading-screen">
      <Spinner />
      <div>{message}</div>
    </div>
  );
}

const WEEK_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Monday–Saturday strip for the match week. */
export function WeekStrip({ weekStart, today }: { weekStart: string; today: string }) {
  return (
    <div className="week-strip">
      {WEEK_DAYS.map((day, index) => {
        const date = addDays(weekStart, index);
        const isToday = date === today;
        const isPast = date < today;
        return (
          <div
            key={day}
            className={`day ${isToday ? 'today' : ''} ${isPast && !isToday ? 'done' : ''}`}
          >
            {day}
            <b>{parseISODate(date).getDate()}</b>
          </div>
        );
      })}
    </div>
  );
}
