import type { ReactNode } from 'react'

/** A labelled row of mutually exclusive options */
export function Segmented<T extends string>({ name, legend, value, options, onChange }: {
  name: string
  legend: string
  value: T
  options: readonly { value: T, label: ReactNode, note?: string, disabled?: boolean, title?: string }[]
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="segmented">
      <legend>{legend}</legend>
      <div>
        {options.map(o => (
          <label key={o.value} title={o.title} className={o.disabled ? 'disabled' : undefined}>
            <input type="radio" name={name} checked={o.value === value} disabled={o.disabled} onChange={() => onChange(o.value)} />
            {o.label}
            {o.note && <small>{o.note}</small>}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
