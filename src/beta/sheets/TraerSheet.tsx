import { useQuery } from '@tanstack/react-query'
import { Check, Repeat } from 'lucide-react'
import { useState } from 'react'
import type { ReactElement } from 'react'
import { carryRecurrentes, listRecurrentesToCarry } from '@/lib/pendientes'
import type { RecurrenteToCarry } from '@/lib/pendientes'
import { Sheet } from '../Sheet'
import { useSave } from '../useSave'
import { Toggle } from '../fields'
import { formatAmount, monthName } from '../format'
import type { BetaSession } from '../data'

// "Traer del mes pasado": last month's bills as a checklist, copied into
// the month on screen only for the ones that are ticked.
//
// The v1 had this and the beta never did, which on the 1st of a month
// meant writing every servicio down again by hand. The domain behind it is
// the v1's own, unchanged -- including the two things it already learned:
// nothing carries on its own (doing it automatically left bills doubled),
// and *every* bill of last month is listed, not only the ones flagged
// recurring, because that flag is off by default and this is the one
// screen that could fix it.
export function TraerSheet({
  open,
  onClose,
  session,
  monthStart,
}: {
  readonly open: boolean
  readonly onClose: () => void
  readonly session: BetaSession
  readonly monthStart: Date
}): ReactElement | null {
  const householdId = session.householdId ?? ''
  const rows = useQuery({
    queryKey: ['beta', 'traer', householdId, monthStart.getTime()],
    enabled: open && householdId !== '',
    queryFn: () =>
      listRecurrentesToCarry({ db: session.db, householdId, monthStart }),
  })

  // Which rows the household flipped, not which are ticked: a bill the app
  // already knows repeats starts ticked and the rest start off, so this
  // holds only the exceptions and needs no syncing when the list arrives.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set())
  const save = useSave(onClose)

  const all = rows.data ?? []
  const ticked = (row: RecurrenteToCarry): boolean =>
    row.pendiente.recurring !== flipped.has(row.pendiente.id)
  const picked = all
    .filter((row) => !row.alreadyThere && ticked(row))
    .map((row) => row.pendiente)

  const previous = new Date(
    monthStart.getFullYear(),
    monthStart.getMonth() - 1,
    1,
  )

  const toggle = (id: string): void => {
    setFlipped((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  const says = (row: RecurrenteToCarry): string => {
    if (row.alreadyThere) return 'Ya está en este mes'
    if (row.pendiente.expectedAmount === null) return 'Sin monto todavía'
    return formatAmount(
      row.pendiente.expectedAmount,
      row.pendiente.currency ?? 'ARS',
    )
  }

  const group = (
    these: readonly RecurrenteToCarry[],
    label: string,
  ): ReactElement | null =>
    these.length === 0 ? null : (
      <div className="field">
        <span className="flabel">{label}</span>
        {these.map((row) => (
          <Toggle
            key={row.pendiente.id}
            k={row.pendiente.name}
            v={says(row)}
            checked={row.alreadyThere || ticked(row)}
            disabled={row.alreadyThere || save.saving}
            onChange={() => {
              toggle(row.pendiente.id)
            }}
          />
        ))}
      </div>
    )

  // The ones the app already knows repeat lead; the rest follow under
  // their own heading, there to be ticked rather than scrolled past.
  const repeat = all.filter((row) => row.pendiente.recurring)
  const rest = all.filter((row) => !row.pendiente.recurring)

  return (
    <Sheet
      title="Traer del mes pasado"
      open={open}
      onClose={onClose}
      footer={
        <div className="sheet-acts">
          <button
            className="btn btn-primary btn-block"
            type="button"
            disabled={save.saving || picked.length === 0}
            onClick={() => {
              save.run(() =>
                carryRecurrentes({
                  db: session.db,
                  householdId,
                  pendientes: picked,
                }),
              )
            }}
          >
            <Repeat />
            {picked.length === 0
              ? 'Elegí cuáles traer'
              : picked.length === 1
                ? 'Traer 1 servicio'
                : `Traer ${String(picked.length)} servicios`}
          </button>
          {save.failed === null ? null : (
            <p className="fproblem" role="alert">
              {save.failed}
            </p>
          )}
        </div>
      }
    >
      <p className="fnote">
        Elegí cuáles de {monthName(previous)} se repiten en{' '}
        {monthName(monthStart)}. Vienen con el mismo monto y el mismo día,
        como algo por pagar: el monto lo corregís cuando llegue.
      </p>
      {rows.isPending ? <p className="fnote">Buscando…</p> : null}
      {rows.isError ? (
        <p className="fproblem" role="alert">
          No pudimos leer el mes pasado. Probá de nuevo.
        </p>
      ) : null}
      {!rows.isPending && !rows.isError && all.length === 0 ? (
        <div className="card empty">
          <span className="tile" aria-hidden="true">
            <Check />
          </span>
          <h3>No hay nada en {monthName(previous)}</h3>
          <p className="hint">
            Cuando haya servicios anotados, acá los vas a poder traer al mes
            siguiente sin volver a escribirlos.
          </p>
        </div>
      ) : null}
      {group(repeat, 'Los que se repiten todos los meses')}
      {group(rest, 'Los demás de ese mes')}
    </Sheet>
  )
}
