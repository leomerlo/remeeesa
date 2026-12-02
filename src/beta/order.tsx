import { useState } from 'react'
import type { ReactElement } from 'react'
import { SelectField } from './fields'

// How a month's list is ordered: by when it happened, or by name.
//
// By date is what both screens always did, and it is right for reading a
// month -- what happened, in the order it happened. By name is for looking
// for one thing in particular when you already know what it is called,
// which is a different job and was not possible at all.
export type Order = 'fecha' | 'nombre'

function key(screen: string): string {
  return `remeeesa.orden.${screen}`
}

// localStorage, like the welcome and the cierre reminder: how somebody
// likes to read a list is a fact about their screen, not about the
// household, and it is not worth a field in Firestore and a rule to go
// with it. A browser with site data blocked simply starts on 'fecha'
// every time.
export function readOrder(screen: string): Order {
  try {
    if (typeof localStorage === 'undefined') return 'fecha'
    return localStorage.getItem(key(screen)) === 'nombre' ? 'nombre' : 'fecha'
  } catch {
    return 'fecha'
  }
}

export function saveOrder(screen: string, order: Order): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key(screen), order)
  } catch {
    // Nothing to do: the list is ordered either way, it just will not be
    // remembered next time.
  }
}

// Remembered per screen, because looking for a servicio by name and
// reading the month's gastos in order are different habits.
export function useOrder(screen: string): {
  readonly order: Order
  readonly setOrder: (next: Order) => void
} {
  const [order, set] = useState<Order>(() => readOrder(screen))
  return {
    order,
    setOrder: (next) => {
      saveOrder(screen, next)
      set(next)
    },
  }
}

// Alphabetical in Spanish: localeCompare with 'es' is what puts "ñ" after
// "n" and ignores the case and the accents, so "Ángel" sorts where a
// person looks for it rather than before everything else.
export function byName(left: string, right: string): number {
  return left.localeCompare(right, 'es', { sensitivity: 'base' })
}

export function OrderPicker({
  order,
  onChange,
  dateLabel,
}: {
  readonly order: Order
  readonly onChange: (next: Order) => void
  // "Fecha" on a gasto, "Vencimiento" on a servicio: the date each list is
  // actually about.
  readonly dateLabel: string
}): ReactElement {
  // The app's own field, not a control of its own. It first shipped as a
  // label on the left with two chips pushed to the right edge, which is a
  // pattern this app does not use anywhere else and put the question and
  // its answer at opposite ends of the screen. Per direct feedback: "esto
  // debería ser un dropdown y el ordenar por no estar en la otra punta,
  // seguí los patrones de usabilidad".
  return (
    <SelectField
      label="Ordenar por"
      value={order}
      onChange={(next) => onChange(next === 'nombre' ? 'nombre' : 'fecha')}
      options={[
        { value: 'fecha', label: dateLabel },
        { value: 'nombre', label: 'Nombre' },
      ]}
    />
  )
}
