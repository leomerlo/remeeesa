import { readFileSync } from 'node:fs'
import { initializeTestEnvironment } from '@firebase/rules-unit-testing'
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc, updateDoc, Timestamp } from 'firebase/firestore'
import type { Firestore } from 'firebase/firestore'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { cuotasOf, resumenIdFor } from '@/lib/cards/cuotas'
import { misplacementOf, placementFrom } from '@/lib/cards/repair'
import { createFirestoreHouseholdsDb } from './firestoreHouseholdsDb'
import type { HouseholdsDb } from './types'

// Cuota placement, through the real Firestore adapter.
//
// Every other test of this runs against the in-memory adapter, which builds
// a purchase's cuotas from the purchase object it just made -- so the two
// can never disagree there. The Firestore adapter built that list by hand
// in two places and left resumenShift out of it, so the purchase document
// said it belonged to one Resumen while its cuotas were written into
// another, a month earlier. The line vanished from the Resumen that held
// the money. Nothing caught it: it is not a rules problem, and the memory
// adapter cannot have it.
//
// So these tests drive the adapter the app actually ships, against a live
// emulator, and assert the one invariant that bug broke: a purchase's
// cuotas land in the Resumen its own resumenShift points at, and in no
// other.

// The adapter asks Firebase Auth who is signed in. The emulator harness
// hands out a Firestore with no auth configured at all, and signing in for
// real is the e2e suite's job -- here the caller's identity is fixture, not
// subject, so it is stubbed to the member the fixture writes.
vi.mock('firebase/auth', () => ({
  getAuth: () => ({
    currentUser: { uid: 'user-1' },
    authStateReady: async () => {},
  }),
}))

const PROJECT_ID = 'remeeesa-cuotas'
const ME = 'user-1'
const HOUSEHOLD = 'household-1'
const CATEGORY = 'cat-1'
const RESUMEN_CATEGORY = 'cat-tarjeta'

// Bought on the 30th of a month whose cierre is the 30th: the day of the
// cierre already counts for the next Resumen, so this is shift 1 -- the
// case both broken paths got wrong.
const CLOSING_DAY = 30
const PURCHASE_DATE = new Date(2026, 10, 30)
const CLOSINGS = { '2026-11': CLOSING_DAY }

let testEnv: RulesTestEnvironment

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  })
})

afterAll(async () => {
  await testEnv.cleanup()
})

beforeEach(async () => {
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore()
    await setDoc(doc(db, 'households', HOUSEHOLD), {
      name: 'Casa',
      monthly_budget: 1000,
      created_at: Timestamp.now(),
    })
    await setDoc(doc(db, 'household_members', ME), {
      household_id: HOUSEHOLD,
      display_name: 'Ada',
      joined_at: Timestamp.now(),
    })
    for (const id of [CATEGORY, RESUMEN_CATEGORY]) {
      await setDoc(doc(db, 'categories', id), {
        household_id: HOUSEHOLD,
        name: id,
        color: '#4e4c56',
        monthly_budget: 0,
        created_at: Timestamp.now(),
      })
    }
  })
})

function appDb(): HouseholdsDb {
  return createFirestoreHouseholdsDb(
    testEnv.authenticatedContext(ME).firestore() as unknown as Firestore,
  )
}

async function cardWithClosing(db: HouseholdsDb) {
  const card = await db.createCard({
    householdId: HOUSEHOLD,
    name: 'Visa',
    kind: 'credito',
    currency: 'ARS',
    brand: 'visa',
  })
  await db.setCardClosings({
    householdId: HOUSEHOLD,
    cardId: card.id,
    closings: CLOSINGS,
  })
  return card
}

// Where each cuota of this purchase belongs, by the purchase's own shift.
function resumenIdsFor(
  cardId: string,
  total: number,
  cuotas: number,
  purchaseDate: Date,
  resumenShift: number,
): readonly string[] {
  return cuotasOf({ total, cuotas, purchaseDate, resumenShift }).map((cuota) =>
    resumenIdFor(cardId, cuota.monthStart),
  )
}

