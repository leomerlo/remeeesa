import { AlertTriangle, Check, Lock } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { useQuery } from '@tanstack/react-query'
import { scanPlacements } from '@/lib/cards'
import type { CardPurchase, Misplacement } from '@/lib/cards'
import { Sheet } from '../Sheet'
import { useSave } from '../useSave'
import { formatDate } from '@/lib/format'
import { formatAmount, monthName } from '../format'
import type { BetaSession } from '../data'

// Putting back the cuotas that were written into the wrong month.
//
// For a while two write paths saved a consumo with the month it belongs to
// and placed its cuotas a month earlier, so the line vanished from the
// Resumen that held the money. Both are fixed; what they already wrote is
// not, and an ordinary edit cannot undo it -- an edit works out where the
// cuotas are from the consumo, which is the half that is right, so it
// takes the money out of Resúmenes that never had it.
//
// Nothing here guesses. A consumo stores everything that decides where its
// cuotas go and every Resumen lists the consumos it holds, so the two can
// simply be compared. And nothing is written until the household has read
// the list and pressed the button: same shape as the importer's review,
// for the same reason -- her words, "yo cuando agrego, edito o elimino, lo
// hago a conciencia".

export function useMisplacedCuotas(session: BetaSession) {
  const householdId = session.householdId ?? null
  return useQuery({
    queryKey: ['beta', 'reubicar', householdId],
    enabled: householdId !== null,
    queryFn: async () => {
      const id = householdId as string
      const [pendientes, cards] = await Promise.all([
        session.db.listPendientes({ householdId: id }),
        session.db.listCards({ householdId: id }),
      ])
      // Only Resúmenes carry cuotas, and only pending ones can be touched.
      const resumenes = pendientes.filter(
        (pendiente) => (pendiente.purchaseIds ?? []).length > 0,
      )
      const purchaseIds = [
        ...new Set(resumenes.flatMap((resumen) => resumen.purchaseIds ?? [])),
      ]
      if (purchaseIds.length === 0) {
        return { misplaced: [], locked: [], unexplained: [] }
      }
      const purchases = await session.db.getCardPurchases({
        householdId: id,
        purchaseIds,
      })
      return scanPlacements({
        purchases: purchases.filter(
          (purchase): purchase is CardPurchase => purchase !== null,
        ),
        resumenes,
        cards,
      })
    },
  })
}

function monthOf(purchase: CardPurchase, shift: number): string {
  // The Resumen the first cuota lands in: the purchase's month plus the
  // shift plus one, since a consumo is billed the month after it is made.
  return monthName(
    new Date(
      purchase.purchaseDate.getFullYear(),
      purchase.purchaseDate.getMonth() + shift + 1,
      1,
    ),
  )
}

function Row({
  misplacement,
}: {
  readonly misplacement: Misplacement
}): ReactElement {
  const { purchase, storedShift, expectedShift } = misplacement
  return (
    <li className="irow">
      <div className="irow-head">
        <span className="irow-name">{purchase.name}</span>
        <span className="irow-amt">
          {formatAmount(purchase.total, purchase.currency)}
        </span>
      </div>
      <p className="irow-why">
        Comprado el {formatDate(purchase.purchaseDate)}
        {purchase.cuotas > 1 ? `, en ${String(purchase.cuotas)} cuotas` : ''}.
      </p>
      <p className="irow-why">
        {misplacement.reason === 'cierre'
          ? 'Por esa fecha y el cierre de la tarjeta va al resumen de '
          : 'Su plata quedó en otro resumen. Va al de '}
        <b>{monthOf(purchase, expectedShift)}</b>
        {expectedShift === storedShift
          ? ''
          : `, no al de ${monthOf(purchase, storedShift)}`}
        .
      </p>
    </li>
  )
}

function Blocked({
  purchases,
  title,
  note,
}: {
  readonly purchases: readonly CardPurchase[]
  readonly title: string
  readonly note: string
}): ReactElement | null {
  if (purchases.length === 0) return null
  return (
    <div className="field">
      <span className="flabel">{title}</span>
      <ul className="irows">
        {purchases.map((purchase) => (
          <li className="irow irow-dup" key={purchase.id}>
            <div className="irow-head">
              <Lock aria-hidden />
              <span className="irow-name">{purchase.name}</span>
              <span className="irow-amt">
                {formatAmount(purchase.total, purchase.currency)}
              </span>
            </div>
            <p className="irow-why">
              Comprado el {formatDate(purchase.purchaseDate)}.
            </p>
          </li>
        ))}
      </ul>
      <p className="fnote">{note}</p>
    </div>
  )
}

