import { useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Upload } from 'lucide-react'

export function Section({
  title,
  children,
  defaultOpen = true,
  right,
}: {
  title: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  right?: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={`section ${open ? 'open' : ''}`}>
      <header className="section-head">
        <button className="section-toggle" onClick={() => setOpen(!open)}>
          <ChevronDown size={14} className="chev" />
          <span>{title}</span>
        </button>
        {right}
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  defaultValue = 0,
  unit = '',
  hint,
  disabled,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  defaultValue?: number
  unit?: string
  hint?: string
  disabled?: boolean
}) {
  const pct = ((value - min) / (max - min)) * 100
  const zeroPct = ((Math.min(Math.max(defaultValue, min), max) - min) / (max - min)) * 100
  const lo = Math.min(pct, zeroPct)
  const hi = Math.max(pct, zeroPct)
  const decimals = step < 1 ? 1 : 0
  return (
    <div className={`slider ${disabled ? 'disabled' : ''}`} title={hint}>
      <div className="slider-head">
        <label onDoubleClick={() => onChange(defaultValue)}>{label}</label>
        <span className="slider-value">
          <input
            type="number"
            value={Number(value.toFixed(decimals))}
            step={step}
            min={min}
            max={max}
            disabled={disabled}
            onChange={(e) => {
              const v = Number(e.target.value)
              if (!Number.isNaN(v)) onChange(Math.min(max, Math.max(min, v)))
            }}
          />
          {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={{ ['--lo' as string]: `${lo}%`, ['--hi' as string]: `${hi}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(defaultValue)}
      />
    </div>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: ReactNode
  checked: boolean
  onChange: (v: boolean) => void
  hint?: string
}) {
  return (
    <label className="toggle" title={hint}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
      <span>{label}</span>
    </label>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  small,
}: {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  small?: boolean
}) {
  return (
    <div className={`segmented ${small ? 'small' : ''}`}>
      {options.map((o) => (
        <button
          key={o.value}
          className={o.value === value ? 'active' : ''}
          title={o.title}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="color-field">
      <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      <span>{label}</span>
      <code>{value}</code>
    </label>
  )
}

/** Click-to-browse and drag-and-drop area for image files. */
export function DropZone({
  onFile,
  onDropData,
  title,
  subtitle,
  compact,
  accept = 'image/*',
}: {
  onFile: (f: File) => void
  /** handles any drop (files or pictures dragged from a web page); falls back to onFile */
  onDropData?: (dt: DataTransfer) => void
  title: string
  subtitle?: string
  compact?: boolean
  /** file types offered by the file picker */
  accept?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div
      className={`dropzone ${over ? 'over' : ''} ${compact ? 'compact' : ''}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setOver(false)
        if (onDropData) return onDropData(e.dataTransfer)
        const f = e.dataTransfer.files?.[0]
        if (f) onFile(f)
      }}
    >
      <Upload size={compact ? 16 : 26} />
      <div>
        <strong>{title}</strong>
        {subtitle && <small>{subtitle}</small>}
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onFile(f)
          e.target.value = ''
        }}
      />
    </div>
  )
}

export function FileButton({
  onFile,
  children,
  className = 'btn',
  accept = 'image/*',
  title,
}: {
  onFile: (f: File) => void
  children: ReactNode
  className?: string
  accept?: string
  title?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button className={className} onClick={() => input.current?.click()} title={title}>
        {children}
      </button>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) onFile(f)
          e.target.value = ''
        }}
      />
    </>
  )
}