// Every Resumen the purchase would have landed in with the shift dropped --
// the exact wrong months the bug wrote into.
function resumenIdsWithoutShift(
  cardId: string,
  total: number,
  cuotas: number,
  purchaseDate: Date,
): readonly string[] {
  return resumenIdsFor(cardId, total, cuotas, purchaseDate, 0)
}

async function assertCuotasLandedOn(
  db: HouseholdsDb,
  expected: readonly string[],
  wrong: readonly string[],
) {
  for (const id of expected) {
    const resumen = await db.getPendiente({
      householdId: HOUSEHOLD,
      pendienteId: id,
    })
    expect(resumen, `no Resumen at ${id}`).not.toBeNull()
  }
  for (const id of wrong) {
    if (expected.includes(id)) continue
    const resumen = await db.getPendiente({
      householdId: HOUSEHOLD,
      pendienteId: id,
    })
    expect(resumen, `a cuota landed in ${id}, a month too early`).toBeNull()
  }
}

describe('cuotas land in the Resumen the purchase points at', () => {
  it('for a purchase booked on the cierre', async () => {
    const db = appDb()
    const card = await cardWithClosing(db)

    const purchase = await db.createCardPurchase({
      householdId: HOUSEHOLD,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      name: 'Bazar',
      total: 43100,
      cuotas: 3,
      purchaseDate: PURCHASE_DATE,
      comments: '',
      currency: 'ARS',
      resumenShift: 1,
    })

    expect(purchase.resumenShift).toBe(1)
    await assertCuotasLandedOn(
      db,
      resumenIdsFor(card.id, 43100, 3, PURCHASE_DATE, 1),
      resumenIdsWithoutShift(card.id, 43100, 3, PURCHASE_DATE),
    )
  })

  it('for a bill paid with the card on the cierre', async () => {
    const db = appDb()
    const card = await cardWithClosing(db)

    const pendiente = await db.createPendiente({
      householdId: HOUSEHOLD,
      categoryId: CATEGORY,
      name: 'Swiss Medical',
      dueDate: PURCHASE_DATE,
      expectedAmount: 120000,
    })

    const { purchase } = await db.markPendientePaidWithCard({
      householdId: HOUSEHOLD,
      pendienteId: pendiente.id,
      cardId: card.id,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      finalAmount: 120000,
      cuotas: 1,
      paymentDate: PURCHASE_DATE,
      currency: 'ARS',
      resumenShift: 1,
    })

    expect(purchase.resumenShift).toBe(1)
    await assertCuotasLandedOn(
      db,
      resumenIdsFor(card.id, 120000, 1, PURCHASE_DATE, 1),
      resumenIdsWithoutShift(card.id, 120000, 1, PURCHASE_DATE),
    )
  })

  it('for a purchase whose shift changes when the cierre is loaded', async () => {
    const db = appDb()
    const card = await db.createCard({
      householdId: HOUSEHOLD,
      name: 'Visa',
      kind: 'credito',
      currency: 'ARS',
      brand: 'visa',
    })

    // Booked before the card had a cierre, so it starts unshifted.
    const purchase = await db.createCardPurchase({
      householdId: HOUSEHOLD,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      name: 'Cabify',
      total: 9000,
      cuotas: 2,
      purchaseDate: PURCHASE_DATE,
      comments: '',
      currency: 'ARS',
      resumenShift: 0,
    })
    expect(purchase.resumenShift).toBe(0)

    // This is the path the cierre form drives -- the one that reported
    // moving consumos and moved none.
    const moved = await db.updateCardPurchase({
      householdId: HOUSEHOLD,
      purchaseId: purchase.id,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      name: 'Cabify',
      total: 9000,
      cuotas: 2,
      purchaseDate: PURCHASE_DATE,
      comments: '',
      currency: 'ARS',
      resumenShift: 1,
    })

    expect(moved.resumenShift).toBe(1)
    await assertCuotasLandedOn(
      db,
      resumenIdsFor(card.id, 9000, 2, PURCHASE_DATE, 1),
      resumenIdsWithoutShift(card.id, 9000, 2, PURCHASE_DATE),
    )
  })
})

