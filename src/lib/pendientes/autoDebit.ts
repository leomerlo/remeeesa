import type { Pendiente } from './types'
import { isOverdue } from '@/lib/format'

// Whether the app settles this bill on its own, with nobody pressing
// anything.
//
// Two answers decide it. Auto-debit means the household does not pay the
// bill -- the bank takes it on the due date, so the money is gone whether
// or not anyone opened the app. And an amount has to be known: a bill
// with none is deliberately left alone, because there is no figure to
// record and recording one would be inventing it. That one stays in "Por
// pagar", wearing its badge, until someone fills the amount in.
//
// The screens ask this to decide whether to offer "Ya lo pagué" at all.
// Per direct feedback -- "si yo pago con tarjeta, ¿por qué tengo ya lo
// pagué? si es la tarjeta, ya está, no tengo que marcar nada" -- a bill
// that settles itself must not wear a button that reads as a chore. If
// the bank ends up charging it on another day, what that costs is the
// Resumen it lands in, and that is what Tarjetas → Revisar is for.
export function settlesItself(pendiente: Pendiente): boolean {
  return pendiente.autoDebit && pendiente.expectedAmount !== null
}

// Which auto-debit bills the bank has already taken money for, and the app
// has not recorded yet.
export function autoDebitsToSettle(
  pendientes: readonly Pendiente[],
  now: Date = new Date(),
): readonly Pendiente[] {
  return pendientes.filter(
    (pendiente) =>
      settlesItself(pendiente) &&
      pendiente.status === 'pending' &&
      isOverdue(pendiente.dueDate, now),
  )
}
