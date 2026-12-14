import { cuotasOf, resumenChanges, resumenIdFor } from './cuotas'
import type { ResumenChange } from './cuotas'
import type { CardPurchase } from './types'

// Finding consumos whose cuotas are not where the consumo says they are.
//
// For a while the Firestore adapter wrote a consumo with its resumenShift
// and placed its cuotas without it, so the document claimed one Resumen and
// the money sat in another, a month earlier. The write paths are fixed;
// what they already wrote is not, and re-saving cannot fix it: an edit
// computes where the cuotas are from the document, which is exactly the
// part that is right -- so it subtracts the money from Resúmenes that never
// held it and makes a second Resumen wrong.
//
// It is repairable without guessing, though. A consumo stores everything
// that decides where its cuotas belong (total, cuotas, date, currency,
// shift), and each Resumen lists the consumos it holds. So the placement
// the document asks for is computable, the placement on disk is readable,
// and when they differ the money only has to be moved from the second to
// the first.

// How far from the document's own shift the cuotas were actually written.
// Only a whole-block offset is searched for, which is the only thing the
// bug could produce: every cuota moved by the same number of months.
const SEARCHED_SHIFTS = [0, 1, 2, -1, -2] as const

export type Placement = {
  // Ids of the Resúmenes that currently list this consumo.
  readonly resumenIds: readonly string[]
}

function resumenIdsFor(purchase: CardPurchase, resumenShift: number) {
  return cuotasOf({
    total: purchase.total,
    cuotas: purchase.cuotas,
    purchaseDate: purchase.purchaseDate,
    resumenShift,
  }).map((cuota) =>
    resumenIdFor(purchase.cardId, cuota.monthStart, purchase.currency),
  )
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const left = [...a].sort()
  const right = [...b].sort()
  return left.every((id, index) => id === right[index])
}

export type Misplacement = {
  readonly purchase: CardPurchase
  // The shift the cuotas were actually written with.
  readonly actualShift: number
  // The shift the document asks for, which is where they belong.
  readonly expectedShift: number
}

// Null when the consumo is where it says it is, or when its cuotas are
// scattered in a way no single offset explains -- that is not this bug and
// moving them as a block would make it worse, so it is left alone and
// reported rather than touched.
export function misplacementOf(
  purchase: CardPurchase,
  placement: Placement,
): Misplacement | null {
  const expectedShift = purchase.resumenShift ?? 0
  const expected = resumenIdsFor(purchase, expectedShift)
  if (sameIds(expected, placement.resumenIds)) {
    return null
  }
  for (const offset of SEARCHED_SHIFTS) {
    const candidate = expectedShift + offset
    if (candidate === expectedShift) continue
    if (sameIds(resumenIdsFor(purchase, candidate), placement.resumenIds)) {
      return { purchase, actualShift: candidate, expectedShift }
    }
  }
  return null
}

// A consumo whose cuotas are somewhere no single offset explains. Reported
// so it is visible rather than silently skipped, but never moved
// automatically.
export function isUnexplained(
  purchase: CardPurchase,
  placement: Placement,
): boolean {
  const expected = resumenIdsFor(purchase, purchase.resumenShift ?? 0)
  if (sameIds(expected, placement.resumenIds)) return false
  return misplacementOf(purchase, placement) === null
}

// What moving the cuotas back costs each Resumen -- the same shape an edit
// produces, so the adapter applies it with the machinery it already has.
export function repairChanges(
  misplacement: Misplacement,
): readonly ResumenChange[] {
  const { purchase } = misplacement
  const source = {
    cardId: purchase.cardId,
    total: purchase.total,
    cuotas: purchase.cuotas,
    purchaseDate: purchase.purchaseDate,
    currency: purchase.currency,
  }
  return resumenChanges(
    { ...source, resumenShift: misplacement.actualShift },
    { ...source, resumenShift: misplacement.expectedShift },
  )
}

// Which Resúmenes the consumo currently sits in, from the Resúmenes
// themselves -- the one place that says where the money really is.
export function placementFrom(
  purchaseId: string,
  resumenes: readonly {
    readonly id: string
    readonly purchaseIds?: readonly string[] | undefined
  }[],
): Placement {
  return {
    resumenIds: resumenes
      .filter((resumen) => (resumen.purchaseIds ?? []).includes(purchaseId))
      .map((resumen) => resumen.id),
  }
}

export type Scan = {
  // Consumos whose cuotas can be moved back, with where they are now.
  readonly misplaced: readonly Misplacement[]
  // Consumos with a cuota in a Resumen already paid. The money is out the
  // door, so nothing is moved: unpaying that Resumen comes first.
  readonly locked: readonly CardPurchase[]
  // Consumos whose cuotas are somewhere no single offset explains. Listed
  // so they are visible, never moved.
  readonly unexplained: readonly CardPurchase[]
}

// Everything the repair screen needs, from the consumos and the Resúmenes
// that list them. Pure: the screen fetches, this decides.
export function scanPlacements(input: {
  readonly purchases: readonly CardPurchase[]
  readonly resumenes: readonly {
    readonly id: string
    readonly purchaseIds?: readonly string[] | undefined
  }[]
}): Scan {
  const misplaced: Misplacement[] = []
  const locked: CardPurchase[] = []
  const unexplained: CardPurchase[] = []
  for (const purchase of input.purchases) {
    const pending = placementFrom(purchase.id, input.resumenes)
    // A paid Resumen is not in the list the screen reads, so without this a
    // consumo with a cuota in one looks scattered when it is simply half
    // out of view. The consumo names them itself.
    const placement: Placement = {
      resumenIds: [
        ...new Set([...pending.resumenIds, ...purchase.paidResumenIds]),
      ],
    }
    const found = misplacementOf(purchase, placement)
    if (found === null) {
      if (isUnexplained(purchase, placement)) unexplained.push(purchase)
      continue
    }
    // Repairable in principle, but one of its cuotas is in a Resumen that
    // was already paid: that money is out the door, so nothing moves.
    if (purchase.paidResumenIds.length > 0) locked.push(purchase)
    else misplaced.push(found)
  }
  return { misplaced, locked, unexplained }
}