// What the repair is for: the consumos the broken write paths already
// wrote. The document names one Resumen, the money sits in another -- and
// an ordinary edit cannot move it back, because an edit works out where the
// cuotas are from the document, which is the half that is right.
describe('repairing a consumo whose cuotas were left behind', () => {
  // Writes exactly the state the bug left: cuotas placed unshifted, the
  // document saying they are shifted. Rules off, because this is the
  // fixture -- the app can no longer produce it.
  async function leaveCuotasBehind(purchaseId: string) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'card_purchases', purchaseId), {
        resumen_shift: 1,
      })
    })
  }

  async function resumenAmount(
    db: HouseholdsDb,
    id: string,
  ): Promise<number | null> {
    const resumen = await db.getPendiente({
      householdId: HOUSEHOLD,
      pendienteId: id,
    })
    return resumen?.estimatedAmount ?? null
  }

  it('moves the money to the month the consumo names', async () => {
    const db = appDb()
    const card = await cardWithClosing(db)

    const purchase = await db.createCardPurchase({
      householdId: HOUSEHOLD,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      name: 'Swiss Medical',
      total: 120000,
      cuotas: 1,
      purchaseDate: PURCHASE_DATE,
      comments: '',
      currency: 'ARS',
      resumenShift: 0,
    })
    await leaveCuotasBehind(purchase.id)

    const wrong = resumenIdsFor(card.id, 120000, 1, PURCHASE_DATE, 0)[0]!
    const right = resumenIdsFor(card.id, 120000, 1, PURCHASE_DATE, 1)[0]!
    expect(await resumenAmount(db, wrong)).toBe(120000)
    expect(await resumenAmount(db, right)).toBeNull()

    // What the screen does: read where the cuotas are, off the Resúmenes.
    const stored = (
      await db.getCardPurchases({
        householdId: HOUSEHOLD,
        purchaseIds: [purchase.id],
      })
    )[0]!
    const placement = placementFrom(purchase.id, [
      {
        id: wrong,
        purchaseIds: (
          await db.getPendiente({
            householdId: HOUSEHOLD,
            pendienteId: wrong,
          })
        )?.purchaseIds,
      },
    ])
    const found = misplacementOf(stored, placement)
    expect(found?.actualShift).toBe(0)
    expect(found?.expectedShift).toBe(1)

    await db.repairCardPurchasePlacement({
      householdId: HOUSEHOLD,
      purchaseId: purchase.id,
      cardId: card.id,
      resumenCategoryId: RESUMEN_CATEGORY,
      actualShift: found!.actualShift,
      correctShift: found!.expectedShift,
    })

    expect(await resumenAmount(db, right)).toBe(120000)
    // The Resumen it left had nothing else in it, so it is gone rather
    // than sitting there at zero.
    expect(await resumenAmount(db, wrong)).toBeNull()
  })

  it('leaves the consumo itself untouched', async () => {
    const db = appDb()
    const card = await cardWithClosing(db)

    const purchase = await db.createCardPurchase({
      householdId: HOUSEHOLD,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      name: 'Bazar',
      total: 43100,
      cuotas: 3,
      purchaseDate: PURCHASE_DATE,
      comments: '',
      currency: 'ARS',
      resumenShift: 0,
    })
    await leaveCuotasBehind(purchase.id)

    await db.repairCardPurchasePlacement({
      householdId: HOUSEHOLD,
      purchaseId: purchase.id,
      cardId: card.id,
      resumenCategoryId: RESUMEN_CATEGORY,
      actualShift: 0,
      correctShift: 1,
    })

    const after = (
      await db.getCardPurchases({
        householdId: HOUSEHOLD,
        purchaseIds: [purchase.id],
      })
    )[0]!
    expect(after.name).toBe('Bazar')
    expect(after.total).toBe(43100)
    expect(after.cuotas).toBe(3)
    expect(after.resumenShift).toBe(1)
    // The same day; the adapter stores expense dates at midday, so the
    // instants differ by twelve hours and only the date is meaningful.
    expect(after.purchaseDate.getFullYear()).toBe(PURCHASE_DATE.getFullYear())
    expect(after.purchaseDate.getMonth()).toBe(PURCHASE_DATE.getMonth())
    expect(after.purchaseDate.getDate()).toBe(PURCHASE_DATE.getDate())

    // And the cuotas are where the document says, in no earlier month.
    await assertCuotasLandedOn(
      db,
      resumenIdsFor(card.id, 43100, 3, PURCHASE_DATE, 1),
      resumenIdsWithoutShift(card.id, 43100, 3, PURCHASE_DATE),
    )
  })

  it('refuses to touch cuotas in a Resumen already paid', async () => {
    const db = appDb()
    const card = await cardWithClosing(db)

    const purchase = await db.createCardPurchase({
      householdId: HOUSEHOLD,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      name: 'Cabify',
      total: 9000,
      cuotas: 1,
      purchaseDate: PURCHASE_DATE,
      comments: '',
      currency: 'ARS',
      resumenShift: 0,
    })
    await leaveCuotasBehind(purchase.id)

    const wrong = resumenIdsFor(card.id, 9000, 1, PURCHASE_DATE, 0)[0]!
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'pendientes', wrong), {
        status: 'paid',
      })
    })

    await expect(
      db.repairCardPurchasePlacement({
        householdId: HOUSEHOLD,
        purchaseId: purchase.id,
        cardId: card.id,
        resumenCategoryId: RESUMEN_CATEGORY,
        actualShift: 0,
        correctShift: 1,
      }),
    ).rejects.toThrow()

    // Nothing moved: a paid Resumen is money already out the door.
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const snap = await getDoc(doc(context.firestore(), 'pendientes', wrong))
      expect(snap.data()?.estimated_amount).toBe(9000)
    })
  })
})