export function ReubicarSheet({
  open,
  onClose,
  session,
}: {
  readonly open: boolean
  readonly onClose: () => void
  readonly session: BetaSession
}): ReactElement | null {
  const scan = useMisplacedCuotas(session)
  const [done, setDone] = useState<number | null>(null)
  const householdId = session.householdId ?? null
  // In a ref, not state: useSave's callback fires after the write, and a
  // state setter from this render would still read the old count there.
  const moved = useRef(0)
  const save = useSave(() => {
    setDone(moved.current)
  })

  const repair = (): void => {
    const id = householdId
    if (id === null) return
    const misplaced = scan.data?.misplaced ?? []
    moved.current = misplaced.length
    save.run(async () => {
      // One at a time, each its own transaction: a Resumen that turns out
      // to be paid stops that consumo, not the rest.
      for (const misplacement of misplaced) {
        await session.db.repairCardPurchasePlacement({
          householdId: id,
          purchaseId: misplacement.purchase.id,
          cardId: misplacement.purchase.cardId,
          resumenCategoryId: misplacement.purchase.categoryId,
          actualShift: misplacement.actualShift,
          correctShift: misplacement.expectedShift,
        })
      }
    })
  }

  if (!open) return null

  const misplaced = scan.data?.misplaced ?? []
  const locked = scan.data?.locked ?? []
  const unexplained = scan.data?.unexplained ?? []

  return (
    <Sheet
      title="Cuotas en el mes equivocado"
      open={open}
      onClose={onClose}
      footer={
        done !== null || misplaced.length === 0 ? (
          <button
            className="btn btn-primary btn-block"
            type="button"
            onClick={onClose}
          >
            Listo
          </button>
        ) : (
          <>
            <button
              className="btn btn-secondary btn-wide"
              type="button"
              onClick={onClose}
            >
              Cancelar
            </button>
            <button
              className="btn btn-primary btn-wide"
              type="button"
              disabled={save.saving}
              onClick={repair}
            >
              {save.saving
                ? 'Reacomodando…'
                : `Reacomodar ${String(misplaced.length)}`}
            </button>
          </>
        )
      }
    >
      {scan.isPending ? <p>Revisando los consumos…</p> : null}
      {scan.isError ? <p>No se pudo revisar. Probá de nuevo.</p> : null}
      {save.failed === null ? null : (
        <p className="card alert alert-warn">
          <span className="tile" aria-hidden="true">
            <AlertTriangle />
          </span>
          {save.failed}
        </p>
      )}
      {done !== null ? (
        <p className="card alert alert-ok">
          <span className="tile" aria-hidden="true">
            <Check />
          </span>
          Listo:{' '}
          {done === 1
            ? 'se reacomodó 1 consumo'
            : `se reacomodaron ${String(done)} consumos`}
          .
        </p>
      ) : null}

      {done === null && !scan.isPending && misplaced.length === 0 ? (
        <p className="card alert alert-ok">
          <span className="tile" aria-hidden="true">
            <Check />
          </span>
          Las cuotas de todos tus consumos están en el mes que corresponde.
        </p>
      ) : null}

      {done === null && misplaced.length > 0 ? (
        <div className="field">
          <span className="flabel">
            {misplaced.length === 1
              ? '1 consumo para reacomodar'
              : `${String(misplaced.length)} consumos para reacomodar`}
          </span>
          <ul className="irows">
            {misplaced.map((misplacement) => (
              <Row key={misplacement.purchase.id} misplacement={misplacement} />
            ))}
          </ul>
          <p className="fnote">
            El consumo no cambia: lo único que se mueve son sus cuotas, al mes
            que el consumo ya dice. Los totales de cada resumen se ajustan
            solos. Todavía no se guardó nada.
          </p>
        </div>
      ) : null}

      <Blocked
        purchases={locked}
        title="No se tocan: el resumen ya está pagado"
        note="La plata ya salió. Si querés moverlos, primero hay que despagar ese resumen."
      />
      <Blocked
        purchases={unexplained}
        title="Para mirar a mano"
        note="Las cuotas de estos no siguen un patrón que la app pueda deshacer sola, así que no los toca."
      />
    </Sheet>
  )
}
