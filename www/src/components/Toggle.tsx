import { Toggle as TkToggle, type ToggleProps } from 'tk-toggle'
import { Tooltip } from 'tk-tooltip'

/** `tk-toggle`'s row of options, with `tk-tooltip`'s tips */
export function Toggle<V extends string>(props: ToggleProps<V>) {
  return <TkToggle Tip={Tooltip} {...props} />
}