// The other half, and the one she reported: the consumo and its cuotas
// agree with each other, and both are in the Resumen after the one the
// day it was bought puts it in. "Si se hicieron antes de que cierre el
// resumen de noviembre para pagar en diciembre, no tienen que aparecer en
// tarjetas." Repairing it rewrites the consumo as well as moving the
// money.
describe('a consumo in the wrong Resumen for the day it was bought', () => {
  it('moves the money and rewrites the month the consumo names', async () => {
    const db = appDb()
    const card = await cardWithClosing(db)
    // The 15th, well before the cierre on the 30th.
    const bought = new Date(2026, 10, 15)

    const purchase = await db.createCardPurchase({
      householdId: HOUSEHOLD,
      cardId: card.id,
      categoryId: CATEGORY,
      resumenCategoryId: RESUMEN_CATEGORY,
      memberId: ME,
      authorDisplayName: 'Ada',
      name: 'Swiss Medical',
      total: 1105156.62,
      cuotas: 1,
      purchaseDate: bought,
      comments: '',
      currency: 'ARS',
      // Written as if the card had already closed, which for the 15th it
      // had not.
      resumenShift: 1,
    })
    expect(purchase.resumenShift).toBe(1)

    const late = resumenIdsFor(card.id, 1105156.62, 1, bought, 1)[0]!
    const right = resumenIdsFor(card.id, 1105156.62, 1, bought, 0)[0]!
    expect(
      (await db.getPendiente({ householdId: HOUSEHOLD, pendienteId: late }))
        ?.estimatedAmount,
    ).toBe(1105156.62)

    await db.repairCardPurchasePlacement({
      householdId: HOUSEHOLD,
      purchaseId: purchase.id,
      cardId: card.id,
      resumenCategoryId: RESUMEN_CATEGORY,
      actualShift: 1,
      correctShift: 0,
    })

    // The money moved,
    expect(
      (await db.getPendiente({ householdId: HOUSEHOLD, pendienteId: right }))
        ?.estimatedAmount,
    ).toBe(1105156.62)
    expect(
      await db.getPendiente({ householdId: HOUSEHOLD, pendienteId: late }),
    ).toBeNull()
    // and the consumo now says the month the money is in, so the screens
    // -- which work the Resumen out from the consumo, not from where the
    // money sits -- show the line under it.
    const after = (
      await db.getCardPurchases({
        householdId: HOUSEHOLD,
        purchaseIds: [purchase.id],
      })
    )[0]!
    expect(after.resumenShift).toBe(0)
    expect(after.name).toBe('Swiss Medical')
    expect(after.total).toBe(1105156.62)
  })
})
