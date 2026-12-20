import type { ReactNode } from 'react'

/** A labelled row of mutually exclusive options */
export function Segmented<T extends string>({ name, legend, value, options, onChange }: {
  name: string
  legend: string
  value: T
  options: readonly { value: T, label: ReactNode, note?: string }[]
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="segmented">
      <legend>{legend}</legend>
      <div>
        {options.map(o => (
          <label key={o.value}>
            <input type="radio" name={name} checked={o.value === value} onChange={() => onChange(o.value)} />
            {o.label}
            {o.note && <small>{o.note}</small>}
          </label>
        ))}
      </div>
    </fieldset>
  )
}
